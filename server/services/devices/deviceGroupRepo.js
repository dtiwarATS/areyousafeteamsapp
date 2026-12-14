/**
 * Data access for device integrations. All queries are parameterised.
 * Tables: DEVICE_INTEGRATION, DEVICE_GROUP (one row per tenant + type = the configuration),
 * INCIDENT_DEVICE_RECIPIENT, DEVICE_ALERT_LOG, DEVICE_DESK_PHONE
 * (server/migrations/device-integrations*.sql).
 */
const sql = require("mssql");
const { executeWithRetry } = require("../../db");
const secrets = require("../../utils/deviceSecrets");
const defs = require("./definitions");

const q = (query, inputs, label) => executeWithRetry(query, inputs, { label: label || "deviceGroupRepo" });

const parseJson = (s, fallback) => {
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch (e) {
    return fallback;
  }
};

/** DB row -> group object (secrets decrypted only when asked). */
const toGroup = (row, { withSecrets = false } = {}) => {
  if (!row) return null;
  const config = parseJson(row.config_json, {});
  const notify = defs.pickNotify(row.type, config.notify);
  delete config.notify;
  const g = {
    id: row.id,
    publicId: row.public_id,
    tenantId: row.tenant_id,
    type: row.type,
    name: row.name,
    values: config,
    notify,
    devices: parseJson(row.devices_json, []),
    verifiedAt: row.verified_at,
    lastVerifyResult: row.last_verify_result,
    lastTestAlertAt: row.last_test_alert_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
  const sec = row.secrets_enc ? secrets.decryptJson(row.secrets_enc) : {};
  g.hasPassword = !!sec.password;
  g.hasSharedSecret = !!row.api_key_enc;
  if (withSecrets) {
    g.secrets = sec;
    g.apiKey = row.api_key_enc ? secrets.decrypt(row.api_key_enc) : null;
  }
  return g;
};

/* ------------------------------------------------------------------ */
/* Tenant lookup                                                       */
/* ------------------------------------------------------------------ */

const getTenantIdForTeam = async (teamId) => {
  const r = await q(
    `SELECT TOP 1 user_tenant_id FROM dbo.vw_LegacyInstallation WHERE team_id = @teamId`,
    { teamId: { type: sql.VarChar(100), value: String(teamId || "") } },
    "getTenantIdForTeam",
  );
  return r.recordset[0]?.user_tenant_id || null;
};

/**
 * Role + tenant for the device endpoints in ONE parameterised query (same rules as
 * dbOperations.isAdminUser / isWhoCanCreateIncident). Throws on DB errors, so a pool
 * timeout surfaces as "busy" instead of looking like "not an admin".
 */
const getTeamRole = async (userId, teamId) => {
  const r = await q(
    `SELECT TOP 1 user_tenant_id,
       MAX(CASE WHEN user_obj_id = @u OR super_users LIKE @like THEN 1 ELSE 0 END) OVER () AS is_admin,
       MAX(CASE WHEN WHO_CAN_CREATE_INCIDENT LIKE @like THEN 1 ELSE 0 END) OVER () AS can_create
     FROM dbo.vw_LegacyInstallation
     WHERE team_id = @t AND uninstallation_date IS NULL`,
    {
      u: { type: sql.VarChar(255), value: String(userId) },
      like: { type: sql.NVarChar(300), value: `%${String(userId)}%` },
      t: { type: sql.VarChar(255), value: String(teamId) },
    },
    "getTeamRole",
  );
  const row = r.recordset[0];
  if (!row) return null;
  return { tenantId: row.user_tenant_id, isAdmin: !!row.is_admin, canCreate: !!row.can_create };
};

/* ------------------------------------------------------------------ */
/* Integrations (on/off)                                               */
/* ------------------------------------------------------------------ */

const getIntegrationFlags = async (tenantId) => {
  const r = await q(
    `SELECT type, enabled FROM DEVICE_INTEGRATION WHERE tenant_id = @tenantId`,
    { tenantId: { type: sql.VarChar(255), value: tenantId } },
  );
  const out = {};
  defs.TYPES.forEach((t) => (out[t] = false));
  r.recordset.forEach((row) => (out[row.type] = !!row.enabled));
  return out;
};

const setIntegrationEnabled = async (tenantId, type, enabled, updatedBy) => {
  await q(
    `MERGE DEVICE_INTEGRATION AS t
     USING (SELECT @tenantId AS tenant_id, @type AS type) AS s
       ON t.tenant_id = s.tenant_id AND t.type = s.type
     WHEN MATCHED THEN UPDATE SET enabled = @enabled, updated_at = SYSUTCDATETIME(), updated_by = @updatedBy
     WHEN NOT MATCHED THEN INSERT (tenant_id, type, enabled, updated_by) VALUES (@tenantId, @type, @enabled, @updatedBy);`,
    {
      tenantId: { type: sql.VarChar(255), value: tenantId },
      type: { type: sql.VarChar(20), value: type },
      enabled: { type: sql.Bit, value: enabled ? 1 : 0 },
      updatedBy: { type: sql.NVarChar(255), value: updatedBy || null },
    },
    "setIntegrationEnabled",
  );
};

/* ------------------------------------------------------------------ */
/* Configuration: one DEVICE_GROUP row per tenant + type (v4)          */
/* ------------------------------------------------------------------ */

const getConfigRow = async (tenantId, type, { withSecrets = false } = {}) => {
  const r = await q(
    `SELECT TOP 1 * FROM DEVICE_GROUP
     WHERE tenant_id = @tenantId AND type = @type AND is_deleted = 0
     ORDER BY created_at`,
    {
      tenantId: { type: sql.VarChar(255), value: tenantId },
      type: { type: sql.VarChar(20), value: type },
    },
    "getConfigRow",
  );
  return toGroup(r.recordset[0], { withSecrets });
};

/** The configuration row of every type the tenant has saved. */
const listConfigs = async (tenantId) => {
  const r = await q(
    `SELECT * FROM (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY type ORDER BY created_at) AS rn
       FROM DEVICE_GROUP WHERE tenant_id = @tenantId AND is_deleted = 0
     ) x WHERE rn = 1`,
    { tenantId: { type: sql.VarChar(255), value: tenantId } },
    "listConfigs",
  );
  return r.recordset.map((row) => toGroup(row));
};

const getGroup = async (id, { tenantId, withSecrets = false } = {}) => {
  const r = await q(
    `SELECT * FROM DEVICE_GROUP WHERE id = @id AND is_deleted = 0 ${tenantId ? "AND tenant_id = @tenantId" : ""}`,
    {
      id: { type: sql.UniqueIdentifier, value: id },
      ...(tenantId ? { tenantId: { type: sql.VarChar(255), value: tenantId } } : {}),
    },
    "getGroup",
  );
  return toGroup(r.recordset[0], { withSecrets });
};

const getGroupByPublicId = async (publicId) => {
  const r = await q(
    `SELECT * FROM DEVICE_GROUP WHERE public_id = @publicId AND is_deleted = 0`,
    { publicId: { type: sql.VarChar(40), value: String(publicId || "") } },
    "getGroupByPublicId",
  );
  return toGroup(r.recordset[0], { withSecrets: true });
};

/**
 * Create or update the tenant's configuration for a type.
 *   password      undefined = keep, "" = remove, otherwise the new value
 *   devices       undefined = keep, otherwise the new list (speakers)
 *   sharedSecret  (alarms) undefined = keep, "" = remove
 */
const saveConfig = async ({ tenantId, type, values, notify, password, devices, sharedSecret, user }) => {
  const existing = await getConfigRow(tenantId, type, { withSecrets: true });
  const config = { ...(existing ? existing.values : {}), ...(values || {}), v: 4 };
  if (notify) config.notify = notify;
  delete config.name;
  delete config.country;
  delete config.city;
  const sec = { ...(existing?.secrets || {}) };
  if (password !== undefined) {
    if (password) sec.password = password;
    else delete sec.password;
  }
  const inputs = {
    tenantId: { type: sql.VarChar(255), value: tenantId },
    type: { type: sql.VarChar(20), value: type },
    name: { type: sql.NVarChar(100), value: defs.TYPE_LABELS[type] },
    config: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(config) },
    secretsEnc: { type: sql.NVarChar(sql.MAX), value: secrets.encryptJson(sec) },
    devices: { type: sql.NVarChar(sql.MAX), value: devices !== undefined ? JSON.stringify(devices || []) : null },
    setDevices: { type: sql.Bit, value: devices !== undefined ? 1 : 0 },
    apiKeyEnc: { type: sql.NVarChar(500), value: sharedSecret ? secrets.encrypt(sharedSecret) : null },
    setKey: { type: sql.Bit, value: sharedSecret !== undefined ? 1 : 0 },
    user: { type: sql.NVarChar(255), value: user || null },
  };
  if (existing) {
    await q(
      `UPDATE DEVICE_GROUP SET
         config_json = @config, secrets_enc = @secretsEnc,
         devices_json = CASE WHEN @setDevices = 1 THEN @devices ELSE devices_json END,
         api_key_enc = CASE WHEN @setKey = 1 THEN @apiKeyEnc ELSE api_key_enc END,
         updated_at = SYSUTCDATETIME(), updated_by = @user
       WHERE id = @id`,
      { ...inputs, id: { type: sql.UniqueIdentifier, value: existing.id } },
      "updateConfig",
    );
  } else {
    await q(
      `INSERT INTO DEVICE_GROUP
         (public_id, tenant_id, type, name, config_json, secrets_enc, devices_json, api_key_enc,
          country, city, created_by, updated_by)
       VALUES (@publicId, @tenantId, @type, @name, @config, @secretsEnc, @devices, @apiKeyEnc,
          CASE WHEN @type = 'alarms' THEN 'All' END, CASE WHEN @type = 'alarms' THEN 'All' END, @user, @user)`,
      { ...inputs, publicId: { type: sql.VarChar(40), value: secrets.newPublicId() } },
      "insertConfig",
    );
  }
  return getConfigRow(tenantId, type);
};

