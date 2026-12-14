// TenantUser: one row per (tenant, aad). Teams are links only (TeamMember).
// USER_COLUMNS gives legacy MSTeamsTeamsUsers column names so existing readers keep working.
const { sql, q, one, json, clean } = require("./sql");

const USER_COLUMNS = `
  u.TenantUserId AS id, u.TenantUserId, u.TenantId AS tenantid, u.AadObjectId AS user_aadobject_id,
  u.BotUserId AS user_id, u.DisplayName AS user_name, u.UserPrincipalName AS userPrincipalName, u.Email AS email,
  u.TeamsRole AS userRole, u.HasLicense AS hasLicense, u.ConversationId AS conversationId,
  u.BotBlockedByUser, u.Country AS COUNTRY, u.State AS STATE, u.City AS CITY, u.Department AS DEPARTMENT,
  u.DynamicLocation AS DYNAMIC_LOCATION, u.LanguageId AS LANGUAGE_ID, u.Phone AS PHONE_NUMBER,
  u.SetupCompleted AS SETUPCOMPLETED, u.HasPersonalInstall, u.IsActive, u.LastAccessOn AS LAST_ACCESS_DATE_TIME,
  u.LinkCode AS Generated_code, u.LinkCodeExpiresOn AS Generated_code_expires_at`;

// legacy column -> TenantUser column (whitelist for profile updates)
const USER_UPDATE_COLUMNS = {
  user_name: "DisplayName", email: "Email", userPrincipalName: "UserPrincipalName", PHONE_NUMBER: "Phone",
  COUNTRY: "Country", STATE: "State", CITY: "City", DEPARTMENT: "Department", DYNAMIC_LOCATION: "DynamicLocation",
  LANGUAGE_ID: "LanguageId", SETUPCOMPLETED: "SetupCompleted", BotBlockedByUser: "BotBlockedByUser",
  conversationId: "ConversationId", user_id: "BotUserId", hasLicense: "HasLicense",
  LAST_ACCESS_DATE_TIME: "LastAccessOn", Generated_code: "LinkCode", Generated_code_expires_at: "LinkCodeExpiresOn",
  LAST_UPDATED_BY: "UpdatedBy", HasPersonalInstall: "HasPersonalInstall", IsActive: "IsActive",
};

const T = (tenantId) => ({ tenantId: { type: sql.NVarChar(64), value: tenantId } });

/** Map a Teams roster/channel account to the JSON row used by upsertMembers. */
const fromTeamsAccount = (m) => ({
  aad: clean(m.aadObjectId ?? m.objectId),
  bot: clean(m.id),
  name: m.name ?? m.givenName ?? null,
  email: clean(m.email),
  upn: clean(m.userPrincipalName),
  role: clean(m.userRole),
});

/**
 * Bulk upsert of tenant users (roster, personal or policy install).
 * opts: { source: 'TeamRoster'|'Personal'|'Policy', personalInstall: bool, conversationId (single user) }
 * Returns [{ TenantUserId, AadObjectId, isNew }].
 */
const upsertMembers = async (tenantId, members, opts = {}) => {
  const rows = (members || []).map((m) => (m.aad !== undefined ? m : fromTeamsAccount(m))).filter((m) => m.aad);
  if (!rows.length) return [];
  if (opts.conversationId && rows.length === 1) rows[0].conv = opts.conversationId;
  return q(
    `
DECLARE @out TABLE (TenantUserId int, AadObjectId nvarchar(64), act nvarchar(10));
MERGE dbo.TenantUser WITH (HOLDLOCK) AS t
USING (SELECT * FROM OPENJSON(@rows) WITH (aad nvarchar(64), bot nvarchar(256), name nvarchar(256), email nvarchar(256),
       upn nvarchar(256), role nvarchar(50), conv nvarchar(512))) s
ON t.TenantId = @tenantId AND t.AadObjectId = s.aad
WHEN MATCHED THEN UPDATE SET
  BotUserId = COALESCE(s.bot, t.BotUserId),
  DisplayName = COALESCE(s.name, t.DisplayName),
  Email = COALESCE(NULLIF(s.email,''), t.Email),
  UserPrincipalName = COALESCE(NULLIF(s.upn,''), t.UserPrincipalName),
  TeamsRole = COALESCE(s.role, t.TeamsRole),
  ConversationId = COALESCE(s.conv, t.ConversationId),
  HasPersonalInstall = CASE WHEN @personal = 1 THEN 1 ELSE t.HasPersonalInstall END,
  IsActive = 1, UpdatedOn = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT (TenantId, AadObjectId, BotUserId, DisplayName, Email, UserPrincipalName, TeamsRole,
  ConversationId, HasPersonalInstall, Source)
  VALUES (@tenantId, s.aad, s.bot, s.name, NULLIF(s.email,''), NULLIF(s.upn,''), s.role, s.conv, @personal, @source)
OUTPUT inserted.TenantUserId, inserted.AadObjectId, $action INTO @out;
SELECT TenantUserId, AadObjectId, CAST(CASE WHEN act = 'INSERT' THEN 1 ELSE 0 END AS bit) AS isNew FROM @out;`,
    {
      ...T(tenantId),
      rows: json(rows),
      personal: { type: sql.Bit, value: opts.personalInstall ? 1 : 0 },
      source: { type: sql.VarChar(20), value: opts.source || "TeamRoster" },
    },
    "tenantUserRepo.upsertMembers",
  );
};

