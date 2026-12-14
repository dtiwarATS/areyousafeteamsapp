/* =====================================================================
   Safety Check: tenant-v1, step 04: CUTOVER SWAP
   Run ONLY in the maintenance window, after:
     - the old release is stopped (no writers),
     - 02-migrate was re-run on the final data and 03-reconcile has no FAIL,
     - the MSTeamsSMSlogs export (README step 3) is done.
   What it does:
     - renames every legacy table/view to zz_legacy_* (kept for rollback, see 04-rollback.sql),
       and disables their triggers,
     - creates the replacement views and audit triggers on the new tables,
     - re-keys LOCATION_CONFIGURATION and desktop_agent_devices,
     - writes the mig.Cutover marker (02-migrate refuses to run after this).
   ===================================================================== */
SET NOCOUNT ON;
SET XACT_ABORT ON;
GO
IF OBJECT_ID('mig.Cutover','U') IS NOT NULL THROW 50002, '04-swap already ran.', 1;
GO
BEGIN TRAN;

/* ---------- 1. rename legacy tables (+ disable their triggers) ---------- */
DECLARE @legacy TABLE (Name sysname);
INSERT @legacy VALUES
 ('MSTeamsInstallationDetails'),('MSTeamsTeamsUsers'),('MSTeamsSubscriptionDetails'),('MSTeamsIncidents'),
 ('MSTeamsMemberResponses'),('MSTeamsMemberResponsesRecurr'),('MSTEAMS_SUB_EVENT'),('MSTeamsIncResponseSelectedUsers'),
 ('MSTeamsIncResponseSelectedTeams'),('MSTeamsIncResponseUserTS'),('MSTeamsAssistance'),('MSTeamsSOSResponder'),
 ('MSTeamsNAResponseSelectedTeams'),('MSTeamsFeedback'),('filesdata'),('SETTINGS'),
 ('MSTeamsSMSlogs'),('BotMessageLogs'),('MSTeamsLog'),                                   -- D7 / Q9: dropped in 05
 ('SlackEvents2'),('SlackFeedback'),('SlackInstallationDetails'),('SlackMemberResponses2'),
 ('slackselectedChannelsIncResp'),('slackselectedUsersIncResponse'),('SlackSubEvents'),('WebexInstallationDetails'); -- D8

DECLARE @n sysname, @sql nvarchar(max);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT Name FROM @legacy WHERE OBJECT_ID('dbo.' + Name, 'U') IS NOT NULL;
OPEN c; FETCH NEXT FROM c INTO @n;
WHILE @@FETCH_STATUS = 0
BEGIN
  SET @sql = N'DISABLE TRIGGER ALL ON dbo.' + QUOTENAME(@n) + N';';
  EXEC (@sql);
  SET @sql = N'dbo.' + @n;
  DECLARE @new sysname = N'zz_legacy_' + @n;
  EXEC sp_rename @sql, @new, 'OBJECT';
  FETCH NEXT FROM c INTO @n;
END
CLOSE c; DEALLOCATE c;

/* ---------- 2. legacy views -> zz_legacy_* ---------- */
IF OBJECT_ID('dbo.vw_MessageActivityLogWithUser','V') IS NOT NULL EXEC sp_rename 'dbo.vw_MessageActivityLogWithUser', 'zz_legacy_vw_MessageActivityLogWithUser', 'OBJECT';
IF OBJECT_ID('dbo.ViewSOSlog','V') IS NOT NULL                     EXEC sp_rename 'dbo.ViewSOSlog', 'zz_legacy_ViewSOSlog', 'OBJECT';
IF OBJECT_ID('dbo.View_Webex_MSTeamsIncidents','V') IS NOT NULL    EXEC sp_rename 'dbo.View_Webex_MSTeamsIncidents', 'zz_legacy_View_Webex_MSTeamsIncidents', 'OBJECT';

/* ---------- 3. re-key small tables ---------- */
IF COL_LENGTH('dbo.LOCATION_CONFIGURATION','TENENT_ID') IS NOT NULL
  EXEC sp_rename 'dbo.LOCATION_CONFIGURATION.TENENT_ID', 'TenantId', 'COLUMN';

