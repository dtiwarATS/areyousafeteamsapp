// Incident writes on the tenant-first tables (see SC_Teams/docs/TENANT_DB_REDESIGN.md).
// Reads still use the transitional vw_Legacy* views (06-compat-views.sql), so the existing
// callers keep their legacy column names. Everything here is parameterised.
const { sql, q, one, json, clean } = require("./sql");

const INT = (v) => ({ type: sql.Int, value: v == null || v === "" ? null : Number(v) });
const NV = (v, len = 256) => ({ type: sql.NVarChar(len), value: v == null ? null : String(v) });
const NVMAX = (v) => ({ type: sql.NVarChar(sql.MAX), value: v == null ? null : String(v) });

// legacy MSTeamsIncidents column -> [Incident column, kind]
const INC_COLS = {
  inc_name: ["Name", "s"], inc_desc: ["Description", "s"], inc_type: ["Kind", "s"], team_id: ["OriginTeamId", "s"],
  created_by: ["CreatedByBotUserId", "s"], CREATED_BY_NAME: ["CreatedByName", "s"], GUIDANCE: ["Guidance", "s"],
  INC_STATUS_ID: ["StatusId", "i"], INC_TYPE_ID: ["IncidentTypeId", "i"], inc_type_id: ["IncidentTypeId", "i"],
  additionalInfo: ["AdditionalInfo", "s"], travelUpdate: ["TravelUpdate", "s"], contactInfo: ["ContactInfo", "s"],
  situation: ["Situation", "s"], isTestRecord: ["IsTest", "b"], isSavedAsDraft: ["IsDraft", "b"],
  isSaveAsTemplate: ["IsTemplate", "b"], template_name: ["TemplateName", "s"], EnableSendReminders: ["RemindersEnabled", "b"],
  SendRemindersCount: ["ReminderCount", "i0"], SendRemindersTime: ["ReminderIntervalMin", "i0"], RESPONSE_TYPE: ["ResponseType", "s"],
  RESPONSE_OPTIONS: ["ResponseOptionsJson", "s"], IS_DRILL: ["IsDrill", "b"], TRANSLATED_TEXT_JSON: ["TranslatedTextJson", "s"],
  IS_DELETED: ["IsDeleted", "b"], LAST_UPDATED_BY: ["UpdatedBy", "s"],
};
const SCHED_COLS = { OCCURS_EVERY: "OccursEvery", EVENT_START_DATE: "StartDate", EVENT_START_TIME: "StartTime", EVENT_END_DATE: "EndDate", EVENT_END_TIME: "EndTime" };
// legacy positional column order used by db.insertDataIntoDB("MSTeamsIncidents", values)
const LEGACY_INC_ORDER = [
  "inc_name", "inc_type", "channel_id", "team_id", "selected_members", "created_by", "created_date", "OCCURS_EVERY",
  "EVENT_START_DATE", "EVENT_START_TIME", "EVENT_END_DATE", "EVENT_END_TIME", "CREATED_BY_NAME", "GUIDANCE", "INC_STATUS_ID",
  "INC_TYPE_ID", "additionalInfo", "travelUpdate", "contactInfo", "situation", "isTestRecord", "isSavedAsDraft",
  "isSaveAsTemplate", "updatedOn", "template_name", "EnableSendReminders", "SendRemindersCount", "SendRemindersTime",
  "RESPONSE_TYPE", "RESPONSE_OPTIONS", "IS_DRILL", "TRANSLATED_TEXT_JSON",
];

