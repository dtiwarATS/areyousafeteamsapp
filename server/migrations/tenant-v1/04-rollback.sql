/* =====================================================================
   Safety Check: tenant-v1: ROLLBACK of 04-swap
   Restores the legacy table/view names so the OLD release can run again.
   Data written to the NEW tables after cutover is NOT copied back.
   Run only inside the rollback window, before 05-drop-legacy.
   ===================================================================== */
SET NOCOUNT ON;
SET XACT_ABORT ON;
GO
IF OBJECT_ID('mig.Cutover','U') IS NULL THROW 50003, 'No cutover marker: nothing to roll back.', 1;
GO
BEGIN TRAN;

DROP TRIGGER IF EXISTS dbo.trg_Team_InstallAudit;
DROP TRIGGER IF EXISTS dbo.trg_Audit_TenantSetting;
DROP TRIGGER IF EXISTS dbo.trg_Audit_Incident;
DROP VIEW IF EXISTS dbo.vw_MessageActivityLogWithUser;
DROP VIEW IF EXISTS dbo.ViewSOSlog;
DROP VIEW IF EXISTS dbo.vw_LegacyIncident, dbo.vw_LegacyMemberResponse, dbo.vw_LegacyMemberResponseRecurr, dbo.vw_LegacySubEvent,
  dbo.vw_LegacyIncResponseSelectedUsers, dbo.vw_LegacyIncResponseSelectedTeams, dbo.vw_LegacyFiles,
  dbo.vw_LegacyTeamsUser, dbo.vw_LegacyInstallation, dbo.vw_LegacySubscription, dbo.vw_LegacyAssistance, dbo.vw_LegacySOSResponder, dbo.vw_LegacySettings;
DROP PROCEDURE IF EXISTS dbo.uspSetSosRuleUsers;
DROP FUNCTION IF EXISTS dbo.fnLegacyDt, dbo.fnUsDt;
DROP FUNCTION IF EXISTS dbo.fnIsoZ;

DECLARE @n sysname, @old nvarchar(300), @sql nvarchar(max);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
  SELECT name FROM sys.objects WHERE name LIKE 'zz[_]legacy[_]%' AND type IN ('U','V') AND schema_id = SCHEMA_ID('dbo');
OPEN c; FETCH NEXT FROM c INTO @n;
WHILE @@FETCH_STATUS = 0
BEGIN
  SET @old = N'dbo.' + @n;
  DECLARE @orig sysname = SUBSTRING(@n, LEN('zz_legacy_') + 1, 200);
  EXEC sp_rename @old, @orig, 'OBJECT';
  IF OBJECTPROPERTY(OBJECT_ID('dbo.' + @orig), 'IsUserTable') = 1
  BEGIN
    SET @sql = N'ENABLE TRIGGER ALL ON dbo.' + QUOTENAME(@orig) + N';';
    EXEC (@sql);
  END
  FETCH NEXT FROM c INTO @n;
END
CLOSE c; DEALLOCATE c;

IF COL_LENGTH('dbo.LOCATION_CONFIGURATION','TenantId') IS NOT NULL
  EXEC sp_rename 'dbo.LOCATION_CONFIGURATION.TenantId', 'TENENT_ID', 'COLUMN';

-- desktop_agent_devices.team_id was dropped: re-add as nullable; agents re-pair or the old release fills it
IF COL_LENGTH('dbo.desktop_agent_devices','team_id') IS NULL
  ALTER TABLE dbo.desktop_agent_devices ADD team_id nvarchar(256) NULL;

DROP TABLE mig.Cutover;
COMMIT TRAN;
GO
PRINT 'Rollback done: legacy names restored. Redeploy the old release.';