IF COL_LENGTH('dbo.desktop_agent_devices','team_id') IS NOT NULL
BEGIN
  -- drop indexes / default constraints that use team_id, then the column
  SET @sql = N'';
  SELECT @sql += N'DROP INDEX ' + QUOTENAME(i.name) + N' ON dbo.desktop_agent_devices;'
  FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
  JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id
  WHERE i.object_id = OBJECT_ID('dbo.desktop_agent_devices') AND col.name = 'team_id' AND i.is_primary_key = 0;
  SELECT @sql += N'ALTER TABLE dbo.desktop_agent_devices DROP CONSTRAINT ' + QUOTENAME(dc.name) + N';'
  FROM sys.default_constraints dc JOIN sys.columns col ON col.object_id = dc.parent_object_id AND col.column_id = dc.parent_column_id
  WHERE dc.parent_object_id = OBJECT_ID('dbo.desktop_agent_devices') AND col.name = 'team_id';
  EXEC (@sql);
  ALTER TABLE dbo.desktop_agent_devices DROP COLUMN team_id;
END

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason) VALUES ('04-swap', CONVERT(nvarchar(30), SYSUTCDATETIME(), 126), 'swap committed');
CREATE TABLE mig.Cutover (CutoverOn datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
INSERT INTO mig.Cutover DEFAULT VALUES;

COMMIT TRAN;
GO

/* ---------- 4. replacement views ---------- */
CREATE OR ALTER VIEW dbo.vw_MessageActivityLogWithUser AS
SELECT
  U.DisplayName AS user_name, U.Country AS COUNTRY, U.City AS CITY, U.Department AS DEPARTMENT,
  MAL.MessageSentVia, MAL.RecipientContact, MAL.DeliveryStatus,
  CASE WHEN MAL.DeliveryStatus IN ('SEND_SUCCESS','SENT_TO_TWILIO','SENT_TO_WHATSAPP','SENT_TO_EMAIL') THEN 'Delivered'
       WHEN MAL.DeliveryStatus IN ('SEND_FAILED','PHONE_NUM_NOT_FOUND','EMAIL_NOT_FOUND') THEN 'Failed'
       WHEN MAL.DeliveryStatus IN ('TEAMS_COMMENT','LINK_CLICKED','BUTTON_CLICKED') THEN ''
  END AS DeliveryCategory,
  MAL.MessageType, MAL.MessageContent, MAL.UserResponse, MAL.is_marked_by_admin,
  (SELECT TOP 1 a.DisplayName FROM dbo.TenantUser a WHERE a.TenantId = MAL.TenantId AND a.AadObjectId = MAL.marked_by_user_id) AS marked_by_admin_name,
  CASE WHEN MAL.DeliveryStatus = 'PHONE_NUM_NOT_FOUND' THEN 'Phone number not found' ELSE MAL.FailureReason END AS FailureReason,
  FORMAT(MAL.EventDateTime, 'dd-MM-yyyy  HH:mm:ss') AS MessageSendDateTime,
  CASE WHEN MAL.DeliveryStatus IN ('PHONE_NUM_NOT_FOUND','SEND_FAILED','SEND_SUCCESS','SENT_TO_WHATSAPP','SENT_TO_EMAIL','EMAIL_NOT_FOUND')
       THEN FORMAT(MAL.EventDateTime, 'dd-MM-yyyy HH:mm:ss') ELSE '' END AS MessageSentAt,
  CASE WHEN MAL.DeliveryStatus IN ('BUTTON_CLICKED','LINK_CLICKED','TEAMS_COMMENT','SAVE_BY_ADMIN')
       THEN FORMAT(MAL.EventDateTime, 'dd-MM-yyyy HH:mm:ss') ELSE '' END AS UserRespondAt,
  COALESCE(MAL.IncidentRef, TRY_CONVERT(int, MAL.IncidentId)) AS IncidentId,
  MAL.IncidentRunId, MAL.TenantId, MAL.TenantUserId
FROM dbo.MessageActivityLog MAL
LEFT JOIN dbo.TenantUser U
  ON U.TenantUserId = MAL.TenantUserId
WHERE MAL.DeliveryStatus NOT IN ('SENDING','SENT_TO_TWILIO','SENT_TO_EMAIL');
GO

CREATE OR ALTER VIEW dbo.ViewSOSlog AS
SELECT s.SosRequestId AS id, s.TenantId, s.RequestedByTenantUserId, s.RequestedByBotUserId AS user_id,
       u.DisplayName AS UserName,
       (SELECT STRING_AGG(CAST(ru.DisplayName AS nvarchar(max)), ', ') WITHIN GROUP (ORDER BY r.SortOrder)
        FROM dbo.SosRequestRecipient r JOIN dbo.TenantUser ru ON ru.TenantUserId = r.TenantUserId
        WHERE r.SosRequestId = s.SosRequestId) AS SentToUserNames,
       s.Comments AS comments,
       CASE WHEN LEN(ISNULL(s.Comments,'')) > 0 THEN s.CommentOn ELSE s.RequestedOn END AS requested_date,
       s.OriginTeamId
FROM dbo.SosRequest s
LEFT JOIN dbo.TenantUser u ON u.TenantUserId = s.RequestedByTenantUserId
WHERE LTRIM(RTRIM(ISNULL(u.DisplayName,''))) <> '';
GO

/* ---------- 5. audit triggers on the new tables (replace TRG_MS_INSTALL/UNINSTALL + dynamic audits) ---------- */
CREATE OR ALTER TRIGGER dbo.trg_Team_InstallAudit ON dbo.Team AFTER INSERT, UPDATE AS
BEGIN
  SET NOCOUNT ON;
  INSERT INTO dbo.AUDIT_TRAIL (UPDATED_IN, ACTION, TEAM_ID, TenantId, UPDATED_BY, UPDATED_DATETIME)
  SELECT 'TEAM', CASE WHEN d.TeamId IS NULL OR (d.IsBotInstalled = 0 AND i.IsBotInstalled = 1) THEN 'INSTALL' ELSE 'UNINSTALL' END,
         i.TeamId, i.TenantId,
         CASE WHEN i.IsBotInstalled = 1 THEN i.InstalledByAadObjectId ELSE i.UninstalledByAadObjectId END, SYSDATETIME()
  FROM inserted i LEFT JOIN deleted d ON d.TeamId = i.TeamId
  WHERE (d.TeamId IS NULL AND i.IsBotInstalled = 1 OR d.IsBotInstalled <> i.IsBotInstalled)
    AND i.TenantId NOT IN (SELECT TenantId FROM dbo.AuditExcludedTenant);   -- Q12: kept as before
END
GO

-- generic column-diff audit: one AUDIT_TRAIL row per changed column
CREATE OR ALTER TRIGGER dbo.trg_Audit_TenantSetting ON dbo.TenantSetting AFTER UPDATE AS
BEGIN
  SET NOCOUNT ON;
  INSERT INTO dbo.AUDIT_TRAIL (UPDATED_IN, ENTITY_ID, ACTION, TEAM_ID, TenantId, FIELD_NAME, [FROM], [TO], UPDATED_BY, UPDATED_DATETIME)
  SELECT 'TenantSetting', i.TenantId, 'UPDATE', i.TenantId, i.TenantId, n.[key], o.[value], n.[value], i.UpdatedBy, SYSDATETIME()
  FROM inserted i JOIN deleted d ON d.TenantId = i.TenantId
  CROSS APPLY OPENJSON((SELECT x.* FROM inserted x WHERE x.TenantId = i.TenantId FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)) n
  CROSS APPLY (SELECT oo.[value] FROM OPENJSON((SELECT y.* FROM deleted y WHERE y.TenantId = i.TenantId FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)) oo
               WHERE oo.[key] = n.[key]) o
  WHERE n.[key] NOT IN ('UpdatedOn','UpdatedBy') AND ISNULL(n.[value], N'~null~') <> ISNULL(o.[value], N'~null~');
END
GO

CREATE OR ALTER TRIGGER dbo.trg_Audit_Incident ON dbo.Incident AFTER UPDATE, DELETE AS
BEGIN
  SET NOCOUNT ON;
  INSERT INTO dbo.AUDIT_TRAIL (UPDATED_IN, ENTITY_ID, ACTION, TEAM_ID, TenantId, FIELD_NAME, [FROM], [TO], UPDATED_BY, UPDATED_DATETIME)
  SELECT 'Incident', CAST(d.IncidentId AS nvarchar(20)), CASE WHEN i.IncidentId IS NULL THEN 'DELETE' ELSE 'UPDATE' END,
         d.TenantId, d.TenantId, o.[key], o.[value], n.[value], ISNULL(i.UpdatedBy, d.UpdatedBy), SYSDATETIME()
  FROM deleted d LEFT JOIN inserted i ON i.IncidentId = d.IncidentId
  CROSS APPLY OPENJSON((SELECT y.* FROM deleted y WHERE y.IncidentId = d.IncidentId FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)) o
  OUTER APPLY (SELECT nn.[value] FROM OPENJSON((SELECT x.* FROM inserted x WHERE x.IncidentId = d.IncidentId FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)) nn
               WHERE nn.[key] = o.[key]) n
  WHERE o.[key] NOT IN ('UpdatedOn','UpdatedBy')
    AND (i.IncidentId IS NULL OR ISNULL(n.[value], N'~null~') <> ISNULL(o.[value], N'~null~'));
END
GO
PRINT '04-swap done. Deploy the new release now.';