/** Record the latest Verify result without touching the settings. */
const setVerifyResult = async (tenantId, type, text) => {
  await q(
    `UPDATE DEVICE_GROUP SET verified_at = SYSUTCDATETIME(), last_verify_result = @text
     WHERE tenant_id = @tenantId AND type = @type AND is_deleted = 0`,
    {
      tenantId: { type: sql.VarChar(255), value: tenantId },
      type: { type: sql.VarChar(20), value: type },
      text: { type: sql.NVarChar(500), value: String(text || "").slice(0, 500) },
    },
    "setVerifyResult",
  );
};

/** Alarms "Regenerate": new public id, so the old URL stops working. */
const regeneratePublicId = async (tenantId, type, user) => {
  const publicId = secrets.newPublicId();
  await q(
    `UPDATE DEVICE_GROUP SET public_id = @p, updated_at = SYSUTCDATETIME(), updated_by = @user
     WHERE tenant_id = @tenantId AND type = @type AND is_deleted = 0`,
    {
      p: { type: sql.VarChar(40), value: publicId },
      tenantId: { type: sql.VarChar(255), value: tenantId },
      type: { type: sql.VarChar(20), value: type },
      user: { type: sql.NVarChar(255), value: user || null },
    },
    "regeneratePublicId",
  );
  return publicId;
};

