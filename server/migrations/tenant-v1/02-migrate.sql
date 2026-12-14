/* =====================================================================
   Safety Check: tenant-first migration (tenant-v1), step 02: DATA
   Copies legacy data into the tables from 01-schema.sql.
   - Re-runnable before cutover: it wipes the NEW tables and rebuilds them.
   - Refuses to run after 04-swap (mig.Cutover marker).
   - Legacy tables are only READ (plus nullable backfill columns on
     MessageActivityLog / EMAIL_LOGS / AUDIT_TRAIL).
   Decisions: SC_Teams/docs/TENANT_DB_REDESIGN.md (D1–D9, Q1–Q12)
   ===================================================================== */
SET NOCOUNT ON;
SET XACT_ABORT ON;
GO
IF OBJECT_ID('mig.Cutover','U') IS NOT NULL
  THROW 50001, 'Cutover already done (mig.Cutover exists). 02-migrate must not run again.', 1;
GO

/* ---------- helpers ---------- */
CREATE OR ALTER FUNCTION mig.fnDt (@s nvarchar(200)) RETURNS datetime2 AS
BEGIN
  RETURN COALESCE(TRY_CONVERT(datetime2, @s, 127), TRY_CONVERT(datetime2, @s, 126), TRY_CONVERT(datetime2, @s));
END
GO
CREATE OR ALTER FUNCTION mig.fnClean (@s nvarchar(max)) RETURNS nvarchar(max) AS
BEGIN
  -- legacy code stored the literal strings 'null' / 'undefined'
  RETURN CASE WHEN @s IS NULL OR LTRIM(RTRIM(@s)) IN ('', 'null', 'undefined') THEN NULL ELSE LTRIM(RTRIM(@s)) END;
END
GO

BEGIN TRY
BEGIN TRAN;

/* ---------- 0. reset NEW tables (children first) ---------- */
DELETE FROM dbo.SosResponderRuleUser;  DELETE FROM dbo.SosResponderRule;
DELETE FROM dbo.SosRequestRecipient;   DELETE FROM dbo.SosRequest;
DELETE FROM dbo.IncidentAttachment;    DELETE FROM dbo.IncidentResponse;  DELETE FROM dbo.IncidentRun;
DELETE FROM dbo.IncidentSchedule;      DELETE FROM dbo.IncidentResponseTarget;
DELETE FROM dbo.IncidentRecipientFilter; DELETE FROM dbo.IncidentRecipient; DELETE FROM dbo.Incident;
DELETE FROM dbo.TenantSubscriptionEvent; DELETE FROM dbo.TenantSubscription;
DELETE FROM dbo.TenantAlertChannel; DELETE FROM dbo.UserPreference; DELETE FROM dbo.TenantAdmin;
DELETE FROM dbo.TeamMember; DELETE FROM dbo.Team; DELETE FROM dbo.TenantUser;
DELETE FROM dbo.TenantUsage; DELETE FROM dbo.TenantSetting; DELETE FROM dbo.Feedback; DELETE FROM dbo.Tenant;
DELETE FROM mig.UserMap; DELETE FROM mig.SettingConflict; DELETE FROM mig.Orphan;
DBCC CHECKIDENT ('dbo.TenantUser', RESEED, 0) WITH NO_INFOMSGS;
DBCC CHECKIDENT ('dbo.IncidentRun', RESEED, 0) WITH NO_INFOMSGS;
DBCC CHECKIDENT ('dbo.IncidentResponse', RESEED, 0) WITH NO_INFOMSGS;

/* ---------- staging: install rows with a resolved "latest" rank ---------- */
IF OBJECT_ID('tempdb..#inst') IS NOT NULL DROP TABLE #inst;
SELECT i.*,
       mig.fnDt(i.created_date)        AS CreatedOnDt,
       mig.fnDt(i.uninstallation_date) AS UninstalledOnDt,
       ROW_NUMBER() OVER (PARTITION BY i.user_tenant_id ORDER BY i.LastUpdatedDateTime DESC, i.id DESC) AS rnTenantLatest,
       ROW_NUMBER() OVER (PARTITION BY i.user_tenant_id ORDER BY mig.fnDt(i.created_date), i.id)        AS rnTenantFirst,
       ROW_NUMBER() OVER (PARTITION BY i.team_id        ORDER BY i.LastUpdatedDateTime DESC, i.id DESC) AS rnTeamLatest
INTO #inst
FROM dbo.MSTeamsInstallationDetails i
WHERE ISNULL(i.user_tenant_id,'') <> '';

/* ---------- staging: users with resolved tenant ---------- */
IF OBJECT_ID('tempdb..#usr') IS NOT NULL DROP TABLE #usr;
SELECT u.*,
       COALESCE(NULLIF(LTRIM(RTRIM(u.tenantid)),''), ti.user_tenant_id) AS TenantIdR
