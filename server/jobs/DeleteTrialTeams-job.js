const { parentPort } = require("worker_threads");
const db = require("../db");
const { processSafetyBotError } = require("../models/processError");
const tab = require("../tab/AreYouSafeTab");
const { runGuardedJob } = require("../utils/jobGuard");

(async () => {
  await runGuardedJob(
    "DeleteTrialTeams",
    async () => {
  try {
    // Get all active teams from database
    // Tenant model: a trial subscription covers the whole tenant, so a tenant whose trial
    // started > 75 days ago (first install) is removed as a whole (same data the per-team job removed,
    // plus its SOS requests, which reference the tenant users).
    const teamsQuery = `
SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;

    DECLARE @T TABLE (TenantId nvarchar(64) PRIMARY KEY);
    INSERT INTO @T (TenantId)
    SELECT t.TenantId
    FROM dbo.Tenant t
    JOIN dbo.TenantSubscription s ON s.TenantId = t.TenantId AND s.IsCurrent = 1
    WHERE s.SubscriptionType IN (2)
      AND COALESCE(t.InstalledOn, t.CreatedOn) < DATEADD(DAY, -75, GETDATE());

    DECLARE @I TABLE (IncidentId int PRIMARY KEY);
    INSERT INTO @I SELECT IncidentId FROM dbo.Incident WHERE TenantId IN (SELECT TenantId FROM @T);

    -- incident logs, then incidents (runs, recipients, responses, targets, files, schedule cascade)
    DELETE FROM dbo.MessageActivityLog WHERE IncidentRef IN (SELECT IncidentId FROM @I);
    DELETE FROM dbo.Incident WHERE IncidentId IN (SELECT IncidentId FROM @I);

    -- SOS (recipients / rule users cascade)
    DELETE FROM dbo.SosRequest WHERE TenantId IN (SELECT TenantId FROM @T);
    DELETE FROM dbo.SosResponderRule WHERE TenantId IN (SELECT TenantId FROM @T);

    -- teams (team members cascade), admins, preferences (cascade), users
    DELETE FROM dbo.TenantAlertChannel WHERE TenantId IN (SELECT TenantId FROM @T);
    DELETE FROM dbo.Team WHERE TenantId IN (SELECT TenantId FROM @T);
    DELETE FROM dbo.TenantAdmin WHERE TenantId IN (SELECT TenantId FROM @T);
    DELETE FROM dbo.TenantUser WHERE TenantId IN (SELECT TenantId FROM @T);

    -- settings, usage, subscription (all rows), tenant
    DELETE FROM dbo.TenantSetting WHERE TenantId IN (SELECT TenantId FROM @T);
    DELETE FROM dbo.TenantUsage WHERE TenantId IN (SELECT TenantId FROM @T);
    DELETE FROM dbo.TenantSubscription WHERE TenantId IN (SELECT TenantId FROM @T);
    DELETE FROM dbo.Tenant WHERE TenantId IN (SELECT TenantId FROM @T);

    COMMIT TRANSACTION;
    SELECT COUNT(*) AS deletedTenants FROM @T;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    SELECT ERROR_MESSAGE() AS ErrorMessage, ERROR_LINE() AS ErrorLine;
END CATCH;
    `;
    const data = await db.getDataFromDB(teamsQuery);
    console.log(data);
  } catch (err) {
    console.error(err);
    console.log(`Error in DeleteTrialTeams-job job: ${err.message}`);
    processSafetyBotError(err, "", "", "", "Error in DeleteTrialTeams-job job");
  } finally {
    console.log("Completed DeleteTrialTeams-job job");
  }
    },
    { exitWhenSkipped: false },
  );

  if (parentPort) parentPort.postMessage("done");
  else process.exit(0);
})();