/* ------------------------------------------------------------------ */
/* Desk phone numbers (Cisco IP Phones)                                */
/* ------------------------------------------------------------------ */

/** Licensed users of the tenant with their desk phone (one row per user). */
const listTenantUsersWithDeskPhone = async (tenantId) => {
  const r = await q(
    `SELECT u.user_aadobject_id AS aadId, MAX(u.user_name) AS name, MAX(u.email) AS email, MAX(p.phone) AS phone
     FROM dbo.vw_LegacyTeamsUser u
     LEFT JOIN DEVICE_DESK_PHONE p ON p.tenant_id = @tenantId AND p.user_aadobject_id = u.user_aadobject_id
     WHERE u.tenantid = @tenantId AND u.hasLicense = 1 AND u.user_aadobject_id IS NOT NULL
     GROUP BY u.user_aadobject_id
     ORDER BY MAX(u.user_name)`,
    { tenantId: { type: sql.VarChar(255), value: tenantId } },
    "listTenantUsersWithDeskPhone",
  );
  return r.recordset;
};

const deskPhoneStats = async (tenantId) => {
  const r = await q(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN p.phone IS NOT NULL THEN 1 ELSE 0 END) AS withPhone
     FROM (SELECT DISTINCT user_aadobject_id FROM dbo.vw_LegacyTeamsUser
           WHERE tenantid = @tenantId AND hasLicense = 1 AND user_aadobject_id IS NOT NULL) u
     LEFT JOIN DEVICE_DESK_PHONE p ON p.tenant_id = @tenantId AND p.user_aadobject_id = u.user_aadobject_id`,
    { tenantId: { type: sql.VarChar(255), value: tenantId } },
    "deskPhoneStats",
  );
  const row = r.recordset[0] || {};
  return { total: row.total || 0, withPhone: row.withPhone || 0 };
};

/** Upsert numbers ([{aadId, phone}]) and remove the users in `clearIds`. */
const saveDeskPhones = async (tenantId, sets, clearIds, user) => {
  const tenant = { type: sql.VarChar(255), value: tenantId };
  if (sets.length) {
    await q(
      `MERGE DEVICE_DESK_PHONE AS t
       USING (SELECT j.a, j.p FROM OPENJSON(@rows) WITH (a VARCHAR(100) '$.a', p NVARCHAR(50) '$.p') j) AS s
         ON t.tenant_id = @tenantId AND t.user_aadobject_id = s.a
       WHEN MATCHED THEN UPDATE SET phone = s.p, updated_at = SYSUTCDATETIME(), updated_by = @user
       WHEN NOT MATCHED THEN INSERT (tenant_id, user_aadobject_id, phone, updated_by) VALUES (@tenantId, s.a, s.p, @user);`,
      {
        tenantId: tenant,
        rows: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(sets.map((x) => ({ a: x.aadId, p: x.phone }))) },
        user: { type: sql.NVarChar(255), value: user || null },
      },
      "saveDeskPhones",
    );
  }
  if (clearIds.length) {
    await q(
      `DELETE FROM DEVICE_DESK_PHONE
       WHERE tenant_id = @tenantId AND user_aadobject_id IN (SELECT value FROM OPENJSON(@ids))`,
      { tenantId: tenant, ids: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(clearIds) } },
      "clearDeskPhones",
    );
  }
};

/** Desk phones of the given users: [{aadId, name, phone}] (users without a number are left out). */
const getDeskPhonesForUsers = async (tenantId, aadIds) => {
  const ids = [...new Set((aadIds || []).map((x) => String(x || "").trim()).filter(Boolean))];
  if (!ids.length) return [];
  const r = await q(
    `SELECT p.user_aadobject_id AS aadId, p.phone,
       (SELECT TOP 1 u.user_name FROM dbo.vw_LegacyTeamsUser u
        WHERE u.tenantid = @tenantId AND u.user_aadobject_id = p.user_aadobject_id) AS name
     FROM DEVICE_DESK_PHONE p
     WHERE p.tenant_id = @tenantId AND p.user_aadobject_id IN (SELECT value FROM OPENJSON(@ids))`,
    {
      tenantId: { type: sql.VarChar(255), value: tenantId },
      ids: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(ids) },
    },
    "getDeskPhonesForUsers",
  );
  return r.recordset;
};

/* ------------------------------------------------------------------ */
/* Alarm alert log                                                     */
/* ------------------------------------------------------------------ */

const logAlert = async ({ groupId, isTest, format, alertRef, raw, result, sosId }) => {
  await q(
    `INSERT INTO DEVICE_ALERT_LOG (group_id, is_test, payload_format, alert_ref, raw_payload, result, sos_id)
     VALUES (@g, @t, @f, @ref, @raw, @res, @sos)`,
    {
      g: { type: sql.UniqueIdentifier, value: groupId },
      t: { type: sql.Bit, value: isTest ? 1 : 0 },
      f: { type: sql.VarChar(10), value: format || null },
      ref: { type: sql.NVarChar(255), value: alertRef ? String(alertRef).slice(0, 255) : null },
      raw: { type: sql.NVarChar(sql.MAX), value: raw ? String(raw).slice(0, 20000) : null },
      res: { type: sql.VarChar(20), value: result },
      sos: { type: sql.Int, value: sosId || null },
    },
    "logAlert",
  );
  if (isTest && result === "test") {
    await q(`UPDATE DEVICE_GROUP SET last_test_alert_at = SYSUTCDATETIME() WHERE id = @g`, {
      g: { type: sql.UniqueIdentifier, value: groupId },
    });
  }
};

/** Has an alert with this ref (or any alert, when no ref) for this group started an SOS in the last N seconds? */
const isDuplicateAlert = async (groupId, alertRef, windowSeconds = 120) => {
  const r = await q(
    `SELECT TOP 1 id FROM DEVICE_ALERT_LOG
     WHERE group_id = @g AND result = 'sos_started' AND alert_ref = @ref
       AND received_at > DATEADD(second, -@w, SYSUTCDATETIME())`,
    {
      g: { type: sql.UniqueIdentifier, value: groupId },
      ref: { type: sql.NVarChar(255), value: String(alertRef).slice(0, 255) },
      w: { type: sql.Int, value: windowSeconds },
    },
    "isDuplicateAlert",
  );
  return r.recordset.length > 0;
};

const countRecentSosAlerts = async (groupId, windowSeconds = 60) => {
  const r = await q(
    `SELECT COUNT(*) AS n FROM DEVICE_ALERT_LOG
     WHERE group_id = @g AND result = 'sos_started' AND received_at > DATEADD(second, -@w, SYSUTCDATETIME())`,
    { g: { type: sql.UniqueIdentifier, value: groupId }, w: { type: sql.Int, value: windowSeconds } },
    "countRecentSosAlerts",
  );
  return r.recordset[0]?.n || 0;
};

/** For Alarms "Verify": what arrived since `since` (ISO)? */
const getAlertTestStatus = async (groupId, since) => {
  const r = await q(
    `SELECT TOP 1 result, is_test, received_at FROM DEVICE_ALERT_LOG
     WHERE group_id = @g AND received_at >= @since AND result IN ('test', 'auth_failed')
     ORDER BY CASE result WHEN 'test' THEN 0 ELSE 1 END, received_at DESC`,
    { g: { type: sql.UniqueIdentifier, value: groupId }, since: { type: sql.DateTime2, value: new Date(since) } },
    "getAlertTestStatus",
  );
  const row = r.recordset[0];
  if (!row) return { status: "waiting" };
  return { status: row.result === "test" ? "received" : "auth_failed", at: row.received_at };
};

/* ------------------------------------------------------------------ */
/* Incident device recipients                                          */
/* ------------------------------------------------------------------ */

/** One INSERT for all picked devices (was one round trip per device). */
const saveIncidentRecipients = async (incidentId, rows, deviceMessage) => {
  if (!rows || !rows.length) return;
  const payload = rows.map((row) => ({
    g: String(row.groupId),
    ref: String(row.ref).slice(0, 500),
    label: row.label ? String(row.label).slice(0, 500) : null,
  }));
  await q(
    `INSERT INTO INCIDENT_DEVICE_RECIPIENT (incident_id, group_id, device_ref, device_label, device_message)
     SELECT @inc, j.g, j.ref, j.label, @msg
     FROM OPENJSON(@rows) WITH (g UNIQUEIDENTIFIER '$.g', ref NVARCHAR(500) '$.ref', label NVARCHAR(500) '$.label') j`,
    {
      inc: { type: sql.Int, value: Number(incidentId) },
      rows: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(payload) },
      msg: { type: sql.NVarChar(1000), value: deviceMessage ? String(deviceMessage).slice(0, 1000) : null },
    },
    "saveIncidentRecipients",
  );
};

/** Write the latest send result for each device of one group (one UPDATE). */
const setRecipientStatus = async (incidentId, groupId, results) => {
  if (!results || !results.length) return;
  const payload = results.map((r) => ({
    ref: String(r.ref).slice(0, 500),
    st: r.ok ? "sent" : "failed",
    err: r.ok ? null : String(r.error || "Send failed").slice(0, 500),
  }));
  await q(
    `UPDATE d SET send_status = j.st, send_error = j.err, sent_at = SYSUTCDATETIME()
     FROM INCIDENT_DEVICE_RECIPIENT d
     JOIN OPENJSON(@rows) WITH (ref NVARCHAR(500) '$.ref', st VARCHAR(10) '$.st', err NVARCHAR(500) '$.err') j
       ON j.ref = d.device_ref
     WHERE d.incident_id = @inc AND d.group_id = @g`,
    {
      inc: { type: sql.Int, value: Number(incidentId) },
      g: { type: sql.UniqueIdentifier, value: String(groupId) },
      rows: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(payload) },
    },
    "setRecipientStatus",
  );
};

/* Rows never sent 10 minutes after they were saved count as failed ("Not sent"). */
const STATUS_SQL = `CASE WHEN d.send_status IS NOT NULL THEN d.send_status
       WHEN d.created_at < DATEADD(MINUTE, -10, SYSUTCDATETIME()) THEN 'failed'
       ELSE 'pending' END`;

/**
 * Device counts per incident, only for incidents whose team the user belongs to.
 * @returns {Promise<Record<string,{total:number,sent:number,failed:number,pending:number}>>}
 */
const getDeliverySummaries = async (userId, incIds) => {
  const ids = [...new Set((incIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
  if (!ids.length) return {};
  const r = await q(
    `SELECT x.incident_id, COUNT(*) AS total,
       SUM(CASE WHEN x.st = 'sent' THEN 1 ELSE 0 END) AS sent,
       SUM(CASE WHEN x.st = 'failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN x.st = 'pending' THEN 1 ELSE 0 END) AS pending
     FROM (
       SELECT d.incident_id, ${STATUS_SQL} AS st
       FROM INCIDENT_DEVICE_RECIPIENT d
       JOIN dbo.vw_LegacyIncident i ON i.id = d.incident_id
       WHERE d.incident_id IN (SELECT value FROM OPENJSON(@ids))
         AND EXISTS (SELECT 1 FROM dbo.vw_LegacyTeamsUser u WHERE u.tenantid = i.TenantId AND u.user_aadobject_id = @u)
     ) x
     GROUP BY x.incident_id`,
    {
      ids: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(ids) },
      u: { type: sql.VarChar(256), value: String(userId) },
    },
    "getDeliverySummaries",
  );
  const out = {};
  r.recordset.forEach((row) => {
    out[String(row.incident_id)] = { total: row.total, sent: row.sent, failed: row.failed, pending: row.pending };
  });
  return out;
};

/** Device rows of one incident (null when the user isn't in the incident's team). */
const getDeliveryDetails = async (userId, incId) => {
  const r = await q(
    `SELECT d.group_id, d.device_ref, d.device_label, ${STATUS_SQL} AS st, d.send_error, d.sent_at,
       g.type, g.name AS group_name, g.devices_json, p.phone AS desk_phone,
       CASE WHEN EXISTS (SELECT 1 FROM dbo.vw_LegacyTeamsUser u WHERE u.tenantid = i.TenantId AND u.user_aadobject_id = @u)
            THEN 1 ELSE 0 END AS allowed
     FROM INCIDENT_DEVICE_RECIPIENT d
     JOIN dbo.vw_LegacyIncident i ON i.id = d.incident_id
     LEFT JOIN DEVICE_GROUP g ON g.id = d.group_id
     LEFT JOIN DEVICE_DESK_PHONE p ON p.tenant_id = g.tenant_id AND d.device_ref = 'user:' + p.user_aadobject_id
     WHERE d.incident_id = @inc`,
    {
      inc: { type: sql.Int, value: Number(incId) },
      u: { type: sql.VarChar(256), value: String(userId) },
    },
    "getDeliveryDetails",
  );
  if (r.recordset.length && !r.recordset[0].allowed) return null;
  return r.recordset;
};

/** Remove an incident's targets (all, or only those of one configuration). */
const clearIncidentRecipients = async (incidentId, groupId) => {
  await q(
    `DELETE FROM INCIDENT_DEVICE_RECIPIENT WHERE incident_id = @inc ${groupId ? "AND group_id = @g" : ""}`,
    {
      inc: { type: sql.Int, value: Number(incidentId) },
      ...(groupId ? { g: { type: sql.UniqueIdentifier, value: String(groupId) } } : {}),
    },
    "clearIncidentRecipients",
  );
};

/** Recipient rows of an incident; `ref` limits it to one target (e.g. "user:<aadId>"). */
const getIncidentRecipients = async (incidentId, ref) => {
  const r = await q(
    `SELECT group_id, device_ref, device_label, device_message
     FROM INCIDENT_DEVICE_RECIPIENT WHERE incident_id = @inc ${ref ? "AND device_ref = @ref" : ""}`,
    {
      inc: { type: sql.Int, value: Number(incidentId) },
      ...(ref ? { ref: { type: sql.NVarChar(500), value: String(ref) } } : {}),
    },
    "getIncidentRecipients",
  );
  return r.recordset;
};

/** Desk phone / speaker SIP calls are billed by Twilio: count them like Voice calls. */
const incrementVoiceCallCount = async (tenantId) => {
  if (!tenantId) return;
  await q(
    `UPDATE vw_LegacyInstallation
     SET SENT_VOICE_CALL_COUNT = ISNULL(SENT_VOICE_CALL_COUNT, 0) + 1
     WHERE user_tenant_id = @tenantId AND ISNULL(isDeleted, 0) = 0`,
    { tenantId: { type: sql.VarChar(255), value: tenantId } },
    "incrementVoiceCallCount",
  );
};

module.exports = {
  getTeamRole,
  incrementVoiceCallCount,
  getTenantIdForTeam,
  getIntegrationFlags,
  setIntegrationEnabled,
  getConfigRow,
  listConfigs,
  getGroup,
  getGroupByPublicId,
  saveConfig,
  setVerifyResult,
  regeneratePublicId,
  listTenantUsersWithDeskPhone,
  deskPhoneStats,
  saveDeskPhones,
  getDeskPhonesForUsers,
  logAlert,
  isDuplicateAlert,
  countRecentSosAlerts,
  getAlertTestStatus,
  saveIncidentRecipients,
  setRecipientStatus,
  getDeliverySummaries,
  getDeliveryDetails,
  clearIncidentRecipients,
  getIncidentRecipients,
};