const toCsvIds = (v) => (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
const toBit = (v) => (v === true || v === 1 || v === "1" || v === "true" ? 1 : 0);
const toInt = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));
const toDate = (v) => {
  if (v == null || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Legacy-named incident row (vw_LegacyIncident) */
const getLegacyIncident = (incId) =>
  one("SELECT * FROM dbo.vw_LegacyIncident WHERE id = @id", { id: INT(incId) }, "incidentRepo.getLegacyIncident");

/** Tenant of an incident about to be saved: its team, else its creator. NULL = global template (team -1). */
const resolveTenant = async (teamId, createdByBotId) => {
  if (teamId === "-1") return null;
  const r = await one(
    `SELECT COALESCE((SELECT TenantId FROM dbo.Team WHERE TeamId = @teamId),
                     (SELECT TOP 1 TenantId FROM dbo.TenantUser WHERE BotUserId = @bot OR AadObjectId = @bot ORDER BY IsActive DESC)) AS TenantId`,
    { teamId: NV(teamId), bot: NV(createdByBotId) },
  );
  return r?.TenantId || null;
};

/**
 * Insert or update an incident from legacy values (positional array in LEGACY_INC_ORDER, or an object
 * keyed by legacy column names). selected_members becomes IncidentRecipient; OCCURS_EVERY/EVENT_* go to
 * IncidentSchedule. Returns the legacy-named row.
 */
const saveIncident = async (values, { incId = null, updatedBy = null } = {}) => {
  const src = Array.isArray(values) ? Object.fromEntries(LEGACY_INC_ORDER.map((c, i) => [c, values[i]])) : { ...values };
  const inputs = {};
  const cols = [];
  let n = 0;
  for (const [legacy, [col, kind]] of Object.entries(INC_COLS)) {
    if (!(legacy in src) || (legacy === "inc_type_id" && "INC_TYPE_ID" in src)) continue;
    let v = src[legacy];
    if (kind === "b") v = { type: sql.Bit, value: toBit(v) };
    else if (kind === "i") v = INT(toInt(v));
    else if (kind === "i0") v = INT(toInt(v) ?? 0);
    else v = NVMAX(v === undefined ? null : Array.isArray(v) ? v.join(",") : v);
    const p = `p${n++}`;
    inputs[p] = v;
    cols.push([col, p]);
  }
  if (updatedBy) {
    const i = cols.findIndex(([c]) => c === "UpdatedBy");
    if (i >= 0) cols.splice(i, 1);
    inputs.updatedBy = NV(updatedBy);
    cols.push(["UpdatedBy", "updatedBy"]);
  }
  let id = incId ? Number(incId) : null;
  if (id) {
    inputs.id = INT(id);
    inputs.updatedOn = { type: sql.DateTime2, value: toDate(src.updatedOn) || new Date() };
    await q(
      `UPDATE dbo.Incident SET ${cols.map(([c, p]) => `${c} = @${p}`).join(", ")}${cols.length ? ", " : ""}UpdatedOn = @updatedOn
       WHERE IncidentId = @id`,
      inputs,
      "incidentRepo.saveIncident.update",
    );
  } else {
    inputs.tenantId = NV(await resolveTenant(src.team_id, src.created_by), 64);
    inputs.createdOn = { type: sql.DateTime2, value: toDate(src.created_date) || new Date() };
    if (!cols.some(([c]) => c === "Kind")) {
      inputs.kind = NV("onetime");
      cols.push(["Kind", "kind"]);
    }
    const r = await one(
      `INSERT INTO dbo.Incident (TenantId, CreatedOn, CreatedByTenantUserId, ${cols.map(([c]) => c).join(", ")})
       OUTPUT inserted.IncidentId
       VALUES (@tenantId, @createdOn,
               (SELECT TOP 1 TenantUserId FROM dbo.TenantUser WHERE TenantId = @tenantId AND (BotUserId = @cb OR AadObjectId = @cb)),
               ${cols.map(([, p]) => `@${p}`).join(", ")})`,
      { ...inputs, cb: NV(src.created_by) },
      "incidentRepo.saveIncident.insert",
    );
    id = r.IncidentId;
  }
  if ("selected_members" in src) {
    // the form selection is kept verbatim (legacy selected_members); recipients are added when the incident is sent
    await q(
      `MERGE dbo.IncidentRecipientFilter AS t USING (SELECT @id AS IncidentId) s ON t.IncidentId = s.IncidentId
       WHEN MATCHED THEN UPDATE SET FilterJson = @f
       WHEN NOT MATCHED THEN INSERT (IncidentId, FilterJson) VALUES (@id, @f);`,
      { id: INT(id), f: NVMAX(JSON.stringify({ selected_members: toCsvIds(src.selected_members).join(",") })) },
      "incidentRepo.saveIncident.selection",
    );
  }
  const sched = Object.keys(SCHED_COLS).filter((k) => k in src);
  if (sched.length && (src.inc_type === "recurringIncident" || (await hasSchedule(id)))) {
    await q(
      `MERGE dbo.IncidentSchedule AS t USING (SELECT @id AS IncidentId) s ON t.IncidentId = s.IncidentId
       WHEN MATCHED THEN UPDATE SET ${sched.map((k, i) => `${SCHED_COLS[k]} = @s${i}`).join(", ")}
       WHEN NOT MATCHED THEN INSERT (IncidentId, Cron, TimeZone, ${sched.map((k) => SCHED_COLS[k]).join(", ")})
         VALUES (@id, '', 'UTC', ${sched.map((k, i) => `@s${i}`).join(", ")});`,
      { id: INT(id), ...Object.fromEntries(sched.map((k, i) => [`s${i}`, NV(src[k] == null ? null : String(src[k]), 26)])) },
      "incidentRepo.saveIncident.schedule",
    );
  }
  return getLegacyIncident(id);
};

const hasSchedule = async (incId) => !!(await one("SELECT 1 AS x FROM dbo.IncidentSchedule WHERE IncidentId = @id", { id: INT(incId) }));

/** Recipients from bot user ids (or aad ids) of the incident's tenant. replace=true removes the others. */
const setRecipients = (incId, ids, { replace = false } = {}) =>
  q(
    `DECLARE @tenant nvarchar(64) = (SELECT TenantId FROM dbo.Incident WHERE IncidentId = @id);
     DECLARE @u TABLE (TenantUserId int PRIMARY KEY);
     INSERT @u SELECT DISTINCT u.TenantUserId FROM OPENJSON(@ids) j
       JOIN dbo.TenantUser u ON (u.BotUserId = j.value OR u.AadObjectId = j.value) AND u.TenantId = @tenant;
     ${replace ? "DELETE r FROM dbo.IncidentRecipient r WHERE r.IncidentId = @id AND NOT EXISTS (SELECT 1 FROM @u x WHERE x.TenantUserId = r.TenantUserId);" : ""}
     INSERT dbo.IncidentRecipient (IncidentId, TenantUserId)
     SELECT @id, x.TenantUserId FROM @u x
     WHERE NOT EXISTS (SELECT 1 FROM dbo.IncidentRecipient r WHERE r.IncidentId = @id AND r.TenantUserId = x.TenantUserId);`,
    { id: INT(incId), ids: json(ids || []) },
    "incidentRepo.setRecipients",
  );

/**
 * Legacy addMembersIntoIncData: members [{u: botId, n: name}] become recipients; a one-time incident also
 * gets run #1 with one pending response row per member (the legacy MSTeamsMemberResponses row).
 */
const addMembers = (incId, rows) =>
  q(
    `SET XACT_ABORT ON;
     BEGIN TRAN;
     DECLARE @tenant nvarchar(64), @kind varchar(30);
     SELECT @tenant = TenantId, @kind = Kind FROM dbo.Incident WHERE IncidentId = @id;
     DECLARE @m TABLE (TenantUserId int PRIMARY KEY, n nvarchar(255));
     INSERT @m SELECT u.TenantUserId, MAX(j.n) FROM OPENJSON(@rows) WITH (u varchar(255) '$.u', n nvarchar(255) '$.n') j
       JOIN dbo.TenantUser u ON (u.BotUserId = j.u OR u.AadObjectId = j.u) AND (@tenant IS NULL OR u.TenantId = @tenant)
       GROUP BY u.TenantUserId;
     INSERT dbo.IncidentRecipient (IncidentId, TenantUserId)
     SELECT @id, m.TenantUserId FROM @m m
     WHERE NOT EXISTS (SELECT 1 FROM dbo.IncidentRecipient r WHERE r.IncidentId = @id AND r.TenantUserId = m.TenantUserId);
     IF @kind <> 'recurringIncident'
     BEGIN
       DECLARE @run int = (SELECT IncidentRunId FROM dbo.IncidentRun WITH (UPDLOCK, HOLDLOCK) WHERE IncidentId = @id AND RunNo = 1);
       IF @run IS NULL
       BEGIN
         INSERT dbo.IncidentRun (IncidentId, RunNo, ScheduledFor, StartedOn, Status) VALUES (@id, 1, SYSUTCDATETIME(), SYSUTCDATETIME(), 'Sent');
         SET @run = SCOPE_IDENTITY();
       END
       INSERT dbo.IncidentResponse (IncidentRunId, TenantUserId, UserNameSnapshot, IsDelivered, HasResponded)
       SELECT @run, m.TenantUserId, NULLIF(m.n, ''), 0, 0 FROM @m m
       WHERE NOT EXISTS (SELECT 1 FROM dbo.IncidentResponse x WHERE x.IncidentRunId = @run AND x.TenantUserId = m.TenantUserId);
     END
     COMMIT;`,
    { id: INT(incId), rows: json(rows || []) },
    "incidentRepo.addMembers",
  );

/** The run for a recurring occurrence (legacy runAt string); created on first use. Returns IncidentRunId. */
const ensureRun = async (incId, runAt) =>
  (
    await one(
      `SET XACT_ABORT ON; BEGIN TRAN;
       DECLARE @run int = (SELECT IncidentRunId FROM dbo.IncidentRun WITH (UPDLOCK, HOLDLOCK) WHERE IncidentId = @id AND LegacyRunAt = @runAt);
       IF @run IS NULL
       BEGIN
         INSERT dbo.IncidentRun (IncidentId, RunNo, ScheduledFor, LegacyRunAt, StartedOn, Status)
         SELECT @id, ISNULL(MAX(RunNo), 0) + 1, TRY_CONVERT(datetime2, @runAt), @runAt, SYSUTCDATETIME(), 'Sent'
         FROM dbo.IncidentRun WITH (UPDLOCK, HOLDLOCK) WHERE IncidentId = @id;
         SET @run = SCOPE_IDENTITY();
       END
       COMMIT; SELECT @run AS IncidentRunId;`,
      { id: INT(incId), runAt: NV(runAt, 100) },
      "incidentRepo.ensureRun",
    )
  )?.IncidentRunId;

// legacy response column -> IncidentResponse column
const RESP_COLS = {
  response: "HasResponded", response_value: "ResponseValue", comment: "Comment", timestamp: "RespondedOn",
  response_via: "ResponseVia", is_message_delivered: "IsDelivered", message_delivery_status: "DeliveryStatus",
  message_delivery_error: "DeliveryError", SendRemindersCounter: "ReminderCount", LastReminderSentAT: "LastReminderOn",
  is_marked_by_admin: "MarkedByAdmin", admin_name: "MarkedByName", admin_aadObjId: "MarkedByAadObjectId",
  conversationId: "ConversationId", activityId: "ActivityId", SafetyCheckVisitorsQuestion1Response: "VisitorAnswer1",
  SafetyCheckVisitorsQuestion2Response: "VisitorAnswer2", SafetyCheckVisitorsQuestion3Response: "VisitorAnswer3",
};
const NOT_NULL_DEFAULTS = { HasResponded: 0, ReminderCount: 0, MarkedByAdmin: 0 };

/**
 * Update response rows (legacy MSTeamsMemberResponses / ...Recurr UPDATEs).
 * where: { incId, users: [botId|aad] | null (all), recipientId (legacy MemberResponses.id),
 *          responseId (legacy MemberResponsesRecurr.id), run: 'base' | 'last' | 'any' | <runAt string>,
 *          requireLast: only when that run is the latest one }
 * patch: legacy column -> value, or { raw: "<SQL on IncidentResponse columns, alias x>" }.
 * 'base' = legacy base row: run #1 of a one-time incident (recurring base rows hold no answers).
 * Returns rows affected.
 */
const updateResponses = async (where, patch) => {
  const inputs = { incId: INT(where.incId), runAt: NV(null, 100) };
  const sets = [];
  let n = 0;
  for (const [k, v] of Object.entries(patch || {})) {
    const col = RESP_COLS[k];
    if (!col) throw new Error(`incidentRepo.updateResponses: unknown column ${k}`);
    if (v && typeof v === "object" && "raw" in v) {
      sets.push(`${col} = ${v.raw}`);
      continue;
    }
    const p = `v${n++}`;
    let value = v === undefined ? null : v;
    if (value == null && col in NOT_NULL_DEFAULTS) value = NOT_NULL_DEFAULTS[col];
    if (col === "RespondedOn" || col === "LastReminderOn") value = { type: sql.DateTime2, value: toDate(value) };
    else if (typeof value === "boolean") value = { type: sql.Bit, value: value ? 1 : 0 };
    inputs[p] = value;
    sets.push(`${col} = @${p}`);
  }
  if (!sets.length) return 0;
  const conds = [];
  if (where.responseId != null) {
    inputs.respId = { type: sql.BigInt, value: Number(where.responseId) };
    conds.push("x.IncidentResponseId = @respId");
  }
  if (where.recipientId != null) {
    inputs.recipId = INT(where.recipientId);
    conds.push("x.TenantUserId = (SELECT TenantUserId FROM dbo.IncidentRecipient WHERE IncidentRecipientId = @recipId)");
    if (where.incId == null) inputs.incId = INT((await one("SELECT IncidentId FROM dbo.IncidentRecipient WHERE IncidentRecipientId = @r", { r: INT(where.recipientId) }))?.IncidentId);
  }
  if (where.users) {
    inputs.users = json(where.users.filter((u) => u != null && u !== ""));
    conds.push("(u.BotUserId IN (SELECT value FROM OPENJSON(@users)) OR u.AadObjectId IN (SELECT value FROM OPENJSON(@users)))");
  }
  const run = where.run ?? "base";
  let runCond;
  if (run === "base") runCond = "run.RunNo = 1 AND inc.Kind <> 'recurringIncident'";
  else if (run === "last") runCond = "run.RunNo = (SELECT MAX(RunNo) FROM dbo.IncidentRun WHERE IncidentId = run.IncidentId)";
  else if (run === "any") runCond = "1 = 1";
  else {
    inputs.runAt = NV(String(run), 100);
    runCond = `(run.LegacyRunAt = @runAt OR TRY_CONVERT(datetime, run.LegacyRunAt) = TRY_CONVERT(datetime, @runAt))`;
    if (where.requireLast) runCond += " AND run.RunNo = (SELECT MAX(RunNo) FROM dbo.IncidentRun WHERE IncidentId = run.IncidentId)";
  }
  if (where.responseId == null) conds.push("run.IncidentId = @incId");
  const r = await one(
    `UPDATE x SET ${sets.join(", ")}, UpdatedOn = SYSUTCDATETIME()
     FROM dbo.IncidentResponse x
     JOIN dbo.IncidentRun run ON run.IncidentRunId = x.IncidentRunId
     JOIN dbo.Incident inc ON inc.IncidentId = run.IncidentId
     JOIN dbo.TenantUser u ON u.TenantUserId = x.TenantUserId
     WHERE ${runCond}${conds.length ? " AND " + conds.join(" AND ") : ""};
     SELECT @@ROWCOUNT AS n;`,
    inputs,
    "incidentRepo.updateResponses",
  );
  return r?.n || 0;
};

/** Legacy addMemberResponseDetails: one response row for a recipient on the run for runAt. */
const addRunResponse = async ({ memberResponsesId, runAt, isDelivered, conversationId, activityId, status, error, responseVia }) => {
  const recip = await one("SELECT IncidentId, TenantUserId FROM dbo.IncidentRecipient WHERE IncidentRecipientId = @r", { r: INT(memberResponsesId) });
  if (!recip) return;
  const runId = await ensureRun(recip.IncidentId, runAt);
  await q(
    `IF NOT EXISTS (SELECT 1 FROM dbo.IncidentResponse WHERE IncidentRunId = @run AND TenantUserId = @tu)
       INSERT dbo.IncidentResponse (IncidentRunId, TenantUserId, IsDelivered, HasResponded, ConversationId, ActivityId, DeliveryStatus, DeliveryError, ResponseVia)
       VALUES (@run, @tu, @d, 0, @conv, @act, @st, @err, @via);`,
    {
      run: INT(runId), tu: INT(recip.TenantUserId), d: { type: sql.Bit, value: toBit(isDelivered) },
      conv: NV(clean(conversationId), 512), act: NV(clean(activityId), 512), st: INT(toInt(status)), err: NVMAX(clean(error)),
      via: NV(responseVia || "TEAMS", 20),
    },
    "incidentRepo.addRunResponse",
  );
};

/** Response targets (legacy MSTeamsIncResponseSelectedUsers / ...Teams). replace clears both kinds first. */
const clearResponseTargets = (incId) =>
  q("DELETE FROM dbo.IncidentResponseTarget WHERE IncidentId = @id", { id: INT(incId) }, "incidentRepo.clearResponseTargets");
const addResponseTargetUsers = (incId, ids) =>
  q(
    `INSERT dbo.IncidentResponseTarget (IncidentId, TargetType, TenantUserId)
     SELECT DISTINCT @id, 'User', u.TenantUserId FROM OPENJSON(@ids) j
     JOIN dbo.TenantUser u ON (u.BotUserId = j.value OR u.AadObjectId = j.value)
      AND u.TenantId = (SELECT TenantId FROM dbo.Incident WHERE IncidentId = @id)`,
    { id: INT(incId), ids: json(ids) },
    "incidentRepo.addResponseTargetUsers",
  );
const addResponseTargetChannels = (incId, channels) =>
  q(
    `INSERT dbo.IncidentResponseTarget (IncidentId, TargetType, TeamId, TeamName, ChannelId, ChannelName)
     SELECT @id, 'TeamChannel', NULLIF(j.teamId, ''), j.teamName, j.channelId, j.channelName
     FROM OPENJSON(@rows) WITH (teamId nvarchar(256), teamName nvarchar(256), channelId nvarchar(256), channelName nvarchar(256)) j
     WHERE NULLIF(j.channelId, '') IS NOT NULL`,
    { id: INT(incId), rows: json(channels) },
    "incidentRepo.addResponseTargetChannels",
  );

/** Legacy saveRecurrSubEventInc: cron/timezone/next run on the incident's schedule. */
const saveSchedule = (incId, { scheduleType, cron, nextRunAt, timezone, completed }) =>
  q(
    `MERGE dbo.IncidentSchedule AS t USING (SELECT @id AS IncidentId) s ON t.IncidentId = s.IncidentId
     WHEN MATCHED THEN UPDATE SET ScheduleType = @type, Cron = @cron, TimeZone = @tz, NextRunAt = @next, IsCompleted = @done
     WHEN NOT MATCHED THEN INSERT (IncidentId, ScheduleType, Cron, TimeZone, NextRunAt, IsCompleted)
       VALUES (@id, @type, @cron, @tz, @next, @done);`,
    {
      id: INT(incId), type: NV(scheduleType || "recurringIncident", 100), cron: NV(cron || "", 512), tz: NV(timezone || "UTC"),
      next: { type: sql.DateTime2, value: toDate(nextRunAt) }, done: { type: sql.Bit, value: toBit(completed) },
    },
    "incidentRepo.saveSchedule",
  );

/** Legacy UPDATE MSTEAMS_SUB_EVENT: patch keys RUN_AT, LAST_RUN_AT, COMPLETED, CRON, TIMEZONE. */
const updateSchedule = (incId, patch) => {
  const map = { RUN_AT: ["NextRunAt", "d"], LAST_RUN_AT: ["LastRunAt", "d"], COMPLETED: ["IsCompleted", "b"], CRON: ["Cron", "s"], TIMEZONE: ["TimeZone", "s"] };
  const sets = [];
  const inputs = { id: INT(incId) };
  Object.entries(patch).forEach(([k, v], i) => {
    const [col, kind] = map[k] || [];
    if (!col) throw new Error(`incidentRepo.updateSchedule: unknown column ${k}`);
    inputs[`v${i}`] = kind === "d" ? { type: sql.DateTime2, value: toDate(v) } : kind === "b" ? { type: sql.Bit, value: toBit(v) } : NV(v, 512);
    sets.push(`${col} = @v${i}`);
  });
  return q(`UPDATE dbo.IncidentSchedule SET ${sets.join(", ")} WHERE IncidentId = @id`, inputs, "incidentRepo.updateSchedule");
};

/** Delete one recurring occurrence (its run and responses). */
const deleteRun = (incId, runAt) =>
  q(
    `DELETE FROM dbo.IncidentRun WHERE IncidentId = @id
       AND (LegacyRunAt = @runAt OR TRY_CONVERT(datetime, LegacyRunAt) = TRY_CONVERT(datetime, @runAt))`,
    { id: INT(incId), runAt: NV(runAt, 100) },
    "incidentRepo.deleteRun",
  );

/** Delete an incident (runs, responses, recipients, targets, schedule and files cascade). Returns its name. */
const deleteIncident = async (incId) =>
  (await one(
    `DECLARE @d TABLE (inc_name nvarchar(max));
     DELETE FROM dbo.Incident OUTPUT deleted.Name INTO @d WHERE IncidentId = @id;
     SELECT TOP 1 inc_name FROM @d;`,
    { id: INT(incId) },
    "incidentRepo.deleteIncident",
  ))?.inc_name ?? null;

/** Legacy UPDATE MSTeamsIncidents SET INC_STATUS_ID/updatedOn. */
const setStatus = (incId, statusId) =>
  q("UPDATE dbo.Incident SET StatusId = @s, UpdatedOn = SYSUTCDATETIME() WHERE IncidentId = @id", { id: INT(incId), s: INT(statusId) }, "incidentRepo.setStatus");

/** Files (legacy filesdata). incId may be a temporary key before the incident exists. */
const addFile = ({ inc_id, File_name, File_size, Blob }) =>
  q(
    `INSERT dbo.IncidentAttachment (IncidentId, TempIncidentKey, FileName, FileSize, Blob)
     SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.Incident WHERE IncidentId = @inc) THEN @inc END,
            CASE WHEN EXISTS (SELECT 1 FROM dbo.Incident WHERE IncidentId = @inc) THEN NULL ELSE @inc END, @name, @size, @blob;`,
    { inc: { type: sql.BigInt, value: Number(inc_id) }, name: NV(File_name, 200), size: NV(File_size, 1024), blob: NVMAX(Blob) },
    "incidentRepo.addFile",
  );
const attachTempFiles = (tempKey, incId) =>
  q("UPDATE dbo.IncidentAttachment SET IncidentId = @id, TempIncidentKey = NULL WHERE TempIncidentKey = @t",
    { id: INT(incId), t: { type: sql.BigInt, value: Number(tempKey) } }, "incidentRepo.attachTempFiles");
const deleteFile = (incId, fileName) =>
  q("DELETE FROM dbo.IncidentAttachment WHERE COALESCE(IncidentId, TempIncidentKey) = @inc AND FileName = @name",
    { inc: { type: sql.BigInt, value: Number(incId) }, name: NV(fileName, 200) }, "incidentRepo.deleteFile");

module.exports = {
  LEGACY_INC_ORDER, getLegacyIncident, saveIncident, setRecipients, addMembers, ensureRun, updateResponses, addRunResponse,
  clearResponseTargets, addResponseTargetUsers, addResponseTargetChannels, saveSchedule, updateSchedule, deleteRun,
  deleteIncident, setStatus, addFile, attachTempFiles, deleteFile,
};
