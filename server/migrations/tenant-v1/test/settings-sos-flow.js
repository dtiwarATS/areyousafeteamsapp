// Settings / SOS / subscription / user-sync test on a MIGRATED database (tenant-v1 01-04 + 06 + 07 applied).
// Same harness as incident-flow.js: one transaction, every call serialised on it, always rolled back.
// Usage: node settings-sos-flow.js <path-to-areyousafeteamsapp>
const path = require("path");
const fs = require("fs");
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
  if (!(await pool.request().query("SELECT OBJECT_ID('dbo.vw_LegacyAssistance') v")).recordset[0].v) {
    console.log("ABORT: run 01-04, 06 and 07 first");
    return pool.close();
  }
  console.log("DB:", (await pool.request().query("SELECT DB_NAME() d")).recordset[0].d);
  const t = new sql.Transaction(pool);
  await t.begin();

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
    insertDataIntoDB: () => { throw new Error("insertDataIntoDB must not be used"); },
  };
  stub(path.join(srv, "db", "index.js"), dbStub);
  stub(path.join(srv, "db", "dbContext.js"), { getActivePoolPromise: async () => fakePool });
  stub(path.join(srv, "db", "dbConn.js"), Promise.resolve(fakePool));
  stub(path.join(srv, "api", "apiMethods.js"), new Proxy({}, { get: (o, k) => (k === "__esModule" ? false : async () => null) }));
  stub(path.join(srv, "models", "processError.js"), { processSafetyBotError: (e, a, b, c, m) => console.log("  [err]", m, e?.message) });
  const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) process.exitCode = 1; };
  const Q = async (s) => (await exec(s)).recordset;
  const one = async (s) => (await Q(s))[0];

  try {
    const ops = require(path.join(srv, "db", "dbOperations.js"));
    const svc = require(path.join(srv, "services", "incidentService.js"));
    const { sosRepo } = require(path.join(srv, "db", "repos"));
    const { saveInstalledUsers } = require(path.join(srv, "services", "installedUsersService.js"));
    const TID = "00000000-test-0000-0000-0000000000cc", TA = "19:set-a@thread.tacv2", TB = "19:set-b@thread.tacv2";
    const mk = (n) => ({ id: `29:sbot${n}`, aadObjectId: `saad-${n}`, name: `Set ${n}`, email: `s${n}@x.com`, userPrincipalName: `s${n}@x.com`, userRole: "user", tenantId: TID });
    const install = (team, name, members) => ops.insertCompanyData({ userId: "29:sbot1", userTenantId: TID, userObjId: "saad-1", userName: "Set 1",
      email: "s1@x.com", teamId: team, teamName: name, serviceUrl: "https://smba/", channelId: team, channelName: "General" }, members.map(mk), "channel");
    await install(TA, "Set A", [1, 2, 3]);
    await install(TB, "Set B", [1, 4]);
    const S = () => one(`SELECT * FROM TenantSetting WHERE TenantId = '${TID}'`);

    // ---- tenant settings written per team land once on the tenant, visible from every team
    await svc.setSendSMS(TA, "true", "mobile");
    let st = await S();
    ok(st.SendSms === true && st.PhoneField === "mobile", "setSendSMS (team A) -> TenantSetting");
    ok((await one(`SELECT send_sms FROM vw_LegacyInstallation WHERE team_id = '${TB}'`)).send_sms === true, "team B sees the tenant setting");
    await svc.setfields(TID, "Info text", "mobile", "saad-1");
    await svc.saveFilterChecked(TB, "true");
    await svc.setSendEmail(TA, "true");
    await svc.setSendWhatsapp(TB, "true", "mobile");
    await svc.SosNotificationFor("TEAMS,SMS", TA);
    await svc.followUpIncidentNotificationFor("TEAMS", TA);
    await svc.IncidentMessagesNotificationFor("TEAMS,EMAIL", TB);
    st = await S();
    ok(st.SmsInfoDisplay === "Info text" && st.UpdatedBy === "saad-1", "setfields -> SmsInfoDisplay + UpdatedBy");
    ok(st.LocationFilterEnabled && st.SendEmail && st.SendWhatsapp, "filter / email / whatsapp switches");
    ok(st.SosChannels === "TEAMS,SMS" && st.FollowUpChannels === "TEAMS" && st.IncidentChannels === "TEAMS,EMAIL", "channel settings");

    // ---- admins
    await svc.setSuperAdmin("saad-2,saad-3", TA, "saad-1");
    const admins = async () => (await Q(`SELECT u.AadObjectId a, ta.Role r FROM TenantAdmin ta JOIN TenantUser u ON u.TenantUserId = ta.TenantUserId
      WHERE ta.TenantId = '${TID}' ORDER BY u.AadObjectId`)).map((x) => `${x.a}:${x.r}`).join(",");
    ok((await admins()) === "saad-1:Owner,saad-2:Admin,saad-3:Admin", "setSuperAdmin adds admins, owner kept: " + (await admins()));
    await svc.setSuperAdmin("saad-3", TB, "saad-1");
    ok((await admins()) === "saad-1:Owner,saad-3:Admin", "setSuperAdmin removes admin, owner kept");
    ok((await one(`SELECT super_users FROM vw_LegacyInstallation WHERE team_id = '${TA}'`)).super_users.split(",").sort().join(",") === "saad-1,saad-3",
      "super_users read back");

    // ---- user writes (one TenantUser, whatever the team row)
    await svc.setLanguagePreference("fr", TA, TID, "saad-2", 10001);
    await svc.setDynamicLocation("saad-2", "Pune, India", "manual");
    const u2 = await one(`SELECT * FROM TenantUser WHERE TenantId = '${TID}' AND AadObjectId = 'saad-2'`);
    ok(u2.LanguageId === 10001 && u2.City === "Pune" && u2.Country === "India" && u2.DynamicLocation === "Pune, India", "language + location");
    await svc.updateLastAccessDateTime(TA, "saad-1");
    ok(!!(await one(`SELECT LastAccessOn FROM TenantUser WHERE TenantId = '${TID}' AND AadObjectId = 'saad-1'`)).LastAccessOn, "last access (user)");
    await svc.bulkUpdateMSTeamsTeamsUserProfiles([{ id: "saad-4", city: "Delhi", country: "India", state: "DL", department: "Ops" }], TID);
    ok((await one(`SELECT Department d FROM TenantUser WHERE TenantId = '${TID}' AND AadObjectId = 'saad-4'`)).d === "Ops", "bulk profile update through the view");
    await exec(`UPDATE vw_LegacyTeamsUser set BotBlockedByUser=1 where user_aadobject_id='saad-3'`);
    ok((await one(`SELECT BotBlockedByUser b FROM TenantUser WHERE TenantId = '${TID}' AND AadObjectId = 'saad-3'`)).b === true, "bot blocked flag");

    // ---- usage counters are added once per tenant (not once per team row)
    const ai0 = (await one(`SELECT AiTokensUsed a FROM TenantUsage WHERE TenantId = '${TID}'`)).a;
    await svc.SaveAiTotalToken("saad-1", 100);
    ok(Number((await one(`SELECT AiTokensUsed a FROM TenantUsage WHERE TenantId = '${TID}'`)).a) === Number(ai0) + 100, "AI tokens +100 once");
    await exec(`UPDATE vw_LegacyInstallation SET SENT_VOICE_CALL_COUNT = ISNULL(SENT_VOICE_CALL_COUNT, 0) + 1 WHERE user_tenant_id = '${TID}' AND ISNULL(isDeleted, 0) = 0`);
    ok((await one(`SELECT VoiceCallCount v FROM TenantUsage WHERE TenantId = '${TID}'`)).v === 1, "voice call counter +1 once");

    // ---- AI switch (legacy value inverted) and per-user preferences
    await svc.manageColumns(TA, "DisableAIGenerateMessage", "0", "saad-1");
    ok((await S()).DisableAiGenerateMessage === true, "AI switch '0' -> disabled");
    const info = await svc.getUserTeamInfo("saad-1");
    ok(info[0].length === 2 && info[0].every((r) => r.DisableAIGenerateMessage === "0"), "getUserTeamInfo returns '0' for both teams");
    await svc.manageColumns(TB, "DisableAIGenerateMessage", "1", "saad-1");
    ok((await S()).DisableAiGenerateMessage === false, "AI switch '1' -> enabled");
    await svc.manageColumns(TA, "ManageColums", "a,b", "saad-2");
    await svc.manageColumns(TA, "ManageColums", "a,b,c", "saad-2");
    ok((await one(`SELECT p.Value v FROM UserPreference p JOIN TenantUser u ON u.TenantUserId = p.TenantUserId
      WHERE u.TenantId = '${TID}' AND u.AadObjectId = 'saad-2' AND p.Name = 'ManageColums'`)).v === "a,b,c", "user preference upsert");
    const ui = await svc.getUserInfo(TA, "saad-2");
    ok(ui && ui[0]?.SETTING_VALUE !== undefined, "getUserInfo reads settings view");

    // ---- tenant flags
    await svc.saveRefreshToken(TA, "tok-1", "send_sms");
    ok((await one(`SELECT RefreshTokenEnc r FROM Tenant WHERE TenantId = '${TID}'`)).r === "tok-1", "refresh token");
    await svc.saveAppPermission(TA, 1, TID, "SEND_WHATSAPP");
    ok((await one(`SELECT IsAppPermissionGranted p FROM Tenant WHERE TenantId = '${TID}'`)).p === true, "app permission");
    const allRule = await one(`SELECT r.SosResponderRuleId id, (SELECT COUNT(*) FROM SosResponderRuleUser x WHERE x.SosResponderRuleId = r.SosResponderRuleId) n
      FROM SosResponderRule r WHERE r.TenantId = '${TID}' AND r.Country = 'All' AND r.City = 'All'`);
    ok(allRule && allRule.n === 2, "saveAppPermission creates the All/All responder rule (owner + admin)");
    await svc.saveAppPermission(TB, 1, TID, "send_sms");
    ok((await one(`SELECT COUNT(*) n FROM SosResponderRule WHERE TenantId = '${TID}' AND Country = 'All'`)).n === 1, "second team: no duplicate All/All rule");
    ok((await svc.isWelcomeMessageSend("saad-1")) === false && (await svc.isWelcomeMessageSend("saad-1")) === true, "welcome message flag");
    await svc.updatepostSentPostInstallationFlag(TID, "saad-1", "twoDaysPostInstallation");
    ok((await one(`SELECT PostInstall2DaySent p FROM Tenant WHERE TenantId = '${TID}'`)).p === true, "post-install flag by tenant");
    await svc.saveServiceUrl(TID, "https://new/");
    ok((await one(`SELECT ServiceUrl s FROM Tenant WHERE TenantId = '${TID}'`)).s === "https://smba/", "service url only fills blanks");

    // ---- SOS responder rules (tenant rule, visible from every team)
    await svc.saveSOSResponder(TA, JSON.stringify([{ country: "India", city: "Pune", users: ["saad-2"] }]));
    await svc.saveSOSResponder(TB, JSON.stringify([{ country: "India", city: "Pune", users: ["saad-2", "saad-4"] }]));
    const pune = await Q(`SELECT * FROM vw_LegacySOSResponder WHERE TenantId = '${TID}' AND CITY = 'Pune'`);
    ok(pune.length === 2 && new Set(pune.map((r) => r.ID)).size === 1 && JSON.parse(pune[0].RESPONDER).length === 2,
      "one Pune rule, shown for both teams, responders replaced");
    const ae = await svc.getAdminsOrEmergencyContacts("saad-4", TB);
    ok(Array.isArray(ae), "getAdminsOrEmergencyContacts runs");
    await svc.deleteSOSResponder(TA, "Pune", "India", "");
    ok(!(await one(`SELECT COUNT(*) n FROM SosResponderRule WHERE TenantId = '${TID}' AND City = 'Pune'`)).n, "delete responder rule");

    // ---- SOS requests
    const sos = await sosRepo.createRequest({ userId: "29:sbot4", sentToIds: ["29:sbot1", "29:sbot3"], sentToNames: "\nSet B - Set 1",
      teamIds: `${TB}, ${TA}`, userLocation: "null", triggerSource: "tab" });
    ok(sos && sos.id > 0 && sos.status === "Open" && sos.sent_to_ids === "29:sbot1,29:sbot3" && sos.trigger_source === "tab", "create SOS (legacy row shape)");
    ok((await one(`SELECT COUNT(*) n FROM SosRequestRecipient WHERE SosRequestId = ${sos.id}`)).n === 2, "SOS recipients stored");
    await svc.addComment(sos.id, "help", "05/13/2026 12:48 PM", "saad-4");
    let a = await one(`SELECT * FROM vw_LegacyAssistance WHERE id = ${sos.id}`);
    ok(a.comments === "help" && a.comment_date === "05/13/2026 12:48 PM", "SOS comment + date round trip");
    await exec(`UPDATE vw_LegacyAssistance SET FIRST_RESPONDER = 'saad-1', FIRST_RESPONDER_RESPONDED_AT = GETDATE(), LastUpdatedDateTime = GETDATE(),
      AfterAcknowledgementReminderCount = 0, AfterAcknowledgementLastReminderSentAt = NULL WHERE id = ${sos.id} AND FIRST_RESPONDER IS NULL`);
    const again = await exec(`UPDATE vw_LegacyAssistance SET FIRST_RESPONDER = 'saad-3' WHERE id = ${sos.id} AND FIRST_RESPONDER IS NULL`);
    ok((await one(`SELECT FirstResponder f FROM SosRequest WHERE SosRequestId = ${sos.id}`)).f === "saad-1" && again.rowsAffected[0] === 0,
      "first responder claimed once (rowsAffected 0 on the second claim)");
    await svc.updateSosBeforeAcknowledgementReminder(sos.id, 2, new Date().toISOString());
    await svc.updateSosAfterAcknowledgementResponse(sos.id, "resolved", "saad-1");
    a = await one(`SELECT * FROM vw_LegacyAssistance WHERE id = ${sos.id}`);
    ok(a.BeforeAcknowledgementReminderCount === 2 && a.AfterAcknowledgementResponseStatus === "resolved", "SOS reminder + after-ack response");
    const listA = await svc.getAllUserAssistanceData("saad-1", TA);
    ok((listA || []).some((x) => Number(x.id) === sos.id), "SOS listed for team A (tenant-wide)");
    await svc.updateSosStatus(sos.id, "05/14/2026 02:43 PM", "saad-1", "saad-1");
    a = await one(`SELECT * FROM vw_LegacyAssistance WHERE id = ${sos.id}`);
    ok(a.status === "Closed" && a.closed_at === "05/14/2026 02:43 PM" && a.closed_by_user === "saad-1", "close SOS");
    await exec(`delete from vw_LegacyAssistance where id=${sos.id}`);
    ok(!(await one(`SELECT COUNT(*) n FROM SosRequest WHERE SosRequestId = ${sos.id}`)).n, "delete SOS");

    // ---- subscription
    const sub = async () => one(`SELECT * FROM TenantSubscription WHERE TenantId = '${TID}' AND IsCurrent = 1`);
    const s0 = await sub();
    await svc.updateSubscriptionType(2, TID, 1);
    let s1 = await sub();
    ok(s1.SubscriptionType === 2 && !!s1.TrialStartDate && !!s1.ExpiryDate && s1.PreviousSubscriptionType === 1, "start trial");
    await svc.updateBeforeMessageSentFlag(s0.TenantSubscriptionId, "saad-1", "threeDayBeforeExpiry");
    await svc.updateAfterExpiryMessageSentFlag(s0.TenantSubscriptionId, "saad-1");
    await svc.updateSubcriptionProcessFlag(s0.TenantSubscriptionId, "saad-1");
    s1 = await sub();
    ok(s1.Notified3Day && s1.NotifiedAfterExpiry && s1.IsProcessed && !!s1.StartDate, "subscription flags");
    await exec(`UPDATE vw_LegacySubscription SET BILLING_USAGE_DETAILS = '{"SMS":1}' WHERE ID = ${s0.TenantSubscriptionId}`);
    ok((await sub()).BillingUsageJson === '{"SMS":1}', "billing usage json");
    await svc.updateSubscriptionTypeToTypeOne(TID, s0.TenantSubscriptionId, TA, "saad-1", 2);
    s1 = await sub();
    ok(s1.SubscriptionType === 1 && s1.IsTrialExpired === true && s1.PreviousSubscriptionType === 2, "trial expired -> free");
    ok((await one(`SELECT COUNT(*) n FROM TenantUser WHERE TenantId = '${TID}' AND HasLicense = 1`)).n > 0, "free seats re-assigned");

    // ---- user sync (Tab -> saveInstalledUsers)
    const r = await saveInstalledUsers([{ team_id: TA, user_aadobject_id: "saad-9", user_id: "29:sbot9", user_name: "Set 9", email: "s9@x.com" }], TID, TA, "https://smba/");
    ok(r?.success && (await one(`SELECT COUNT(*) n FROM TeamMember m JOIN TenantUser u ON u.TenantUserId = m.TenantUserId
      WHERE m.TeamId = '${TA}' AND u.AadObjectId = 'saad-9'`)).n === 1, "saveInstalledUsers: user + team link");

    // ---- DeleteTrialTeams: whole tenant removed after 75 days of trial
    await exec(`UPDATE TenantSubscription SET SubscriptionType = 2 WHERE TenantId = '${TID}' AND IsCurrent = 1;
                UPDATE Tenant SET InstalledOn = DATEADD(DAY, -80, GETDATE()) WHERE TenantId = '${TID}'`);
    const job = fs.readFileSync(path.join(srv, "jobs", "DeleteTrialTeams-job.js"), "utf8");
    const delSql = job.match(/const teamsQuery = `([\s\S]*?)`;/)[1];
    const res = await exec(delSql);
    const err = res.recordsets?.find((x) => x[0]?.ErrorMessage);
    ok(!err && !(await one(`SELECT COUNT(*) n FROM Tenant WHERE TenantId = '${TID}'`)).n, "DeleteTrialTeams removes the tenant " + (err ? err[0].ErrorMessage : ""));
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
