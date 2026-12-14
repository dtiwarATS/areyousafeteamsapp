// Incident-flow test on a MIGRATED database (tenant-v1 01-04 + 06 applied).
// Drives incidentService / DeliveryStatusWriter / dbOperations through ONE transaction that is always
// rolled back. Every DB call is serialised on that transaction. Proactive messages and error mails are stubbed.
// Usage: node incident-flow.js <path-to-areyousafeteamsapp>
const path = require("path");
const app = process.argv[2];
const srv = path.join(app, "server");
require(path.join(app, "node_modules/dotenv")).config({ path: path.join(app, ".env") });
const sql = require(path.join(app, "node_modules/mssql"));
const stub = (file, exports) => {
  const f = require.resolve(file);
  require.cache[f] = { id: f, filename: f, loaded: true, exports };
};

(async () => {
  const pool = await sql.connect({
    user: process.env.DB_USER, password: process.env.DB_PASS, database: process.env.DB_NAME, server: process.env.SERVER,
    port: 1433, requestTimeout: 300000, options: { encrypt: true, trustServerCertificate: true }, pool: { max: 1, min: 1 },
  });
  if (!(await pool.request().query("SELECT OBJECT_ID('dbo.vw_LegacyIncident') v")).recordset[0].v) {
    console.log("ABORT: run 01-04 and 06 first");
    return pool.close();
  }
  console.log("DB:", (await pool.request().query("SELECT DB_NAME() d")).recordset[0].d);
  const t = new sql.Transaction(pool);
  await t.begin();

  // serialise every request on the transaction
  let chain = Promise.resolve();
  const run = (fn) => (chain = chain.then(fn, fn));
  const bind = (r, inputs) => {
    for (const [k, v] of Object.entries(inputs || {})) {
      if (v && typeof v === "object" && "type" in v) r.input(k, v.type, v.value);
      else r.input(k, v);
    }
    return r;
  };
  const exec = (query, inputs) => run(() => bind(new sql.Request(t), inputs).query(query));
  class FakeRequest {
    constructor() { this.inputs = {}; }
    input(k, a, b) { this.inputs[k] = b === undefined ? a : { type: a, value: b }; return this; }
    query(q) { return exec(q, this.inputs); }
    batch(q) { return exec(q, this.inputs); }
  }
  const fakePool = { request: () => new FakeRequest() };
  const dbStub = {
    executeWithRetry: (q, i) => exec(q, i),
    getDataFromDB: async (q, u, single = true) => { const r = await exec(q); return single ? r.recordset : r.recordsets; },
    updateDataIntoDB: (q) => exec(q),
    updateDataIntoDBAsync: (q) => exec(q),
    insertData: (q) => exec(q),
    getPoolPromise: async () => fakePool,
    insertDataIntoDB: () => { throw new Error("insertDataIntoDB must not be used for incidents"); },
  };
  stub(path.join(srv, "db", "index.js"), dbStub);
  stub(path.join(srv, "db", "dbContext.js"), { getActivePoolPromise: async () => fakePool });
  stub(path.join(srv, "db", "dbConn.js"), Promise.resolve(fakePool));
  // no outbound Bot Framework / SMS calls: every apiMethods export is an async no-op
  stub(path.join(srv, "api", "apiMethods.js"), new Proxy({}, { get: (o, k) => (k === "__esModule" ? false : async () => null) }));
  stub(path.join(srv, "models", "processError.js"), { processSafetyBotError: (e, a, b, c, m) => console.log("  [err]", m, e?.message) });
  const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) process.exitCode = 1; };
  const Q = async (s) => (await exec(s)).recordset;
  const one = async (s) => (await Q(s))[0];

  try {
    const ops = require(path.join(srv, "db", "dbOperations.js"));
    const svc = require(path.join(srv, "services", "incidentService.js"));
    const DeliveryStatusWriter = require(path.join(srv, "db", "deliveryStatusWriter.js"));
    const Writer = DeliveryStatusWriter.DeliveryStatusWriter || DeliveryStatusWriter;
    const TID = "00000000-test-0000-0000-0000000000bb", TEAM = "19:inc-a@thread.tacv2";
    const mk = (n) => ({ id: `29:ibot${n}`, aadObjectId: `iaad-${n}`, name: `Inc ${n}`, email: `i${n}@x.com`, userPrincipalName: `i${n}@x.com`, userRole: "user", tenantId: TID });
    await ops.insertCompanyData({ userId: "29:ibot1", userTenantId: TID, userObjId: "iaad-1", userName: "Inc 1", email: "i1@x.com",
      teamId: TEAM, teamName: "Inc A", serviceUrl: "https://smba/", channelId: TEAM, channelName: "General" }, [1, 2, 3, 4].map(mk), "channel");
    const bots = ["29:ibot1", "29:ibot2", "29:ibot3", "29:ibot4"];
    const incValues = (over = {}) => {
      const o = { inc_name: "Fire drill", inc_type: "onetime", channel_id: TEAM, team_id: TEAM, selected_members: bots.join(","),
        created_by: "29:ibot1", created_date: new Date().toISOString(), OCCURS_EVERY: "", EVENT_START_DATE: "", EVENT_START_TIME: "",
        EVENT_END_DATE: "", EVENT_END_TIME: "", CREATED_BY_NAME: "Inc 1", GUIDANCE: "go", INC_STATUS_ID: 1, INC_TYPE_ID: null,
        additionalInfo: "", travelUpdate: "", contactInfo: "", situation: "", isTestRecord: false, isSavedAsDraft: false,
        isSaveAsTemplate: false, updatedOn: "", template_name: "", EnableSendReminders: true, SendRemindersCount: 2,
        SendRemindersTime: 10, RESPONSE_TYPE: "safe", RESPONSE_OPTIONS: null, IS_DRILL: false, TRANSLATED_TEXT_JSON: null, ...over };
      return {
        incTitle: o.inc_name, incType: o.inc_type, channelId: o.channel_id, teamId: o.team_id, selectedMembers: o.selected_members,
        incCreatedBy: o.created_by, createdDate: o.created_date, occursEvery: o.OCCURS_EVERY, startDate: o.EVENT_START_DATE,
        startTime: o.EVENT_START_TIME, endDate: o.EVENT_END_DATE, endTime: o.EVENT_END_TIME, incCreatedByName: o.CREATED_BY_NAME,
        guidance: o.GUIDANCE, incStatusId: o.INC_STATUS_ID, incTypeId: o.INC_TYPE_ID, additionalInfo: o.additionalInfo,
        travelUpdate: o.travelUpdate, contactInfo: o.contactInfo, situation: o.situation, isTestRecord: o.isTestRecord,
        isSavedAsDraft: o.isSavedAsDraft, isSaveAsTemplate: o.isSaveAsTemplate, updatedOn: o.updatedOn, template_name: o.template_name,
        EnableSendReminders: o.EnableSendReminders, SendRemindersCount: o.SendRemindersCount, SendRemindersTime: o.SendRemindersTime,
        RESPONSE_TYPE: o.RESPONSE_TYPE, RESPONSE_OPTIONS: o.RESPONSE_OPTIONS, IS_DRILL: o.IS_DRILL, TRANSLATED_TEXT_JSON: o.TRANSLATED_TEXT_JSON,
      };
    };

    // ---- one-time incident
    await ops.getFilesByIncId(0);
    const TEMP = 987654321012;
    await exec(`INSERT dbo.IncidentAttachment (TempIncidentKey, FileName, FileSize, Blob) VALUES (${TEMP}, 'a.pdf', '1', 'x')`);
    const inc = await svc.createNewInc(incValues(), "29:ibot2", [{ value: "29:ibot2", title: "Inc 2" }], "iaad-1",
      "19:chan-x", [{ channelId: "19:chan-x", teamId: TEAM, teamName: "Inc A", channelName: "Alerts" }], null, TEMP);
    ok(inc && inc.incId > 0, "createNewInc returns Incident " + inc?.incId);
    const ID = inc.incId;
    const row = await one(`SELECT * FROM vw_LegacyIncident WHERE id = ${ID}`);
    ok(row.TenantId === TID && row.team_id === TEAM && row.selected_members.split(",").length === 4 && row.EnableSendReminders === true,
      "incident stored for the tenant with 4 recipients");
    ok((await svc.getIncResponseSelectedUsersList(ID, "iaad-1")).length === 1, "response target user saved");
    ok((await svc.getIncResponseSelectedChannelList(ID, "iaad-1")).length === 1, "response target channel saved");
    ok((await ops.getFilesByIncId(ID)).length === 1, "temp file attached to the new incident");

    await svc.addMembersIntoIncData(ID, bots.map((b, i) => ({ id: b, name: `Inc ${i + 1}` })), "29:ibot1", "iaad-1");
    const mrs = await Q(`SELECT * FROM vw_LegacyMemberResponse WHERE inc_id = ${ID} ORDER BY id`);
    ok(mrs.length === 4 && mrs.every((m) => m.response === false), "4 pending member responses (run #1)");

    const w = new Writer({ incId: ID, messageType: "onetime", messageContent: "x", userAadObjId: "iaad-1" });
    bots.forEach((b, i) => w.add({ userId: b, userName: `Inc ${i + 1}`, userAadObjId: `iaad-${i + 1}`, delivered: i < 3, status: i < 3 ? 201 : 403,
      error: i < 3 ? null : "blocked", conversationId: `a:conv${i}`, newConversation: i === 0, blocked: i === 3, logStatus: i < 3 ? "SEND_SUCCESS" : "SEND_FAILED" }));
    await w.flush();
    const d = await one(`SELECT SUM(CASE WHEN is_message_delivered = 1 THEN 1 ELSE 0 END) ok, SUM(CASE WHEN message_delivery_status = 403 THEN 1 ELSE 0 END) bad FROM vw_LegacyMemberResponse WHERE inc_id = ${ID}`);
    ok(d.ok === 3 && d.bad === 1, "delivery writer: 3 delivered, 1 failed");
    ok((await one(`SELECT COUNT(*) n FROM MessageActivityLog WHERE IncidentRef = ${ID} AND TenantId = '${TID}' AND TenantUserId IS NOT NULL`)).n === 4, "activity log rows keyed by tenant/incident/user");
    ok((await one(`SELECT BotBlockedByUser b FROM TenantUser WHERE AadObjectId = 'iaad-4'`)).b === true, "blocked user flagged");

    await svc.updateIncResponseData(ID, "29:ibot2", 1, { incType: "onetime" }, "2026-12-14 10:00:00", "iaad-2", "Teams");
    await svc.updateIncResponseComment(ID, "29:ibot2", "all good", { incType: "onetime" }, "iaad-2");
    await svc.safteyvisiterresponseupdate(ID, "29:ibot2", "", {}, 2, "visitor B");
    await svc.updateremaindercounter(ID, "29:ibot3");
    const r2 = await one(`SELECT * FROM vw_LegacyMemberResponse WHERE inc_id = ${ID} AND user_id = '29:ibot2'`);
    ok(r2.response === true && r2.response_value === 1 && r2.comment === "all good" && r2.SafetyCheckVisitorsQuestion2Response === "visitor B" && r2.response_via === "Teams",
      "response, comment, visitor answer saved");
    ok((await one(`SELECT SendRemindersCounter c FROM vw_LegacyMemberResponse WHERE inc_id = ${ID} AND user_id = '29:ibot3'`)).c === 1, "reminder counter +1");
    const r3 = mrs.find((m) => m.user_id === "29:ibot3");
    ok(await svc.updateSafetyCheckStatus(r3.id, false, "true", "2026-12-14 10:05:00", "Inc 1", "iaad-1", "29:ibot3", "Inc 3"), "admin marks user 3 safe");
    ok((await one(`SELECT is_marked_by_admin m FROM vw_LegacyMemberResponse WHERE id = ${r3.id}`)).m === true, "marked by admin stored");
    ok(await svc.updateSafetyCheckStatusViaSMSLink(ID, 1, "iaad-4", TEAM, "SMS"), "user 4 answers via SMS link");
    await svc.updateCommentViaSMSLink("iaad-4", ID, "via sms");
    const r4 = await one(`SELECT response_via v, comment c FROM vw_LegacyMemberResponse WHERE inc_id = ${ID} AND user_id = '29:ibot4'`);
    ok(r4.v === "SMS" && r4.c === "via sms", "SMS answer + comment");

    const list = await svc.getAllIncByTeamId(TEAM, "desc", "iaad-1");
    const listed = (list || []).find((x) => Number(x.incId) === ID);
    ok(!!listed && listed.members?.length === 4, "dashboard list (by team -> tenant) shows the incident with 4 members");
    ok(((await svc.getAllIncByTenantId(TID, "desc")) || []).some((x) => Number(x.incId) === ID), "dashboard list by tenant");
    ok((await svc.getIncStatus(ID)) === 1, "status in progress");
    await svc.updateIncStatus(ID, "Closed", "iaad-1");
    ok((await svc.getIncStatus(ID)) === 2, "status closed");
    ok((await svc.getTemplateList("29:ibot1")).some((x) => Number(x.incId) === 104553), "global templates still listed");

    // ---- recurring incident
    const rinc = await svc.createNewInc(incValues({ inc_name: "Daily check", inc_type: "recurringIncident", OCCURS_EVERY: "1,2,3,4,5",
      EVENT_START_DATE: "2026-12-14", EVENT_START_TIME: "09:00", EVENT_END_DATE: "2027-01-31", EVENT_END_TIME: "17:00" }), "", null, "iaad-1");
    const RID = rinc.incId;
    ok(!(await one(`SELECT COUNT(*) n FROM vw_LegacySubEvent WHERE INC_ID = ${RID}`)).n, "no sub-event before the cron is saved");
    await svc.saveRecurrSubEventInc({ incident: { incId: RID, startTime: "09:00", occursEvery: "1,2,3,4,5", startDate: "2026-12-14" } }, {}, "UTC");
    const se = await one(`SELECT * FROM vw_LegacySubEvent WHERE INC_ID = ${RID}`);
    ok(se && se.CRON && se.RUN_AT && se.TIMEZONE === "UTC", "sub-event with cron " + se?.CRON + " next " + se?.RUN_AT);
    await svc.addMembersIntoIncData(RID, bots.slice(0, 3).map((b) => ({ id: b, name: b })), "29:ibot1", "iaad-1");
    const base = await Q(`SELECT * FROM vw_LegacyMemberResponse WHERE inc_id = ${RID}`);
    ok(base.length === 3 && !(await one(`SELECT COUNT(*) n FROM IncidentRun WHERE IncidentId = ${RID}`)).n, "recurring: 3 recipients, no run yet");

    const claim = async (runAt, next) => (await exec(
      `UPDATE dbo.IncidentSchedule SET LastRunAt = TRY_CONVERT(datetime2, @runAt), NextRunAt = TRY_CONVERT(datetime2, @nextRunAt), IsCompleted = 1
       WHERE IncidentId = @id AND dbo.fnIsoZ(NextRunAt) = @runAt`,
      { runAt: { type: sql.VarChar(512), value: runAt }, nextRunAt: { type: sql.VarChar(512), value: next }, id: { type: sql.Int, value: RID } })).rowsAffected[0];
    const run1 = se.RUN_AT, run2 = "2026-12-16T09:00:00.000Z", run3 = "2026-12-17T09:00:00.000Z";
    ok((await claim(run1, run2)) === 1 && (await claim(run1, run2)) === 0, "job claims occurrence exactly once");
    const sendRun = async (runAt) => {
      const rw = new Writer({ incId: RID, runAt, messageType: "recurringIncident", userAadObjId: "iaad-1" });
      base.forEach((m) => rw.add({ memberResponsesId: m.id, userId: m.user_id, userName: m.user_name, delivered: true, status: 201, conversationId: "c", activityId: "a", logStatus: "SEND_SUCCESS" }));
      await rw.flush();
    };
    await sendRun(run1);
    ok((await one(`SELECT COUNT(*) n FROM vw_LegacyMemberResponseRecurr WHERE inc_id = ${RID} AND runAt = '${run1}' AND is_message_delivered = 1`)).n === 3, "run 1: 3 delivered recurr rows");
    await svc.updateIncResponseData(RID, "29:ibot2", 1, { incType: "recurringIncident", runAt: run1 }, "2026-12-15 09:01:00", "iaad-2");
    ok((await one(`SELECT response r FROM vw_LegacyMemberResponseRecurr WHERE inc_id = ${RID} AND runAt = '${run1}' AND memberResponsesId = ${base.find((m) => m.user_id === "29:ibot2").id}`)).r === true, "answer on latest occurrence");
    await claim(run2, run3);
    await sendRun(run2);
    await svc.updateIncResponseData(RID, "29:ibot3", 1, { incType: "recurringIncident", runAt: run1 }, "2026-12-16 09:01:00", "iaad-3");
    ok(!(await one(`SELECT response r FROM vw_LegacyMemberResponseRecurr WHERE inc_id = ${RID} AND runAt = '${run1}' AND memberResponsesId = ${base.find((m) => m.user_id === "29:ibot3").id}`)).r, "old occurrence no longer accepts answers");
    const occ = await svc.getRecurringOccurrences(RID);
    ok(occ.occurrences.length === 2 && occ.occurrences.find((o) => o.isLatest)?.runAt === run2, "occurrences: 2, latest = run 2");
    const recId = (await one(`SELECT TOP 1 id FROM vw_LegacyMemberResponseRecurr WHERE inc_id = ${RID} AND IsLastRun = 1`)).id;
    await svc.updateRecurrremaindercounter(recId);
    ok((await one(`SELECT SendRemindersCounter c FROM vw_LegacyMemberResponseRecurr WHERE id = ${recId}`)).c === 1, "recurring reminder counter +1");
    const del = await svc.deleteOccurrence(RID, run1, "iaad-1");
    ok(del.remainingCount === 1 && (await svc.getRecurringOccurrences(RID)).occurrences.length === 1, "delete one occurrence");

    // ---- delete
    ok((await svc.deleteInc(ID, "iaad-1")) === "Fire drill", "deleteInc returns the name");
    ok(!(await one(`SELECT COUNT(*) n FROM IncidentResponse x JOIN IncidentRun r ON r.IncidentRunId = x.IncidentRunId WHERE r.IncidentId = ${ID}`)).n, "responses removed with the incident");

    // ---- existing migrated data reads
    const anyInc = await one("SELECT TOP 1 i.IncidentId, i.TenantId FROM Incident i JOIN IncidentRun r ON r.IncidentId = i.IncidentId WHERE i.Kind = 'onetime' AND i.TenantId IS NOT NULL ORDER BY i.IncidentId DESC");
    if (anyInc) {
      const g = await svc.getInc(anyInc.IncidentId);
      ok(g && Number(g.incId) === anyInc.IncidentId && Array.isArray(g.members) && g.members.length > 0, "getInc on migrated incident " + anyInc.IncidentId);
      ok(((await svc.getAllIncByTenantId(anyInc.TenantId, "desc")) || []).length > 0, "dashboard list on migrated tenant");
    }
  } catch (e) {
    console.log("ERROR", e.stack);
    process.exitCode = 1;
  } finally {
    await chain.catch(() => {});
    try { await t.rollback(); console.log("ROLLED BACK"); } catch (e) { console.log("rb", e.message); }
    const chk = await pool.request().query("SELECT COUNT(*) n FROM dbo.Tenant WHERE TenantId LIKE '00000000-test%'");
    console.log("post-check test tenants (expect 0):", chk.recordset[0].n);
    await pool.close();
    process.exit();
  }
})();