const getByAad = (tenantId, aad) =>
  one(`SELECT ${USER_COLUMNS} FROM dbo.TenantUser u WHERE u.TenantId = @tenantId AND u.AadObjectId = @aad`,
    { ...T(tenantId), aad: { type: sql.NVarChar(64), value: aad } });

/** By aad when the tenant is unknown (aad is unique across Entra; returns the active row). */
const getByAadAnyTenant = (aad) =>
  one(`SELECT TOP 1 ${USER_COLUMNS} FROM dbo.TenantUser u WHERE u.AadObjectId = @aad ORDER BY u.IsActive DESC, u.UpdatedOn DESC`,
    { aad: { type: sql.NVarChar(64), value: aad } });

const getByBotId = (botUserId) =>
  one(`SELECT TOP 1 ${USER_COLUMNS} FROM dbo.TenantUser u WHERE u.BotUserId = @bot ORDER BY u.IsActive DESC`,
    { bot: { type: sql.NVarChar(256), value: botUserId } });

/**
 * Recipient picker / filters. All filters optional:
 * { teamIds[], departments[], countries[], states[], cities[], licensedOnly, aadIds[] }
 */
const list = (tenantId, f = {}) =>
  q(
    `SELECT ${USER_COLUMNS} FROM dbo.TenantUser u
     WHERE u.TenantId = @tenantId AND u.IsActive = 1
       AND (@teams IS NULL OR EXISTS (SELECT 1 FROM dbo.TeamMember tm WHERE tm.TenantUserId = u.TenantUserId
             AND tm.TeamId IN (SELECT value FROM OPENJSON(@teams))))
       AND (@depts IS NULL OR u.Department IN (SELECT value FROM OPENJSON(@depts)))
       AND (@countries IS NULL OR u.Country IN (SELECT value FROM OPENJSON(@countries)))
       AND (@states IS NULL OR u.State IN (SELECT value FROM OPENJSON(@states)))
       AND (@cities IS NULL OR u.City IN (SELECT value FROM OPENJSON(@cities)))
       AND (@aads IS NULL OR u.AadObjectId IN (SELECT value FROM OPENJSON(@aads)))
       AND (@licensed = 0 OR u.HasLicense = 1)
     ORDER BY u.DisplayName`,
    {
      ...T(tenantId),
      teams: f.teamIds?.length ? json(f.teamIds) : { type: sql.NVarChar(sql.MAX), value: null },
      depts: f.departments?.length ? json(f.departments) : { type: sql.NVarChar(sql.MAX), value: null },
      countries: f.countries?.length ? json(f.countries) : { type: sql.NVarChar(sql.MAX), value: null },
      states: f.states?.length ? json(f.states) : { type: sql.NVarChar(sql.MAX), value: null },
      cities: f.cities?.length ? json(f.cities) : { type: sql.NVarChar(sql.MAX), value: null },
      aads: f.aadIds?.length ? json(f.aadIds) : { type: sql.NVarChar(sql.MAX), value: null },
      licensed: { type: sql.Bit, value: f.licensedOnly ? 1 : 0 },
    },
    "tenantUserRepo.list",
  );

/** Update profile fields by aad. Patch keys: legacy or new column names. */
const updateByAad = async (tenantId, aad, patch) => {
  const sets = [];
  const inputs = { ...T(tenantId), aad: { type: sql.NVarChar(64), value: aad } };
  let i = 0;
  for (const [k, v] of Object.entries(patch || {})) {
    const col = USER_UPDATE_COLUMNS[k] || (Object.values(USER_UPDATE_COLUMNS).includes(k) ? k : null);
    if (!col) continue;
    sets.push(`${col} = @p${i}`);
    inputs[`p${i++}`] = v;
  }
  if (!sets.length) return;
  await q(`UPDATE dbo.TenantUser SET ${sets.join(", ")}, UpdatedOn = SYSUTCDATETIME()
           WHERE AadObjectId = @aad AND (@tenantId IS NULL OR TenantId = @tenantId)`, inputs, "tenantUserRepo.updateByAad");
};

/** Personal uninstall: user stays (D2), only the flag changes. */
const setPersonalInstall = (tenantId, aad, installed) =>
  updateByAad(tenantId, aad, { HasPersonalInstall: installed ? 1 : 0 });

module.exports = {
  USER_COLUMNS, USER_UPDATE_COLUMNS, fromTeamsAccount,
  upsertMembers, getByAad, getByAadAnyTenant, getByBotId, list, updateByAad, setPersonalInstall,
};
