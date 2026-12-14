// Team + TeamMember (links only). Removing the bot from a team never deletes users (D2).
const { sql, q, one, json, clean } = require("./sql");

const TEAM = (teamId) => ({ teamId: { type: sql.NVarChar(256), value: teamId } });

/** Upsert the team on install / rename; marks it installed. */
const upsertInstalled = ({ teamId, tenantId, name, aadGroupId, channelId, channelName, serviceUrl, installedByAad }) =>
  q(
    `MERGE dbo.Team WITH (HOLDLOCK) AS t
     USING (SELECT @teamId AS TeamId) s ON t.TeamId = s.TeamId
     WHEN MATCHED THEN UPDATE SET TenantId = @tenantId, Name = COALESCE(@name, t.Name),
       AadGroupId = COALESCE(@aadGroupId, t.AadGroupId), GeneralChannelId = COALESCE(@channelId, t.GeneralChannelId),
       GeneralChannelName = COALESCE(@channelName, t.GeneralChannelName), ServiceUrl = COALESCE(@serviceUrl, t.ServiceUrl),
       IsBotInstalled = 1,
       InstalledOn = CASE WHEN t.IsBotInstalled = 0 THEN SYSUTCDATETIME() ELSE t.InstalledOn END,
       InstalledByAadObjectId = CASE WHEN t.IsBotInstalled = 0 THEN @by ELSE t.InstalledByAadObjectId END,
       UninstalledOn = NULL, UninstalledByAadObjectId = NULL, UpdatedOn = SYSUTCDATETIME()
     WHEN NOT MATCHED THEN INSERT (TeamId, TenantId, Name, AadGroupId, GeneralChannelId, GeneralChannelName, ServiceUrl,
       IsBotInstalled, InstalledOn, InstalledByAadObjectId)
       VALUES (@teamId, @tenantId, @name, @aadGroupId, @channelId, @channelName, @serviceUrl, 1, SYSUTCDATETIME(), @by);`,
    {
      ...TEAM(teamId),
      tenantId: { type: sql.NVarChar(64), value: tenantId },
      name: { type: sql.NVarChar(255), value: name ?? null },
      aadGroupId: { type: sql.NVarChar(64), value: clean(aadGroupId) },
      channelId: { type: sql.NVarChar(256), value: clean(channelId) },
      channelName: { type: sql.NVarChar(256), value: channelName ?? null },
      serviceUrl: { type: sql.NVarChar(256), value: clean(serviceUrl) },
      by: { type: sql.NVarChar(64), value: clean(installedByAad) },
    },
    "teamRepo.upsertInstalled",
  );

/** Bot removed / team deleted: unlink all members, keep users and the team row (history). */
const markUninstalled = (teamId, byAad = null) =>
  q(
    `UPDATE dbo.Team SET IsBotInstalled = 0, UninstalledOn = SYSUTCDATETIME(), UninstalledByAadObjectId = @by,
       UpdatedOn = SYSUTCDATETIME() WHERE TeamId = @teamId;
     DELETE FROM dbo.TeamMember WHERE TeamId = @teamId;
     DELETE FROM dbo.TenantAlertChannel WHERE TeamId = @teamId;
     SELECT TenantId FROM dbo.Team WHERE TeamId = @teamId;`,
    { ...TEAM(teamId), by: { type: sql.NVarChar(64), value: byAad } },
    "teamRepo.markUninstalled",
  ).then((r) => r[0]?.TenantId || null);

const rename = (teamId, name) =>
  q("UPDATE dbo.Team SET Name = @name, UpdatedOn = SYSUTCDATETIME() WHERE TeamId = @teamId",
    { ...TEAM(teamId), name: { type: sql.NVarChar(255), value: name } }, "teamRepo.rename");

const setBlocked = (teamId, blocked = true) =>
  q("UPDATE dbo.Team SET BotBlocked = @b, UpdatedOn = SYSUTCDATETIME() WHERE TeamId = @teamId",
    { ...TEAM(teamId), b: { type: sql.Bit, value: blocked ? 1 : 0 } }, "teamRepo.setBlocked");

/**
 * Link users to a team. replace=true makes the roster exactly these users
 * (full roster sync); otherwise it only adds links.
 */
const linkMembers = (teamId, tenantUserIds, { replace = false } = {}) =>
  q(
    `${replace ? "DELETE FROM dbo.TeamMember WHERE TeamId = @teamId AND TenantUserId NOT IN (SELECT CAST(value AS int) FROM OPENJSON(@ids));" : ""}
     INSERT INTO dbo.TeamMember (TeamId, TenantUserId)
     SELECT @teamId, CAST(j.value AS int) FROM OPENJSON(@ids) j
     WHERE NOT EXISTS (SELECT 1 FROM dbo.TeamMember m WHERE m.TeamId = @teamId AND m.TenantUserId = CAST(j.value AS int));`,
    { ...TEAM(teamId), ids: json(tenantUserIds || []) },
    "teamRepo.linkMembers",
  );

/** teamMemberRemoved: unlink by aad (user stays in the tenant). */
const unlinkMemberByAad = (teamId, aad) =>
  q(
    `DELETE m FROM dbo.TeamMember m JOIN dbo.TenantUser u ON u.TenantUserId = m.TenantUserId
     WHERE m.TeamId = @teamId AND u.AadObjectId = @aad`,
    { ...TEAM(teamId), aad: { type: sql.NVarChar(64), value: aad } },
    "teamRepo.unlinkMemberByAad",
  );

const getTeam = (teamId) => one("SELECT * FROM dbo.Team WHERE TeamId = @teamId", TEAM(teamId));

/** Teams of a tenant (team filter dropdown). Legacy names: team_id, team_name. */
const listForTenant = (tenantId, { installedOnly = true } = {}) =>
  q(
    `SELECT t.TeamId AS team_id, t.Name AS team_name, t.GeneralChannelId AS channelId, t.GeneralChannelName AS channelName,
            t.ServiceUrl AS serviceUrl, t.IsBotInstalled,
            (SELECT COUNT(*) FROM dbo.TeamMember m WHERE m.TeamId = t.TeamId) AS membersCount
     FROM dbo.Team t WHERE t.TenantId = @tenantId AND (@installedOnly = 0 OR t.IsBotInstalled = 1) ORDER BY t.Name`,
    { tenantId: { type: sql.NVarChar(64), value: tenantId }, installedOnly: { type: sql.Bit, value: installedOnly ? 1 : 0 } },
    "teamRepo.listForTenant",
  );

module.exports = { upsertInstalled, markUninstalled, rename, setBlocked, linkMembers, unlinkMemberByAad, getTeam, listForTenant };