INTO #usr
FROM dbo.MSTeamsTeamsUsers u
OUTER APPLY (SELECT TOP 1 x.user_tenant_id FROM #inst x WHERE x.team_id = u.team_id) ti
WHERE ISNULL(u.user_aadobject_id,'') <> '';

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsTeamsUsers', CAST(id AS nvarchar(20)), 'no tenant id resolvable' FROM #usr WHERE TenantIdR IS NULL;
DELETE FROM #usr WHERE TenantIdR IS NULL;

/* =====================================================================
   1. Tenant
   ===================================================================== */
INSERT INTO dbo.Tenant (TenantId, Status, FirstInstallSource, InstalledOn, InstalledByAadObjectId,
  UninstalledOn, UninstalledByAadObjectId, ServiceUrl, BotBlockedByTenant, IsAppPermissionGranted,
  RefreshTokenEnc, WelcomeMessageSent, PostInstall2DaySent, PostInstall7DaySent, PostInstall15DaySent,
  FreeAccessConfirmSent, LastAccessOn, DisplayName)
SELECT t.TenantId,
       CASE WHEN agg.ActiveRows = 0 AND agg.Rows_ > 0 THEN 'Uninstalled' ELSE 'Active' END,
       CASE WHEN agg.Rows_ > 0 THEN 'Team' ELSE 'Personal' END,
       agg.InstalledOn, f.user_obj_id,
       CASE WHEN agg.ActiveRows = 0 AND agg.Rows_ > 0 THEN agg.LastUninstalledOn END,
       CASE WHEN agg.ActiveRows = 0 AND agg.Rows_ > 0 THEN l.uninstallation_user_aadObjid END,
       l.serviceUrl, ISNULL(agg.BotBlocked,0), ISNULL(agg.AppPerm,0), rt.refresh_token,
       ISNULL(agg.Welcome,0), ISNULL(agg.P2,0), ISNULL(agg.P7,0), ISNULL(agg.P15,0), ISNULL(agg.FreeConf,0),
       agg.LastAccess, f.team_name
FROM (SELECT user_tenant_id AS TenantId FROM #inst
      UNION SELECT TenantIdR FROM #usr
      UNION SELECT TenantId FROM dbo.MSTeamsSubscriptionDetails WHERE ISNULL(TenantId,'') <> '') t
OUTER APPLY (SELECT COUNT(*) Rows_,
                    SUM(CASE WHEN x.uninstallation_date IS NULL AND ISNULL(x.isDeleted,0)=0 THEN 1 ELSE 0 END) ActiveRows,
                    MIN(x.CreatedOnDt) InstalledOn, MAX(x.UninstalledOnDt) LastUninstalledOn,
                    MAX(CAST(ISNULL(x.BotBlockedByTenant,0) AS int)) BotBlocked,
                    MAX(CAST(ISNULL(TRY_CONVERT(bit, x.IS_APP_PERMISSION_GRANTED),0) AS int)) AppPerm,
                    MAX(CAST(ISNULL(x.welcomeMessageSent,0) AS int)) Welcome,
                    MAX(CAST(ISNULL(x.twoDaysPostInstallation,0) AS int)) P2,
                    MAX(CAST(ISNULL(x.sevenDaysPostInstallation,0) AS int)) P7,
                    MAX(CAST(ISNULL(x.fifteenDaysPostInstallation,0) AS int)) P15,
                    MAX(CAST(ISNULL(x.freeAccessConfirmMessageSent,0) AS int)) FreeConf,
                    MAX(x.LAST_ACCESS_DATE_TIME) LastAccess
             FROM #inst x WHERE x.user_tenant_id = t.TenantId) agg
OUTER APPLY (SELECT TOP 1 * FROM #inst x WHERE x.user_tenant_id = t.TenantId AND x.rnTenantLatest = 1) l
OUTER APPLY (SELECT TOP 1 * FROM #inst x WHERE x.user_tenant_id = t.TenantId AND x.rnTenantFirst = 1) f
OUTER APPLY (SELECT TOP 1 x.refresh_token FROM #inst x
             WHERE x.user_tenant_id = t.TenantId AND mig.fnClean(x.refresh_token) IS NOT NULL
             ORDER BY x.LastUpdatedDateTime DESC, x.id DESC) rt
WHERE t.TenantId IS NOT NULL;

/* =====================================================================
   2. TenantSetting: the most recently updated row wins (D3)
   ===================================================================== */
INSERT INTO dbo.TenantSetting (TenantId, SendSms, SendWhatsapp, SendEmail, PhoneField, SmsInfoDisplay,
  LocationFilterEnabled, EmergencyContactsJson, IncidentChannels, FollowUpChannels, SosChannels,
  WhoCanCreateIncident, DefaultLanguage, ShowSosButton, DisableAiGenerateMessage, VisitorCheckEnabled,
  VisitorQuestion1, VisitorQuestion2, VisitorQuestion3,
  SosRemindBeforeAckEnabled, SosRemindBeforeAckMaxCount, SosRemindBeforeAckIntervalMin, SosRemindBeforeAckNotifyInitiator, SosRemindBeforeAckMessage,
  SosRemindAfterAckEnabled, SosRemindAfterAckMaxCount, SosRemindAfterAckIntervalMin, SosRemindAfterAckNotifyBoth, SosRemindAfterAckMessage,
  SosReminderBeforeUpdatedOn, SosReminderAfterUpdatedOn, IntegrationConfigJson, WhatsappTokenEnc, WhatsappPhoneNumberId,
  UpdatedOn, UpdatedBy)
SELECT t.TenantId,
  ISNULL(TRY_CONVERT(bit, l.send_sms),0), ISNULL(TRY_CONVERT(bit, l.SEND_WHATSAPP),0), ISNULL(TRY_CONVERT(bit, l.SEND_EMAIL),0),
  l.PHONE_FIELD, l.SMS_INFO_DISPLAY, ISNULL(TRY_CONVERT(bit, l.FILTER_ENABLED),0), l.EMERGENCY_CONTACTS,
  l.SEND_INCIDENT_MESSAGES_VIA, l.FOLLOW_UP_INCIDENT_NOTIFICATION, l.SOS_NOTIFICATION,
  l.WHO_CAN_CREATE_INCIDENT, l.LANGUAGE, ISNULL(TRY_CONVERT(bit, l.SHOW_SOS_BUTTON),1),
  ISNULL(ai.v,0),
  ISNULL(TRY_CONVERT(bit, l.EnableSafetycheckForVisitors),0),
  l.SafetycheckForVisitorsQuestion1, l.SafetycheckForVisitorsQuestion2, l.SafetycheckForVisitorsQuestion3,
  ISNULL(l.IsReminderEnabledBeforeAcknowledgement,0), ISNULL(l.MaxReminderCountBeforeAcknowledgement,0),
  ISNULL(l.ReminderIntervalMinutesBeforeAcknowledgement,0), ISNULL(l.NotifyInitiatorIfNoResponseBeforeAcknowledgement,0),
  l.NotifyNoResponseBeforeAcknowledgementMessage,
  ISNULL(l.IsReminderEnabledAfterAcknowledgement,0), ISNULL(l.MaxReminderCountAfterAcknowledgement,0),
  ISNULL(l.ReminderIntervalMinutesAfterAcknowledgement,0), ISNULL(l.NotifyInitiatorAndResponderIfNoResponseAfterAcknowledgement,0),
  l.NotifyNoResponseAfterAcknowledgementMessage,
  l.SOS_REMINDER_BEFORE_ACKNOWLEDGEMENT_UPDATED_AT, l.SOS_REMINDER_AFTER_ACKNOWLEDGEMENT_UPDATED_AT,
  l.INTEGRATION_CONFIGURE, l.WHATSAPP_TOKEN, l.WHATSAPP_PHONE_NUMBER_ID,
  ISNULL(l.LastUpdatedDateTime, SYSUTCDATETIME()), l.LAST_UPDATED_BY
FROM dbo.Tenant t
OUTER APPLY (SELECT TOP 1 * FROM #inst x WHERE x.user_tenant_id = t.TenantId AND x.rnTenantLatest = 1) l
OUTER APPLY (-- legacy value is inverted: the Tab stores "1" when AI generation is ENABLED
             SELECT TOP 1 CASE WHEN LOWER(LTRIM(RTRIM(s.SETTING_VALUE))) IN ('true','1','yes') THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END v
             FROM dbo.SETTINGS s JOIN #inst x ON x.team_id = s.TEAM_ID
             WHERE x.user_tenant_id = t.TenantId AND s.SETTING_NAME = 'DisableAIGenerateMessage'
             ORDER BY s.[DATETIME] DESC, s.SETTING_ID DESC) ai;   -- Q7: tenant level, latest wins

-- conflict report: settings whose value differs between a tenant's team rows
;WITH v AS (
  SELECT x.user_tenant_id TenantId, x.team_id, x.rnTenantLatest, s.Name, s.Val
  FROM #inst x
  CROSS APPLY (VALUES
    ('SendSms', CAST(x.send_sms AS nvarchar(4000))), ('SendWhatsapp', CAST(x.SEND_WHATSAPP AS nvarchar(4000))),
    ('SendEmail', CAST(x.SEND_EMAIL AS nvarchar(4000))), ('PhoneField', CAST(x.PHONE_FIELD AS nvarchar(4000))),
    ('LocationFilterEnabled', CAST(x.FILTER_ENABLED AS nvarchar(4000))),
    ('EmergencyContacts', CAST(x.EMERGENCY_CONTACTS AS nvarchar(4000))),
    ('IncidentChannels', CAST(x.SEND_INCIDENT_MESSAGES_VIA AS nvarchar(4000))),
    ('FollowUpChannels', CAST(x.FOLLOW_UP_INCIDENT_NOTIFICATION AS nvarchar(4000))),
    ('SosChannels', CAST(x.SOS_NOTIFICATION AS nvarchar(4000))),
    ('WhoCanCreateIncident', CAST(x.WHO_CAN_CREATE_INCIDENT AS nvarchar(4000))),
    ('SuperUsers', CAST(x.super_users AS nvarchar(4000))),
    ('VisitorCheckEnabled', CAST(x.EnableSafetycheckForVisitors AS nvarchar(4000))),
    ('IntegrationConfig', CAST(x.INTEGRATION_CONFIGURE AS nvarchar(4000))),
    ('SosRemindBeforeAck', CONVERT(nvarchar(4000), CONCAT(x.IsReminderEnabledBeforeAcknowledgement,'|',x.MaxReminderCountBeforeAcknowledgement,'|',x.ReminderIntervalMinutesBeforeAcknowledgement))),
    ('SosRemindAfterAck',  CONVERT(nvarchar(4000), CONCAT(x.IsReminderEnabledAfterAcknowledgement,'|',x.MaxReminderCountAfterAcknowledgement,'|',x.ReminderIntervalMinutesAfterAcknowledgement)))
  ) s(Name, Val)
)
INSERT INTO mig.SettingConflict (TenantId, SettingName, DistinctValues, ValuesSample, ChosenFromTeamId)
SELECT TenantId, Name, COUNT(DISTINCT ISNULL(Val,N'<null>')),
       STRING_AGG(CAST(CONCAT(team_id, N'=', ISNULL(Val,N'<null>')) AS nvarchar(max)), N' || '),
       MAX(CASE WHEN rnTenantLatest = 1 THEN team_id END)
FROM v GROUP BY TenantId, Name
HAVING COUNT(DISTINCT ISNULL(Val,N'<null>')) > 1;

/* =====================================================================
   3. TenantUsage: counters are already tenant-wide, so take the MAX
   ===================================================================== */
INSERT INTO dbo.TenantUsage (TenantId, SmsSentCount, WhatsappSentCount, VoiceCallCount, AiTokensUsed)
SELECT t.TenantId, ISNULL(MAX(x.sent_sms_count),0), ISNULL(MAX(x.SENT_WHATSAPP_COUNT),0),
       ISNULL(MAX(x.SENT_VOICE_CALL_COUNT),0), ISNULL(MAX(TRY_CONVERT(bigint, x.AI_TOKENS_USED)),0)
FROM dbo.Tenant t LEFT JOIN #inst x ON x.user_tenant_id = t.TenantId
GROUP BY t.TenantId;

/* =====================================================================
   4. Team (one row per team id, latest install row)
   ===================================================================== */
INSERT INTO dbo.Team (TeamId, TenantId, Name, GeneralChannelId, GeneralChannelName, ServiceUrl, IsBotInstalled,
  InstalledOn, InstalledByAadObjectId, UninstalledOn, UninstalledByAadObjectId, BotBlocked)
SELECT x.team_id, x.user_tenant_id, x.team_name, x.channelId, x.channelName, x.serviceUrl,
       CASE WHEN x.uninstallation_date IS NULL AND ISNULL(x.isDeleted,0)=0 THEN 1 ELSE 0 END,
       x.CreatedOnDt, x.user_obj_id, x.UninstalledOnDt, x.uninstallation_user_aadObjid, ISNULL(x.BotBlockedByTenant,0)
FROM #inst x
WHERE x.rnTeamLatest = 1 AND ISNULL(x.team_id,'') <> '';

-- teams that only appear in the user table (install row gone): keep them as uninstalled so links/history resolve
INSERT INTO dbo.Team (TeamId, TenantId, IsBotInstalled)
SELECT u.team_id, MIN(u.TenantIdR), 0
FROM #usr u
WHERE ISNULL(u.team_id,'') <> '' AND NOT EXISTS (SELECT 1 FROM dbo.Team t WHERE t.TeamId = u.team_id)
GROUP BY u.team_id;

/* =====================================================================
   5. TenantUser: de-duplicated by (tenant, aad)
   ===================================================================== */
;WITH r AS (
  SELECT u.*, ROW_NUMBER() OVER (PARTITION BY u.TenantIdR, u.user_aadobject_id ORDER BY u.LastUpdatedDateTime DESC, u.id DESC) rn
  FROM #usr u
)
INSERT INTO dbo.TenantUser (TenantId, AadObjectId, BotUserId, ConversationId, DisplayName, Email, UserPrincipalName,
  Phone, Country, State, City, Department, DynamicLocation, LanguageId, TeamsRole, HasLicense, LicenseAssignedOn,
  BotBlockedByUser, HasPersonalInstall, Source, SetupCompleted, LinkCode, LinkCodeExpiresOn, IsActive,
  LastAccessOn, UpdatedBy)
SELECT l.TenantIdR, l.user_aadobject_id,
       COALESCE(mig.fnClean(l.user_id), bu.user_id),
       cv.conversationId,
       l.user_name, mig.fnClean(l.email), mig.fnClean(l.userPrincipalName),
       COALESCE(mig.fnClean(l.PHONE_NUMBER), ph.PHONE_NUMBER),
       LEFT(mig.fnClean(l.COUNTRY),200), LEFT(mig.fnClean(l.STATE),200), LEFT(mig.fnClean(l.CITY),200), LEFT(mig.fnClean(l.DEPARTMENT),200),
       l.DYNAMIC_LOCATION,
       CASE WHEN EXISTS (SELECT 1 FROM dbo.SYS_LANGUAGE sl WHERE sl.LANGUAGE_ID = l.LANGUAGE_ID) THEN l.LANGUAGE_ID END,
       l.userRole,
       a.HasLicense, CASE WHEN a.HasLicense = 1 THEN SYSUTCDATETIME() END,
       a.Blocked, a.Personal,
       CASE WHEN a.AnyMember = 1 THEN 'TeamRoster' ELSE 'Policy' END,
       a.Setup, lc.Generated_code, lc.Generated_code_expires_at, 1, a.LastAccess, l.LAST_UPDATED_BY
FROM r l
CROSS APPLY (SELECT MAX(CAST(ISNULL(x.hasLicense,0) AS int)) HasLicense,
                    MAX(CAST(ISNULL(x.BotBlockedByUser,0) AS int)) Blocked,
                    MAX(CASE WHEN x.IS_TEAM_MEMBER = 0 THEN 1 ELSE 0 END) Personal,
                    MAX(CASE WHEN x.IS_TEAM_MEMBER = 1 THEN 1 ELSE 0 END) AnyMember,
                    MAX(CAST(ISNULL(x.SETUPCOMPLETED,0) AS int)) Setup,
                    MAX(x.LAST_ACCESS_DATE_TIME) LastAccess
             FROM #usr x WHERE x.TenantIdR = l.TenantIdR AND x.user_aadobject_id = l.user_aadobject_id) a
OUTER APPLY (SELECT TOP 1 x.conversationId FROM #usr x
             WHERE x.TenantIdR = l.TenantIdR AND x.user_aadobject_id = l.user_aadobject_id AND mig.fnClean(x.conversationId) IS NOT NULL
             ORDER BY x.LastUpdatedDateTime DESC, x.id DESC) cv
OUTER APPLY (SELECT TOP 1 x.user_id FROM #usr x
             WHERE x.TenantIdR = l.TenantIdR AND x.user_aadobject_id = l.user_aadobject_id AND mig.fnClean(x.user_id) IS NOT NULL
             ORDER BY x.LastUpdatedDateTime DESC, x.id DESC) bu
OUTER APPLY (SELECT TOP 1 x.PHONE_NUMBER FROM #usr x
             WHERE x.TenantIdR = l.TenantIdR AND x.user_aadobject_id = l.user_aadobject_id AND mig.fnClean(x.PHONE_NUMBER) IS NOT NULL
             ORDER BY x.LastUpdatedDateTime DESC, x.id DESC) ph
OUTER APPLY (SELECT TOP 1 x.Generated_code, x.Generated_code_expires_at FROM #usr x
             WHERE x.TenantIdR = l.TenantIdR AND x.user_aadobject_id = l.user_aadobject_id AND x.Generated_code IS NOT NULL
             ORDER BY x.Generated_code_expires_at DESC) lc
WHERE l.rn = 1;

-- installers that never got a user row
INSERT INTO dbo.TenantUser (TenantId, AadObjectId, BotUserId, DisplayName, Email, Source)
SELECT x.user_tenant_id, x.user_obj_id, MAX(mig.fnClean(x.user_id)), MAX(x.user_name), MAX(mig.fnClean(x.email)), 'TeamRoster'
FROM #inst x
WHERE ISNULL(x.user_obj_id,'') <> ''
  AND NOT EXISTS (SELECT 1 FROM dbo.TenantUser t WHERE t.TenantId = x.user_tenant_id AND t.AadObjectId = x.user_obj_id)
GROUP BY x.user_tenant_id, x.user_obj_id;

-- super users that never got a user row (keep their admin right; profile fills on next sync)
INSERT INTO dbo.TenantUser (TenantId, AadObjectId, Source)
SELECT DISTINCT x.user_tenant_id, LTRIM(RTRIM(s.value)), 'TeamRoster'
FROM #inst x CROSS APPLY STRING_SPLIT(ISNULL(x.super_users,''), ',') s
WHERE LTRIM(RTRIM(s.value)) <> ''
  AND NOT EXISTS (SELECT 1 FROM dbo.TenantUser t WHERE t.TenantId = x.user_tenant_id AND t.AadObjectId = LTRIM(RTRIM(s.value)));

-- user map: every legacy (tenant, aad, bot id) -> TenantUserId
INSERT INTO mig.UserMap (TenantId, AadObjectId, BotUserId, TenantUserId)
SELECT DISTINCT k.TenantId, k.Aad, k.Bot, t.TenantUserId
FROM (SELECT TenantIdR TenantId, user_aadobject_id Aad, mig.fnClean(user_id) Bot FROM #usr
      UNION SELECT user_tenant_id, user_obj_id, mig.fnClean(user_id) FROM #inst WHERE ISNULL(user_obj_id,'') <> '') k
JOIN dbo.TenantUser t ON t.TenantId = k.TenantId AND t.AadObjectId = k.Aad;

-- bot id (29:...) -> TenantUserId lookup used by incidents/responses/SOS
IF OBJECT_ID('tempdb..#bot') IS NOT NULL DROP TABLE #bot;
SELECT BotUserId, MIN(TenantUserId) TenantUserId, COUNT(DISTINCT TenantUserId) n
INTO #bot FROM mig.UserMap WHERE BotUserId IS NOT NULL GROUP BY BotUserId;
CREATE UNIQUE CLUSTERED INDEX IX_bot ON #bot (BotUserId);
INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'mig.UserMap', BotUserId, CONCAT('bot id maps to ', n, ' tenant users; lowest id used') FROM #bot WHERE n > 1;

/* =====================================================================
   6. TeamMember: real roster rows only (IS_TEAM_MEMBER = 1)
   ===================================================================== */
INSERT INTO dbo.TeamMember (TeamId, TenantUserId)
SELECT DISTINCT u.team_id, m.TenantUserId
FROM #usr u
JOIN mig.UserMap m ON m.TenantId = u.TenantIdR AND m.AadObjectId = u.user_aadobject_id
JOIN dbo.Team t ON t.TeamId = u.team_id
WHERE u.IS_TEAM_MEMBER = 1;

/* =====================================================================
   7. TenantAdmin = installers (Owner) ∪ super_users (Admin)   (D5)
   ===================================================================== */
INSERT INTO dbo.TenantAdmin (TenantId, TenantUserId, Role, AddedBy)
SELECT a.TenantId, tu.TenantUserId, CASE WHEN MAX(a.IsOwner) = 1 THEN 'Owner' ELSE 'Admin' END, 'migration'
FROM (SELECT user_tenant_id TenantId, user_obj_id Aad, 1 IsOwner FROM #inst WHERE ISNULL(user_obj_id,'') <> ''
      UNION ALL
      SELECT x.user_tenant_id, LTRIM(RTRIM(s.value)), 0
      FROM #inst x CROSS APPLY STRING_SPLIT(ISNULL(x.super_users,''), ',') s
      WHERE LTRIM(RTRIM(s.value)) <> '') a
JOIN dbo.TenantUser tu ON tu.TenantId = a.TenantId AND tu.AadObjectId = a.Aad
GROUP BY a.TenantId, tu.TenantUserId;

/* =====================================================================
   8. UserPreference: per-user SETTINGS rows (everything except the tenant switch)
   ===================================================================== */
;WITH s AS (
  SELECT tu.TenantUserId, LEFT(st.SETTING_NAME,100) Name, st.SETTING_VALUE Value, st.[DATETIME] AS SetOn,
         ROW_NUMBER() OVER (PARTITION BY tu.TenantUserId, st.SETTING_NAME ORDER BY st.[DATETIME] DESC, st.SETTING_ID DESC) rn
  FROM dbo.SETTINGS st
  LEFT JOIN dbo.Team tm ON tm.TeamId = st.TEAM_ID
  CROSS APPLY (SELECT TOP 1 x.TenantUserId FROM dbo.TenantUser x
               WHERE x.AadObjectId = st.USR_AAD_OBJ_ID AND (tm.TenantId IS NULL OR x.TenantId = tm.TenantId)
               ORDER BY x.TenantUserId) tu   -- team gone: fall back to the user's tenant
  WHERE st.SETTING_NAME <> 'DisableAIGenerateMessage'
)
INSERT INTO dbo.UserPreference (TenantUserId, Name, Value, UpdatedOn)
SELECT TenantUserId, Name, Value, SetOn FROM s WHERE rn = 1;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'SETTINGS', CAST(st.SETTING_ID AS nvarchar(20)), 'user not found in any tenant'
FROM dbo.SETTINGS st
WHERE st.SETTING_NAME <> 'DisableAIGenerateMessage'
  AND NOT EXISTS (SELECT 1 FROM dbo.TenantUser tu WHERE tu.AadObjectId = st.USR_AAD_OBJ_ID);

/* =====================================================================
   9. TenantAlertChannel (from MSTeamsNAResponseSelectedTeams; Q10)
   ===================================================================== */
INSERT INTO dbo.TenantAlertChannel (TenantId, Purpose, TeamId, ChannelId, ChannelName)
SELECT n.tenantId, 'NotSafeResponse', MIN(n.teamId), n.channelId, MAX(n.channelName)
FROM dbo.MSTeamsNAResponseSelectedTeams n
WHERE EXISTS (SELECT 1 FROM dbo.Tenant t WHERE t.TenantId = n.tenantId)
  AND EXISTS (SELECT 1 FROM dbo.Team tm WHERE tm.TeamId = n.teamId)
GROUP BY n.tenantId, n.channelId;

/* =====================================================================
   10. TenantSubscription (legacy IDs kept)
   ===================================================================== */
SET IDENTITY_INSERT dbo.TenantSubscription ON;
;WITH s AS (
  SELECT d.*, ROW_NUMBER() OVER (PARTITION BY d.TenantId
           ORDER BY CASE WHEN d.SubscriptionType = 3 THEN 0 ELSE 1 END, d.ID DESC) rnCurrent   -- same preference as portal licenseService
  FROM dbo.MSTeamsSubscriptionDetails d
  WHERE EXISTS (SELECT 1 FROM dbo.Tenant t WHERE t.TenantId = d.TenantId)
)
INSERT INTO dbo.TenantSubscription (TenantSubscriptionId, TenantId, MarketplaceSubscriptionId, SubscriptionType, Status,
  LastAction, UserLimit, TermUnit, SubscriptionDate, StartDate, ExpiryDate, TrialStartDate, InitDate, PurchaserEmail,
  PurchaserAadObjectId, SubJson, BillingUsageJson, IsProcessed, LicensesAssignedForExistingUsers, Notified7Day,
  Notified5Day, Notified3Day, NotifiedAfterExpiry, IsTrialExpired, PreviousSubscriptionType, IsCurrent, UpdatedOn)
SELECT s.ID, s.TenantId, mig.fnClean(s.SubscriptionId), ISNULL(s.SubscriptionType, 1),
       CASE WHEN s.Action IN ('Suspend','Suspended') THEN 'Suspended'
            WHEN s.Action IN ('Unsubscribe','Unsubscribed') THEN 'Unsubscribed'
            WHEN s.ExpiryDate IS NOT NULL AND s.ExpiryDate < CAST(SYSUTCDATETIME() AS date) THEN 'Expired'
            ELSE 'Active' END,
       s.Action, s.UserLimit, s.TermUnit, s.SubscriptionDate, s.SubcriptionStartDate, s.ExpiryDate, s.TrialStartDate, s.InitDate,
       s.UserEmailId, s.UserAadObjId, s.SubJson, s.BILLING_USAGE_DETAILS, ISNULL(s.isProcessed,0),
       ISNULL(s.isLicenseAssignedForExistingUser,0), ISNULL(s.isSevenDayBeforeMessageSent,0), ISNULL(s.isFiveDayBeforeMessageSent,0),
       ISNULL(s.isThreeDayBeforeMessageSent,0), ISNULL(s.isAfterExpiryMessageSent,0),
       ISNULL(ue.TrialExpired,0), ue.PrevType,
       CASE WHEN s.rnCurrent = 1 THEN 1 ELSE 0 END, ISNULL(s.LastUpdatedDateTime, SYSUTCDATETIME())
FROM s
OUTER APPLY (SELECT MAX(CAST(ISNULL(u.isTrialExpired,0) AS int)) TrialExpired, MAX(TRY_CONVERT(int, u.previousSubscriptionType)) PrevType
             FROM #usr u WHERE u.TenantIdR = s.TenantId) ue;
SET IDENTITY_INSERT dbo.TenantSubscription OFF;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsSubscriptionDetails', CAST(ID AS nvarchar(20)),
       CASE WHEN SubscriptionType IS NULL THEN 'SubscriptionType NULL -> migrated as 1 (Free)' ELSE 'tenant not found' END
FROM dbo.MSTeamsSubscriptionDetails d
WHERE d.SubscriptionType IS NULL OR NOT EXISTS (SELECT 1 FROM dbo.Tenant t WHERE t.TenantId = d.TenantId);

UPDATE t SET Status = 'Suspended'
FROM dbo.Tenant t JOIN dbo.TenantSubscription s ON s.TenantId = t.TenantId AND s.IsCurrent = 1
WHERE s.Status = 'Suspended' AND t.Status = 'Active';

-- D6 / Q1: cap seats at UserLimit. Keep admins first, then the earliest users. Log every revoke.
;WITH lic AS (
  SELECT tu.TenantUserId, tu.TenantId, s.UserLimit,
         ROW_NUMBER() OVER (PARTITION BY tu.TenantId
           ORDER BY CASE WHEN ta.TenantUserId IS NOT NULL THEN 0 ELSE 1 END, tu.TenantUserId) seatNo
  FROM dbo.TenantUser tu
  JOIN dbo.TenantSubscription s ON s.TenantId = tu.TenantId AND s.IsCurrent = 1
  LEFT JOIN dbo.TenantAdmin ta ON ta.TenantUserId = tu.TenantUserId
  WHERE tu.HasLicense = 1 AND ISNULL(s.UserLimit,0) > 0
)
UPDATE tu SET HasLicense = 0, LicenseAssignedOn = NULL
OUTPUT 'TenantUser', CAST(inserted.TenantUserId AS nvarchar(20)), 'licence revoked: over UserLimit after merge'
INTO mig.Orphan (SourceTable, SourceKey, Reason)
FROM dbo.TenantUser tu JOIN lic ON lic.TenantUserId = tu.TenantUserId
WHERE lic.seatNo > lic.UserLimit;

/* =====================================================================
   11. Incident (legacy ids kept)
   ===================================================================== */
IF OBJECT_ID('tempdb..#inc') IS NOT NULL DROP TABLE #inc;
SELECT i.*, COALESCE(tm.TenantId, cb.TenantId, rc.TenantId) TenantIdR, b.TenantUserId CreatedByTU
INTO #inc
FROM dbo.MSTeamsIncidents i
LEFT JOIN dbo.Team tm ON tm.TeamId = i.team_id
LEFT JOIN #bot b ON b.BotUserId = i.created_by
OUTER APPLY (SELECT TOP 1 m.TenantId FROM mig.UserMap m WHERE m.BotUserId = i.created_by) cb
OUTER APPLY (SELECT TOP 1 m.TenantId FROM dbo.MSTeamsMemberResponses mr JOIN mig.UserMap m ON m.BotUserId = mr.user_id
             WHERE mr.inc_id = i.id GROUP BY m.TenantId ORDER BY COUNT(*) DESC) rc;   -- fallback: recipients' tenant

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsIncidents', CAST(id AS nvarchar(20)), 'tenant not resolvable (team, creator and recipients unknown); NOT migrated'
FROM #inc WHERE TenantIdR IS NULL AND ISNULL(team_id,'') <> '-1';  -- team -1 = global templates, migrated with TenantId NULL

SET IDENTITY_INSERT dbo.Incident ON;
INSERT INTO dbo.Incident (IncidentId, TenantId, OriginTeamId, Name, Description, Kind, IncidentTypeId, StatusId,
  CreatedByTenantUserId, CreatedByBotUserId, CreatedByName, CreatedOn, Guidance, Situation, AdditionalInfo, TravelUpdate,
  ContactInfo, ResponseType, ResponseOptionsJson, TranslatedTextJson, RemindersEnabled, ReminderCount, ReminderIntervalMin,
  IsDrill, IsTest, IsDraft, IsTemplate, TemplateName, IsDeleted, UpdatedOn, UpdatedBy)
SELECT i.id, i.TenantIdR, i.team_id, i.inc_name, i.inc_desc, ISNULL(i.inc_type,'onetime'),
       CASE WHEN EXISTS (SELECT 1 FROM dbo.MSTeamsIncidentType t WHERE t.id = i.inc_type_id) THEN i.inc_type_id END,
       CASE WHEN EXISTS (SELECT 1 FROM dbo.GEN_LIST_ITEM g WHERE g.id = i.INC_STATUS_ID) THEN i.INC_STATUS_ID END,
       i.CreatedByTU, i.created_by, i.CREATED_BY_NAME,
       COALESCE(mig.fnDt(i.created_date), i.LastUpdatedDateTime, '19000101'),
       i.GUIDANCE, i.situation, i.additionalInfo, i.travelUpdate, i.contactInfo, i.RESPONSE_TYPE, i.RESPONSE_OPTIONS,
       i.TRANSLATED_TEXT_JSON, ISNULL(i.EnableSendReminders,0), ISNULL(i.SendRemindersCount,0), ISNULL(i.SendRemindersTime,0),
       ISNULL(i.IS_DRILL,0), ISNULL(i.isTestRecord,0), ISNULL(i.isSavedAsDraft,0), ISNULL(i.isSaveAsTemplate,0), i.template_name,
       ISNULL(i.IS_DELETED,0), COALESCE(i.LAST_UPDATED_ON, mig.fnDt(i.updatedOn), i.LastUpdatedDateTime), i.LAST_UPDATED_BY
FROM #inc i WHERE i.TenantIdR IS NOT NULL OR i.team_id = '-1';
SET IDENTITY_INSERT dbo.Incident OFF;

-- IncidentRecipient: selected_members CSV ∪ users who have a base response row
-- IncidentRecipientId keeps the legacy MSTeamsMemberResponses.id (memberResponsesId in the send/delivery pipeline)
SET IDENTITY_INSERT dbo.IncidentRecipient ON;
;WITH mr AS (
  SELECT mr.inc_id, mr.id, b.TenantUserId,
         ROW_NUMBER() OVER (PARTITION BY mr.inc_id, b.TenantUserId ORDER BY mr.LastUpdatedDateTime DESC, mr.id DESC) rn
  FROM dbo.MSTeamsMemberResponses mr JOIN #bot b ON b.BotUserId = mr.user_id
)
INSERT INTO dbo.IncidentRecipient (IncidentRecipientId, IncidentId, TenantUserId)
SELECT mr.id, mr.inc_id, mr.TenantUserId FROM mr JOIN dbo.Incident inc ON inc.IncidentId = mr.inc_id WHERE mr.rn = 1;
SET IDENTITY_INSERT dbo.IncidentRecipient OFF;
DECLARE @maxRecip int = (SELECT ISNULL(MAX(id), 0) FROM dbo.MSTeamsMemberResponses);
DBCC CHECKIDENT ('dbo.IncidentRecipient', RESEED, @maxRecip) WITH NO_INFOMSGS;
-- the selection made on the form (legacy selected_members CSV) is kept verbatim; recipients = members actually added
INSERT INTO dbo.IncidentRecipientFilter (IncidentId, FilterJson)
SELECT i.id, (SELECT i.selected_members AS selected_members FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
FROM #inc i JOIN dbo.Incident inc ON inc.IncidentId = i.id
WHERE ISNULL(i.selected_members, '') <> '';

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT DISTINCT 'MSTeamsIncidents.selected_members', CONCAT(i.id, ':', LEFT(LTRIM(RTRIM(s.value)),300)), 'recipient bot id has no user'
FROM #inc i CROSS APPLY STRING_SPLIT(ISNULL(i.selected_members,''), ',') s
WHERE i.TenantIdR IS NOT NULL AND LTRIM(RTRIM(s.value)) <> ''
  AND NOT EXISTS (SELECT 1 FROM #bot b WHERE b.BotUserId = LTRIM(RTRIM(s.value)));

-- IncidentResponseTarget: users + team channels
INSERT INTO dbo.IncidentResponseTarget (IncidentId, TargetType, TenantUserId)
SELECT DISTINCT su.inc_id, 'User', b.TenantUserId
FROM dbo.MSTeamsIncResponseSelectedUsers su
JOIN dbo.Incident inc ON inc.IncidentId = su.inc_id
JOIN #bot b ON b.BotUserId = su.user_id;

INSERT INTO dbo.IncidentResponseTarget (IncidentId, TargetType, TeamId, TeamName, ChannelId, ChannelName)
SELECT st.incId, 'TeamChannel', st.teamId, st.teamName, st.channelId, st.channelName
FROM dbo.MSTeamsIncResponseSelectedTeams st
JOIN dbo.Incident inc ON inc.IncidentId = st.incId;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsIncResponseSelectedTeams', CAST(st.id AS nvarchar(20)), 'incident not migrated / missing'
FROM dbo.MSTeamsIncResponseSelectedTeams st WHERE NOT EXISTS (SELECT 1 FROM dbo.Incident inc WHERE inc.IncidentId = st.incId)
UNION ALL
SELECT 'MSTeamsIncResponseSelectedUsers', CAST(su.id AS nvarchar(20)),
       CASE WHEN NOT EXISTS (SELECT 1 FROM dbo.Incident inc WHERE inc.IncidentId = su.inc_id) THEN 'incident not migrated / missing' ELSE 'user bot id has no user' END
FROM dbo.MSTeamsIncResponseSelectedUsers su
WHERE NOT EXISTS (SELECT 1 FROM dbo.Incident inc WHERE inc.IncidentId = su.inc_id)
   OR NOT EXISTS (SELECT 1 FROM #bot b WHERE b.BotUserId = su.user_id);

/* =====================================================================
   12. IncidentSchedule (latest sub-event per incident)
   ===================================================================== */
;WITH se AS (
  SELECT e.*, ROW_NUMBER() OVER (PARTITION BY e.INC_ID ORDER BY e.ID DESC) rn, COUNT(*) OVER (PARTITION BY e.INC_ID) n
  FROM dbo.MSTEAMS_SUB_EVENT e
)
INSERT INTO dbo.IncidentSchedule (IncidentId, ScheduleType, Cron, TimeZone, OccursEvery, StartDate, StartTime, EndDate, EndTime,
  NextRunAt, LastRunAt, IsCompleted)
SELECT se.INC_ID, se.SUB_EVENT_TYPE, se.CRON, se.TIMEZONE, i.OCCURS_EVERY, i.EVENT_START_DATE, i.EVENT_START_TIME,
       i.EVENT_END_DATE, i.EVENT_END_TIME, mig.fnDt(se.RUN_AT), mig.fnDt(se.LAST_RUN_AT), ISNULL(se.COMPLETED,0)
FROM se JOIN #inc i ON i.id = se.INC_ID
JOIN dbo.Incident inc ON inc.IncidentId = se.INC_ID
WHERE se.rn = 1;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTEAMS_SUB_EVENT', CAST(INC_ID AS nvarchar(20)), CONCAT(COUNT(*), ' sub-events; latest kept')
FROM dbo.MSTEAMS_SUB_EVENT GROUP BY INC_ID HAVING COUNT(*) > 1;

/* =====================================================================
   13. IncidentRun + IncidentResponse
       one-time  : run #1, answers from MSTeamsMemberResponses
       recurring : one run per distinct runAt, answers from ...Recurr
                   (base rows of recurring incidents are templates; Q3)
   ===================================================================== */
-- 13a one-time runs
INSERT INTO dbo.IncidentRun (IncidentId, RunNo, ScheduledFor, StartedOn, CompletedOn, Status)
SELECT inc.IncidentId, 1, inc.CreatedOn, inc.CreatedOn, inc.CreatedOn, 'Sent'
FROM dbo.Incident inc
WHERE inc.Kind <> 'recurringIncident'
  AND EXISTS (SELECT 1 FROM dbo.MSTeamsMemberResponses mr WHERE mr.inc_id = inc.IncidentId);

;WITH mr AS (
  SELECT mr.*, b.TenantUserId,
         ROW_NUMBER() OVER (PARTITION BY mr.inc_id, b.TenantUserId ORDER BY mr.LastUpdatedDateTime DESC, mr.id DESC) rn
  FROM dbo.MSTeamsMemberResponses mr JOIN #bot b ON b.BotUserId = mr.user_id
)
INSERT INTO dbo.IncidentResponse (IncidentRunId, TenantUserId, UserNameSnapshot, IsDelivered, DeliveryStatus, DeliveryError,
  HasResponded, ResponseValue, Comment, RespondedOn, ResponseVia, ReminderCount, LastReminderOn, MarkedByAdmin,
  MarkedByAadObjectId, MarkedByName, VisitorAnswer1, VisitorAnswer2, VisitorAnswer3, LegacyMemberResponseId, UpdatedOn)
SELECT run.IncidentRunId, mr.TenantUserId, mr.user_name, mr.is_message_delivered, mr.message_delivery_status, mr.message_delivery_error,
       ISNULL(mr.response,0), mr.response_value, mr.comment, mr.[timestamp], mr.response_via, ISNULL(mr.SendRemindersCounter,0),
       mr.LastReminderSentAT, ISNULL(mr.is_marked_by_admin,0), mr.admin_aadObjId, mr.admin_name,
       mr.SafetyCheckVisitorsQuestion1Response, mr.SafetyCheckVisitorsQuestion2Response, mr.SafetyCheckVisitorsQuestion3Response,
       mr.id, ISNULL(mr.LastUpdatedDateTime, SYSUTCDATETIME())
FROM mr JOIN dbo.IncidentRun run ON run.IncidentId = mr.inc_id AND run.RunNo = 1
JOIN dbo.Incident inc ON inc.IncidentId = mr.inc_id AND inc.Kind <> 'recurringIncident'
WHERE mr.rn = 1;

-- 13b recurring runs
;WITH runs AS (
  SELECT DISTINCT mr.inc_id, rr.runAt
  FROM dbo.MSTeamsMemberResponsesRecurr rr JOIN dbo.MSTeamsMemberResponses mr ON mr.id = rr.memberResponsesId
  JOIN dbo.Incident inc ON inc.IncidentId = mr.inc_id AND inc.Kind = 'recurringIncident'
  WHERE rr.runAt IS NOT NULL
)
INSERT INTO dbo.IncidentRun (IncidentId, RunNo, ScheduledFor, LegacyRunAt, StartedOn, Status)
SELECT inc_id, ROW_NUMBER() OVER (PARTITION BY inc_id ORDER BY mig.fnDt(runAt), runAt), mig.fnDt(runAt), runAt, mig.fnDt(runAt), 'Sent'
FROM runs;

;WITH rr AS (
  SELECT rr.*, mr.inc_id, b.TenantUserId, mr.user_name,
         mr.SafetyCheckVisitorsQuestion1Response q1, mr.SafetyCheckVisitorsQuestion2Response q2, mr.SafetyCheckVisitorsQuestion3Response q3,
         ROW_NUMBER() OVER (PARTITION BY mr.inc_id, rr.runAt, b.TenantUserId ORDER BY rr.LastUpdatedDateTime DESC, rr.id DESC) rn
  FROM dbo.MSTeamsMemberResponsesRecurr rr
  JOIN dbo.MSTeamsMemberResponses mr ON mr.id = rr.memberResponsesId
  JOIN #bot b ON b.BotUserId = mr.user_id
)
INSERT INTO dbo.IncidentResponse (IncidentRunId, TenantUserId, UserNameSnapshot, IsDelivered, DeliveryStatus, DeliveryError,
  ConversationId, ActivityId, HasResponded, ResponseValue, Comment, RespondedOn, ResponseVia, ReminderCount, LastReminderOn,
  MarkedByAdmin, MarkedByAadObjectId, MarkedByName, VisitorAnswer1, VisitorAnswer2, VisitorAnswer3,
  LegacyMemberResponseId, LegacyMemberResponseRecurrId, UpdatedOn)
SELECT run.IncidentRunId, rr.TenantUserId, rr.user_name, rr.is_message_delivered, rr.message_delivery_status, rr.message_delivery_error,
       rr.conversationId, rr.activityId, ISNULL(rr.response,0), rr.response_value, rr.comment, rr.[timestamp], rr.response_via,
       ISNULL(rr.SendRemindersCounter,0), rr.LastReminderSentAT, ISNULL(rr.is_marked_by_admin,0), rr.admin_aadObjId, rr.admin_name,
       rr.q1, rr.q2, rr.q3, rr.memberResponsesId, rr.id, ISNULL(rr.LastUpdatedDateTime, SYSUTCDATETIME())
FROM rr JOIN dbo.IncidentRun run ON run.IncidentId = rr.inc_id AND run.LegacyRunAt = rr.runAt
WHERE rr.rn = 1;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsMemberResponsesRecurr', CAST(rr.id AS nvarchar(20)), 'recurr row on non-recurring incident or NULL runAt; NOT migrated'
FROM dbo.MSTeamsMemberResponsesRecurr rr JOIN dbo.MSTeamsMemberResponses mr ON mr.id = rr.memberResponsesId
LEFT JOIN dbo.Incident inc ON inc.IncidentId = mr.inc_id
WHERE rr.runAt IS NULL OR ISNULL(inc.Kind,'') <> 'recurringIncident';

-- Q3 guard: recurring base rows that DO hold answers (would be lost)
INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsMemberResponses', CAST(mr.id AS nvarchar(20)), 'recurring incident base row has a response; review'
FROM dbo.MSTeamsMemberResponses mr JOIN dbo.Incident inc ON inc.IncidentId = mr.inc_id
WHERE inc.Kind = 'recurringIncident' AND ISNULL(mr.response,0) = 1;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsMemberResponses', CAST(mr.id AS nvarchar(20)), 'responder bot id has no user'
FROM dbo.MSTeamsMemberResponses mr
WHERE NOT EXISTS (SELECT 1 FROM #bot b WHERE b.BotUserId = mr.user_id);

-- 13c attachments
INSERT INTO dbo.IncidentAttachment (IncidentId, FileName, FileSize, Blob, CreatedOn)
SELECT f.inc_id, f.File_name, f.File_size, f.Blob, ISNULL(f.LastUpdatedDateTime, SYSUTCDATETIME())
FROM dbo.filesdata f JOIN dbo.Incident inc ON inc.IncidentId = f.inc_id;

/* =====================================================================
   14. SOS
   ===================================================================== */
IF OBJECT_ID('tempdb..#sos') IS NOT NULL DROP TABLE #sos;
SELECT a.*, b.TenantUserId ReqTU,
       COALESCE(tm.TenantId, rq.TenantId) TenantIdR,
       LTRIM(RTRIM(ft.value)) FirstTeam
INTO #sos
FROM dbo.MSTeamsAssistance a
OUTER APPLY (SELECT TOP 1 s.value FROM STRING_SPLIT(ISNULL(a.team_ids,''), ',', 1) s WHERE LTRIM(RTRIM(s.value)) <> '' ORDER BY s.ordinal) ft
LEFT JOIN dbo.Team tm ON tm.TeamId = LTRIM(RTRIM(ft.value))
LEFT JOIN #bot b ON b.BotUserId = a.user_id
OUTER APPLY (SELECT TOP 1 m.TenantId FROM mig.UserMap m WHERE m.BotUserId = a.user_id) rq;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsAssistance', CAST(id AS nvarchar(20)), 'tenant not resolvable; NOT migrated' FROM #sos WHERE TenantIdR IS NULL;

SET IDENTITY_INSERT dbo.SosRequest ON;
INSERT INTO dbo.SosRequest (SosRequestId, TenantId, RequestedByTenantUserId, RequestedByBotUserId, OriginTeamId, Comments,
  UserLocation, Status, ClosedByUser, ClosedOn, FirstResponder, FirstResponderRespondedOn, BeforeAckReminderCount,
  BeforeAckLastReminderOn, BeforeAckNoResponse, AfterAckReminderCount, AfterAckLastReminderOn, AfterAckResponseStatus,
  AfterAckRespondedByUserId, AfterAckRespondedOn, AfterAckNoResponseCount, TriggerSource, RequestedOn, CommentOn, UpdatedOn, SentToIds, SentToNames)
SELECT s.id, s.TenantIdR, s.ReqTU, s.user_id, s.FirstTeam, s.comments, s.UserLocation, s.status, s.closed_by_user,
       mig.fnDt(s.closed_at), s.FIRST_RESPONDER, s.FIRST_RESPONDER_RESPONDED_AT, s.BeforeAcknowledgementReminderCount,
       s.BeforeAcknowledgementLastReminderSentAt, ISNULL(s.BeforeAcknowledgementNoResponseCount,0), s.AfterAcknowledgementReminderCount,
       s.AfterAcknowledgementLastReminderSentAt, s.AfterAcknowledgementResponseStatus, s.AfterAcknowledgementRespondedByUserId,
       s.AfterAcknowledgementRespondedAt, s.AfterAcknowledgementNoResponseCount, s.trigger_source,
       mig.fnDt(s.requested_date), mig.fnDt(NULLIF(s.comment_date,'')), ISNULL(s.LastUpdatedDateTime, SYSUTCDATETIME()), s.sent_to_ids, s.sent_to_names
FROM #sos s WHERE s.TenantIdR IS NOT NULL;
SET IDENTITY_INSERT dbo.SosRequest OFF;

INSERT INTO dbo.SosRequestRecipient (SosRequestId, TenantUserId, SortOrder)
SELECT x.id, x.TenantUserId, MIN(x.ordinal)
FROM (SELECT s.id, b.TenantUserId, CAST(sp.ordinal AS int) ordinal
      FROM #sos s CROSS APPLY STRING_SPLIT(ISNULL(s.sent_to_ids,''), ',', 1) sp
      JOIN #bot b ON b.BotUserId = LTRIM(RTRIM(sp.value))
      WHERE s.TenantIdR IS NOT NULL) x
GROUP BY x.id, x.TenantUserId;

-- responder rules: merge identical (country, state, city, department) per tenant; responders unioned
IF OBJECT_ID('tempdb..#rule') IS NOT NULL DROP TABLE #rule;
SELECT r.ID, COALESCE(tm.TenantId, ru.TenantId) TenantId,
       NULLIF(LTRIM(RTRIM(r.COUNTRY)),'') Country, NULLIF(LTRIM(RTRIM(r.STATE)),'') State,
       NULLIF(LTRIM(RTRIM(r.CITY)),'') City, NULLIF(LTRIM(RTRIM(r.DEPARTMENT)),'') Department, r.RESPONDER
INTO #rule
FROM dbo.MSTeamsSOSResponder r
LEFT JOIN dbo.Team tm ON tm.TeamId = r.TEAM_ID
OUTER APPLY (SELECT MIN(tu.TenantId) TenantId FROM OPENJSON(CASE WHEN ISJSON(r.RESPONDER) = 1 THEN r.RESPONDER ELSE '[]' END) j
             JOIN dbo.TenantUser tu ON tu.AadObjectId = j.[value]
             HAVING COUNT(DISTINCT tu.TenantId) = 1) ru;   -- fallback: responders' tenant
DELETE FROM #rule WHERE TenantId IS NULL;

INSERT INTO mig.Orphan (SourceTable, SourceKey, Reason)
SELECT 'MSTeamsSOSResponder', CAST(r.ID AS nvarchar(20)), 'tenant not resolvable (team gone, responders unknown); NOT migrated'
FROM dbo.MSTeamsSOSResponder r WHERE NOT EXISTS (SELECT 1 FROM #rule x WHERE x.ID = r.ID);

INSERT INTO dbo.SosResponderRule (TenantId, Country, State, City, Department)
SELECT DISTINCT TenantId, Country, State, City, Department FROM #rule;

INSERT INTO dbo.SosResponderRuleUser (SosResponderRuleId, TenantUserId)
SELECT DISTINCT sr.SosResponderRuleId, tu.TenantUserId
FROM #rule r
JOIN dbo.SosResponderRule sr ON sr.TenantId = r.TenantId
  AND ISNULL(sr.Country,'') = ISNULL(r.Country,'') AND ISNULL(sr.State,'') = ISNULL(r.State,'')
  AND ISNULL(sr.City,'') = ISNULL(r.City,'') AND ISNULL(sr.Department,'') = ISNULL(r.Department,'')
CROSS APPLY (SELECT LTRIM(RTRIM(j.value)) Aad FROM OPENJSON(CASE WHEN ISJSON(r.RESPONDER) = 1 THEN r.RESPONDER ELSE '[]' END) j
             UNION
             SELECT LTRIM(RTRIM(s.value)) FROM STRING_SPLIT(CASE WHEN ISJSON(r.RESPONDER) = 1 THEN '' ELSE ISNULL(r.RESPONDER,'') END, ',') s) a
JOIN dbo.TenantUser tu ON tu.TenantId = r.TenantId AND tu.AadObjectId = a.Aad
WHERE a.Aad <> '';

/* =====================================================================
   15. Feedback
   ===================================================================== */
INSERT INTO dbo.Feedback (TenantId, BotUserId, OriginTeamId, Email, Content, CreatedOn)
SELECT COALESCE(tm.TenantId, (SELECT TOP 1 m.TenantId FROM mig.UserMap m WHERE m.BotUserId = f.user_id)),
       f.user_id, f.team_id, LEFT(f.email,256), f.content, ISNULL(f.LastUpdatedDateTime, SYSUTCDATETIME())
FROM dbo.MSTeamsFeedback f LEFT JOIN dbo.Team tm ON tm.TeamId = f.team_id;

COMMIT TRAN;
PRINT '02-migrate core sections done';
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRAN;
  THROW;
END CATCH
GO

/* =====================================================================
   16. Backfill new columns on big log tables, in batches (outside the
       core transaction; re-runnable, only touches rows still NULL)
   ===================================================================== */
-- 16a MessageActivityLog
DECLARE @from bigint = 0, @to bigint, @max bigint, @batch int = 50000;
SELECT @max = MAX(LogId) FROM dbo.MessageActivityLog;
WHILE @from <= ISNULL(@max, -1)
BEGIN
  SET @to = @from + @batch;

  -- incident message types
  UPDATE l SET
    IncidentRef   = inc.IncidentId,
    TenantId      = inc.TenantId,
    TenantUserId  = tu.TenantUserId,
    IncidentRunId = COALESCE(rn.IncidentRunId, r1.IncidentRunId)
  FROM dbo.MessageActivityLog l
  JOIN dbo.Incident inc ON inc.IncidentId = TRY_CONVERT(int, l.IncidentId)
  LEFT JOIN dbo.TenantUser tu ON tu.TenantId = inc.TenantId AND tu.AadObjectId = l.UserId
  OUTER APPLY (SELECT TOP 1 r.IncidentRunId FROM dbo.IncidentRun r
               WHERE r.IncidentId = inc.IncidentId AND r.ScheduledFor <= DATEADD(minute, 5, l.EventDateTime)
               ORDER BY r.ScheduledFor DESC) rn
  OUTER APPLY (SELECT TOP 1 r.IncidentRunId FROM dbo.IncidentRun r WHERE r.IncidentId = inc.IncidentId AND r.RunNo = 1) r1
  WHERE l.LogId >= @from AND l.LogId < @to AND l.TenantId IS NULL
    AND l.MessageType IN ('onetime','recurringIncident','Follow-up','Manual_Resend');

  -- SOS message types (IncidentId column holds the SOS request id)
  UPDATE l SET
    SosRequestRef = s.SosRequestId,
    TenantId      = s.TenantId,
    TenantUserId  = tu.TenantUserId
  FROM dbo.MessageActivityLog l
  JOIN dbo.SosRequest s ON s.SosRequestId = TRY_CONVERT(int, l.IncidentId)
  LEFT JOIN dbo.TenantUser tu ON tu.TenantId = s.TenantId AND tu.AadObjectId = l.UserId
  WHERE l.LogId >= @from AND l.LogId < @to AND l.TenantId IS NULL
    AND l.MessageType IN ('BeforeAcknowledgementReminder','AfterAcknowledgementReminder',
                          'AfterAcknowledgementEscalation','InitiatorNoResponseNotification');

  -- anything else: tenant from the user only when the user belongs to exactly one tenant
  UPDATE l SET TenantId = u.TenantId, TenantUserId = u.TenantUserId
  FROM dbo.MessageActivityLog l
  CROSS APPLY (SELECT MIN(t.TenantId) TenantId, MIN(t.TenantUserId) TenantUserId, COUNT(*) n
               FROM dbo.TenantUser t WHERE t.AadObjectId = l.UserId) u
  WHERE l.LogId >= @from AND l.LogId < @to AND l.TenantId IS NULL AND u.n = 1;

  SET @from = @to;
END
PRINT '16a MessageActivityLog backfill done';
GO

-- 16b AUDIT_TRAIL (team id -> tenant)
DECLARE @from bigint = 0, @to bigint, @max bigint, @batch int = 50000;
SELECT @max = MAX(AUDIT_TRAIL_ID) FROM dbo.AUDIT_TRAIL;
WHILE @from <= ISNULL(@max, -1)
BEGIN
  SET @to = @from + @batch;
  UPDATE a SET TenantId = tm.TenantId
  FROM dbo.AUDIT_TRAIL a JOIN dbo.Team tm ON tm.TeamId = a.TEAM_ID
  WHERE a.AUDIT_TRAIL_ID >= @from AND a.AUDIT_TRAIL_ID < @to AND a.TenantId IS NULL;
  SET @from = @to;
END
PRINT '16b AUDIT_TRAIL backfill done';
GO

-- 16c EMAIL_LOGS (recipient email -> tenant, only when unambiguous)
UPDATE e SET TenantId = u.TenantId
FROM dbo.EMAIL_LOGS e
CROSS APPLY (SELECT MIN(t.TenantId) TenantId, COUNT(DISTINCT t.TenantId) n
             FROM dbo.TenantUser t WHERE t.Email = e.RECIPIENT OR t.UserPrincipalName = e.RECIPIENT) u
WHERE e.TenantId IS NULL AND u.n = 1;
PRINT '16c EMAIL_LOGS backfill done';
GO
PRINT '02-migrate done: run 03-reconcile.sql next';
