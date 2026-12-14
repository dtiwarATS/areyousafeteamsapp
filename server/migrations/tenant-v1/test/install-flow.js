// Bot install-flow test for server/db/dbOperations.js on a MIGRATED database (tenant-v1 applied).
// Runs inside ONE transaction that is always rolled back. Proactive messages and error mails are stubbed.
// Usage: node install-flow.js <path-to-areyousafeteamsapp>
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
  const dbName = (await pool.request().query("SELECT DB_NAME() d")).recordset[0].d;
  if (!(await pool.request().query("SELECT OBJECT_ID('dbo.Tenant') t")).recordset[0].t) {
    console.log(`ABORT: ${dbName} is not migrated (dbo.Tenant missing)`);
    return pool.close();
  }
  console.log("DB:", dbName);
  const t = new sql.Transaction(pool);
  await t.begin();
  const bind = (r, inputs) => {
    for (const [k, v] of Object.entries(inputs || {})) {
      if (v && typeof v === "object" && "type" in v) r.input(k, v.type, v.value);
      else r.input(k, v);
    }
    return r;
  };
  const sent = [];
  stub(path.join(srv, "db", "index.js"), { executeWithRetry: (q, i) => bind(new sql.Request(t), i).query(q) });
  stub(path.join(srv, "db", "dbContext.js"), { getActivePoolPromise: async () => pool });
  stub(path.join(srv, "api", "apiMethods.js"), { sendProactiveMessaageToUser: async (users) => sent.push(...users) });
  stub(path.join(srv, "models", "processError.js"), { processSafetyBotError: (e, a, b, c, m) => console.log("  [err]", m, e?.message) });

  const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) process.exitCode = 1; };
  const Q = async (s) => (await new sql.Request(t).query(s)).recordset;
  try {
    const ops = require(path.join(srv, "db", "dbOperations.js"));
    const TID = "00000000-test-0000-0000-0000000000aa", TEAM = "19:flow-a@thread.tacv2", TEAM2 = "19:flow-b@thread.tacv2";
    const mk = (n) => ({ id: `29:fbot${n}`, aadObjectId: `faad-${n}`, name: `Flow ${n}`, email: `f${n}@x.com`, userPrincipalName: `f${n}@x.com`, userRole: "user", tenantId: TID });
    const cdo = (n, teamId, teamName) => ({ userId: `29:fbot${n}`, userTenantId: TID, userObjId: `faad-${n}`, userName: `Flow ${n}`,
      email: `f${n}@x.com`, teamId, teamName, serviceUrl: "https://smba/", channelId: teamId, channelName: "General" });
    const cnt = async (s) => (await Q(s))[0].n;

    // 1. team install
    const roster = [1, 2, 3, 4, 5].map(mk);
    const comp = await ops.insertCompanyData(cdo(1, TEAM, "Flow A"), roster, "channel");
    ok(comp && comp.teamId === TEAM && comp.userTenantId === TID && comp.teamName === "Flow A", "team install returns Company for the team");
    ok(comp.superUsers.length === 1 && comp.superUsers[0] === "faad-1", "installer is the owner (super_users)");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantUser WHERE TenantId='${TID}'`)) === 5, "5 tenant users");
    ok((await cnt(`SELECT COUNT(*) n FROM TeamMember WHERE TeamId='${TEAM}'`)) === 5, "5 team links");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantUser WHERE TenantId='${TID}' AND HasLicense=1`)) === 5, "5 seats on free plan");
    ok(sent.length === 4 && !sent.some((u) => u.id === "29:fbot1"), "setup message to 4 members, not installer");

    // 2. admin checks + company lookups
    ok(await ops.isAdminUser("faad-1", TEAM), "isAdminUser installer");
    ok(!(await ops.isAdminUser("faad-2", TEAM)), "isAdminUser plain member = false");
    ok((await ops.getCompaniesData("faad-1")).teamId === TEAM, "getCompaniesData(installer) has teamId");
    ok(Object.keys(await ops.getCompaniesData("faad-2")).length === 0, "getCompaniesData(member) = {}");
    ok((await ops.getCompaniesData(null, TID, true)).userTenantId === TID, "getCompaniesData by tenant (filterByTeamID)");
    ok((await ops.getCompanyDataByTeamId(TEAM)).teamId === TEAM, "getCompanyDataByTeamId");

    // 3. settings + admins
    const upd = await ops.updateSuperUserDataByUserAadObjId("faad-1", TEAM, "faad-2", true, "Q1", "Q2", "Q3", "[]", "faad-3",
      true, 2, 15, true, 3, 30, false, "init msg", "all msg", true, '{"a":1}', true);
    ok(upd === true, "updateSuperUserDataByUserAadObjId saved");
    ok(await ops.isAdminUser("faad-2", TEAM), "new admin recognised");
    ok(await ops.isWhoCanCreateIncident("faad-3", TEAM), "who-can-create recognised");
    const c2 = await ops.getCompanyDataByTeamId(TEAM);
    ok(c2.EnableSafetycheckForVisitors === true && c2.SafetycheckForVisitorsQuestion1 === "Q1", "visitor settings saved");
    ok(!(await ops.updateSuperUserDataByUserAadObjId("faad-4", TEAM, "faad-4")), "non-admin cannot save settings");

    // 4. member added / removed
    const add = await ops.addTeamMember(TEAM, [mk(6)], true);
    ok(add.isUserInfoSaved && add.users.length === 6, "member added: team has 6");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantUser WHERE TenantId='${TID}' AND HasLicense=1`)) === 6, "new member got a seat");
    await ops.removeTeamMember(TEAM, "29:fbot6");
    ok((await cnt(`SELECT COUNT(*) n FROM TeamMember WHERE TeamId='${TEAM}'`)) === 5, "member removed: link gone");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantUser WHERE TenantId='${TID}'`)) === 6, "member removed: user kept in tenant");

    // 5. licence details
    const lic = await ops.getUserLicenseDetails("faad-1", TEAM);
    ok(lic.hasLicense && lic.teamName === "Flow A" && lic.adminAadObjId === "faad-1", "getUserLicenseDetails");

    // 6. second team, overlapping roster
    sent.length = 0;
    await ops.insertCompanyData(cdo(2, TEAM2, "Flow B"), [mk(2), mk(3), mk(7)], "channel");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantUser WHERE TenantId='${TID}'`)) === 7, "team B: only 1 new tenant user");
    ok((await ops.getCompanyDataByTenantId(TID, "and AVAILABLE_FOR='Tenant'")).length === 2, "getCompanyDataByTenantId = 2 teams");
    ok((await ops.getCompanyDataByTenantId(TID, "and (isUserInfoSaved is null or isUserInfoSaved = 0)")).length === 0, "isUserInfoSaved filter = none pending");

    // 7. rename, alert channels, feedback, user lookup
    await ops.renameTeam(TEAM2, "Flow B2", TID);
    ok((await Q(`SELECT Name FROM Team WHERE TeamId='${TEAM2}'`))[0].Name === "Flow B2", "renameTeam");
    await ops.saveNARespSelectedTeams(TEAM, [{ teamId: TEAM2, channelId: "19:chan-b", channelName: "Alerts" }], "faad-1");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantAlertChannel WHERE TenantId='${TID}'`)) === 1, "saveNARespSelectedTeams");
    ok(!!(await ops.addFeedbackData({ userId: "29:fbot1", teamId: TEAM, userEmail: "f1@x.com", feedbackContent: "hi" }))?.id, "addFeedbackData");
    const u = await ops.getUserById("faad-3");
    ok(u.length === 1 && u[0].user_id === "29:fbot3" && u[0].tenantid === TID, "getUserById legacy shape");

    // 8. uninstall
    await ops.deleteCompanyDataByuserAadObjId("faad-1", TEAM);
    ok((await Q(`SELECT Status FROM Tenant WHERE TenantId='${TID}'`))[0].Status === "Active", "bot removed from team A: tenant still active");
    ok((await ops.deleteCompanyData(TEAM2, "faad-2")) === true, "team B deleted");
    ok((await Q(`SELECT Status FROM Tenant WHERE TenantId='${TID}'`))[0].Status === "Uninstalled", "last team gone: tenant uninstalled");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantUser WHERE TenantId='${TID}'`)) === 7, "users kept after uninstall");
    ok(!(await ops.isAdminUser("faad-1")), "uninstalled tenant: no admin access");

    // 9. reinstall reactivates, no duplicates
    await ops.insertCompanyData(cdo(1, TEAM, "Flow A"), roster, "channel");
    ok((await Q(`SELECT Status FROM Tenant WHERE TenantId='${TID}'`))[0].Status === "Active", "reinstall: tenant active again");
    ok((await cnt(`SELECT COUNT(*) n FROM TenantSubscription WHERE TenantId='${TID}'`)) === 1, "still one subscription");

    // 10. existing data still readable
    const anyInc = (await Q("SELECT TOP 1 IncidentId FROM IncidentAttachment"))[0];
    if (anyInc) ok(Array.isArray(await ops.getFilesByIncId(anyInc.IncidentId)), "getFilesByIncId on migrated data");
    const realAdmin = (await Q("SELECT TOP 1 u.AadObjectId a FROM TenantAdmin x JOIN TenantUser u ON u.TenantUserId=x.TenantUserId JOIN Tenant t ON t.TenantId=x.TenantId WHERE t.Status='Active' AND x.Role='Owner'"))[0];
    if (realAdmin) ok(!!(await ops.getCompaniesData(realAdmin.a)).userTenantId, "migrated owner resolves to a company");
  } catch (e) {
    console.log("ERROR", e.stack);
    process.exitCode = 1;
  } finally {
    try { await t.rollback(); console.log("ROLLED BACK"); } catch (e) { console.log("rb", e.message); }
    const chk = await pool.request().query("SELECT COUNT(*) n FROM dbo.Tenant WHERE TenantId LIKE '00000000-test%'");
    console.log("post-check test tenants (expect 0):", chk.recordset[0].n);
    await pool.close();
  }
})();
