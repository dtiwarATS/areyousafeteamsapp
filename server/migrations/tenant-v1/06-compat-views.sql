/* =====================================================================
   Safety Check: tenant-v1: 06 TRANSITIONAL READ VIEWS (run after 04-swap)
   Legacy-shaped, READ-ONLY views over the new incident tables so the existing
   (complex) read queries keep their column names while the code is converted.
   All WRITES go to the new tables directly. These views are removed in the
   performance phase, when the reads move to repository queries.
   Idempotent (CREATE OR ALTER). 04-rollback drops them.
   ===================================================================== */
SET NOCOUNT ON;
GO
-- legacy ISO string format: 2026-12-08T10:30:00.000Z
CREATE OR ALTER FUNCTION dbo.fnIsoZ (@d datetime2)
RETURNS varchar(24) WITH SCHEMABINDING
AS BEGIN
  RETURN CASE WHEN @d IS NULL THEN NULL
    ELSE CONVERT(varchar(19), @d, 126) + '.' + RIGHT('00' + CAST(DATEPART(millisecond, @d) AS varchar(3)), 3) + 'Z' END;
END;
GO
/* MSTeamsIncidents shape (+ TenantId, CreatedByTenantUserId) */
CREATE OR ALTER VIEW dbo.vw_LegacyIncident AS
SELECT i.IncidentId AS id, i.Name AS inc_name, i.Description AS inc_desc, i.Kind AS inc_type,
       tm.GeneralChannelId AS channel_id, i.OriginTeamId AS team_id,
       ISNULL(fj.selected_members, '') AS selected_members,
       i.CreatedByBotUserId AS created_by, dbo.fnIsoZ(i.CreatedOn) AS created_date, CAST(NULL AS nvarchar(max)) AS selected_Channels,
       sc.OccursEvery AS OCCURS_EVERY, sc.StartDate AS EVENT_START_DATE, sc.StartTime AS EVENT_START_TIME,
       sc.EndDate AS EVENT_END_DATE, sc.EndTime AS EVENT_END_TIME,
       i.CreatedByName AS CREATED_BY_NAME, i.IsDeleted AS IS_DELETED, i.Guidance AS GUIDANCE,
       CAST(NULL AS nvarchar(max)) AS response_selected_users, i.StatusId AS INC_STATUS_ID, i.Situation AS situation,
       i.IncidentTypeId AS inc_type_id, i.AdditionalInfo AS additionalInfo, i.TravelUpdate AS travelUpdate,
       i.ContactInfo AS contactInfo, i.IsTest AS isTestRecord, i.IsDraft AS isSavedAsDraft,
       CONVERT(varchar(23), i.UpdatedOn, 121) AS updatedOn, i.IsTemplate AS isSaveAsTemplate, i.TemplateName AS template_name,
       i.RemindersEnabled AS EnableSendReminders, i.ReminderCount AS SendRemindersCount, i.ReminderIntervalMin AS SendRemindersTime,
       i.ResponseType AS RESPONSE_TYPE, i.ResponseOptionsJson AS RESPONSE_OPTIONS,
       CAST(COALESCE(i.UpdatedOn, i.CreatedOn) AS datetime) AS LastUpdatedDateTime, i.UpdatedBy AS LAST_UPDATED_BY,
       CAST(i.UpdatedOn AS datetime) AS LAST_UPDATED_ON, i.IsDrill AS IS_DRILL, i.TranslatedTextJson AS TRANSLATED_TEXT_JSON,
       i.TenantId, i.CreatedByTenantUserId
FROM dbo.Incident i
LEFT JOIN dbo.IncidentSchedule sc ON sc.IncidentId = i.IncidentId
LEFT JOIN dbo.Team tm ON tm.TeamId = i.OriginTeamId
LEFT JOIN dbo.IncidentRecipientFilter f ON f.IncidentId = i.IncidentId
OUTER APPLY OPENJSON(f.FilterJson) WITH (selected_members nvarchar(max) '$.selected_members') fj;
GO
/* MSTeamsMemberResponses shape: one row per incident recipient.
   id = IncidentRecipientId (= legacy id). One-time incidents carry run #1 answers;
   recurring base rows carry no answers (answers live in the recurr view). */
CREATE OR ALTER VIEW dbo.vw_LegacyMemberResponse AS
SELECT r.IncidentRecipientId AS id, r.IncidentId AS inc_id, u.BotUserId AS user_id,
       COALESCE(x.UserNameSnapshot, u.DisplayName) AS user_name,
       x.IsDelivered AS is_message_delivered, ISNULL(x.HasResponded, 0) AS response, x.ResponseValue AS response_value,
       x.Comment AS comment, CAST(x.RespondedOn AS datetime) AS [timestamp], x.DeliveryStatus AS message_delivery_status,
       x.DeliveryError AS message_delivery_error, ISNULL(x.MarkedByAdmin, 0) AS is_marked_by_admin, x.MarkedByName AS admin_name,
       x.MarkedByAadObjectId AS admin_aadObjId, x.VisitorAnswer1 AS SafetyCheckVisitorsQuestion1Response,
       x.VisitorAnswer2 AS SafetyCheckVisitorsQuestion2Response, x.VisitorAnswer3 AS SafetyCheckVisitorsQuestion3Response,
       ISNULL(x.ReminderCount, 0) AS SendRemindersCounter, CAST(x.LastReminderOn AS datetime) AS LastReminderSentAT,
       x.ResponseVia AS response_via, CAST(x.UpdatedOn AS datetime) AS LastUpdatedDateTime,
       r.TenantUserId, u.AadObjectId AS user_aadobject_id, inc.TenantId, x.IncidentResponseId, x.IncidentRunId
FROM dbo.IncidentRecipient r
JOIN dbo.Incident inc ON inc.IncidentId = r.IncidentId
JOIN dbo.TenantUser u ON u.TenantUserId = r.TenantUserId
OUTER APPLY (SELECT TOP 1 resp.* FROM dbo.IncidentRun run
             JOIN dbo.IncidentResponse resp ON resp.IncidentRunId = run.IncidentRunId AND resp.TenantUserId = r.TenantUserId
             WHERE run.IncidentId = r.IncidentId AND run.RunNo = 1 AND inc.Kind <> 'recurringIncident') x;
GO
/* MSTeamsMemberResponsesRecurr shape: one row per run per user of a recurring incident.
   IsLastRun = 1 on the latest run (replaces "runAt = SUB_EVENT.LAST_RUN_AT"). */
CREATE OR ALTER VIEW dbo.vw_LegacyMemberResponseRecurr AS
SELECT x.IncidentResponseId AS id, r.IncidentRecipientId AS memberResponsesId,
       COALESCE(run.LegacyRunAt, dbo.fnIsoZ(run.ScheduledFor)) AS runAt,
       x.IsDelivered AS is_message_delivered, x.HasResponded AS response, x.ResponseValue AS response_value, x.Comment AS comment,
       x.ConversationId AS conversationId, x.ActivityId AS activityId, x.DeliveryStatus AS message_delivery_status,
       x.DeliveryError AS message_delivery_error, CAST(x.RespondedOn AS datetime) AS [timestamp], x.MarkedByAdmin AS is_marked_by_admin,
       x.MarkedByName AS admin_name, x.MarkedByAadObjectId AS admin_aadObjId, x.ReminderCount AS SendRemindersCounter,
       CAST(x.LastReminderOn AS datetime) AS LastReminderSentAT, x.ResponseVia AS response_via,
       CAST(x.UpdatedOn AS datetime) AS LastUpdatedDateTime,
       run.IncidentId AS inc_id, run.IncidentRunId, run.RunNo, x.TenantUserId,
       CASE WHEN run.RunNo = (SELECT MAX(r2.RunNo) FROM dbo.IncidentRun r2 WHERE r2.IncidentId = run.IncidentId) THEN 1 ELSE 0 END AS IsLastRun
FROM dbo.IncidentResponse x
JOIN dbo.IncidentRun run ON run.IncidentRunId = x.IncidentRunId
JOIN dbo.Incident inc ON inc.IncidentId = run.IncidentId AND inc.Kind = 'recurringIncident'
JOIN dbo.IncidentRecipient r ON r.IncidentId = run.IncidentId AND r.TenantUserId = x.TenantUserId;
GO
/* MSTEAMS_SUB_EVENT shape (one schedule per incident; ID = incident id) */
CREATE OR ALTER VIEW dbo.vw_LegacySubEvent AS
SELECT s.IncidentId AS ID, s.IncidentId AS INC_ID, s.ScheduleType AS SUB_EVENT_TYPE, s.Cron AS CRON,
       dbo.fnIsoZ(s.NextRunAt) AS RUN_AT, s.TimeZone AS TIMEZONE, s.IsCompleted AS COMPLETED, dbo.fnIsoZ(s.LastRunAt) AS LAST_RUN_AT
FROM dbo.IncidentSchedule s
WHERE s.Cron <> '';   -- schedule saved with the incident; becomes a sub-event once the cron is set
GO
CREATE OR ALTER VIEW dbo.vw_LegacyIncResponseSelectedUsers AS
SELECT t.Id AS id, t.IncidentId AS inc_id, u.BotUserId AS user_id, u.DisplayName AS user_name, u.AadObjectId AS user_aadobject_id
FROM dbo.IncidentResponseTarget t JOIN dbo.TenantUser u ON u.TenantUserId = t.TenantUserId
WHERE t.TargetType = 'User';
GO
CREATE OR ALTER VIEW dbo.vw_LegacyIncResponseSelectedTeams AS
SELECT t.Id AS id, t.IncidentId AS incId, t.TeamId AS teamId, t.TeamName AS teamName, t.ChannelId AS channelId, t.ChannelName AS channelName
FROM dbo.IncidentResponseTarget t WHERE t.TargetType = 'TeamChannel';
GO
CREATE OR ALTER VIEW dbo.vw_LegacyFiles AS
SELECT a.IncidentAttachmentId AS id, COALESCE(a.IncidentId, a.TempIncidentKey) AS inc_id, a.FileName AS File_name, a.FileSize AS File_size, a.Blob,
       CAST(a.CreatedOn AS datetime) AS LastUpdatedDateTime
FROM dbo.IncidentAttachment a;
GO
/* MSTeamsTeamsUsers shape: one row per (active user, installed team); users without a team get one row
   with team_id NULL and IS_TEAM_MEMBER 0. id = TenantUserId (NOT unique per row, as legacy ids were per team). */
CREATE OR ALTER VIEW dbo.vw_LegacyTeamsUser AS
SELECT u.TenantUserId AS id, tm.TeamId AS team_id, u.AadObjectId AS user_aadobject_id, u.BotUserId AS user_id,
       u.DisplayName AS user_name, u.UserPrincipalName AS userPrincipalName, u.Email AS email, u.TenantId AS tenantid,
       u.TeamsRole AS userRole, u.HasLicense AS hasLicense, u.ConversationId AS conversationId,
       sub.IsTrialExpired AS isTrialExpired, sub.PreviousSubscriptionType AS previousSubscriptionType, u.BotBlockedByUser,
       u.Country AS COUNTRY, u.City AS CITY, u.State AS STATE, u.Department AS DEPARTMENT, u.SetupCompleted AS SETUPCOMPLETED,
       CAST(CASE WHEN tm.TeamId IS NULL THEN 0 ELSE 1 END AS bit) AS IS_TEAM_MEMBER, CAST(u.UpdatedOn AS datetime) AS LastUpdatedDateTime,
       u.DynamicLocation AS DYNAMIC_LOCATION, u.LinkCode AS Generated_code, u.LinkCodeExpiresOn AS Generated_code_expires_at,
       u.UpdatedBy AS LAST_UPDATED_BY, u.LanguageId AS LANGUAGE_ID, u.Phone AS PHONE_NUMBER, u.LastAccessOn AS LAST_ACCESS_DATE_TIME,
       u.TenantUserId, u.HasPersonalInstall
FROM dbo.TenantUser u
OUTER APPLY (SELECT m.TeamId FROM dbo.TeamMember m JOIN dbo.Team t ON t.TeamId = m.TeamId AND t.IsBotInstalled = 1
             WHERE m.TenantUserId = u.TenantUserId) tm
LEFT JOIN dbo.TenantSubscription sub ON sub.TenantId = u.TenantId AND sub.IsCurrent = 1
WHERE u.IsActive = 1;
GO
/* MSTeamsInstallationDetails shape: one row per team of the tenant (installed or not; uninstallation_date
   set when the team or the tenant is uninstalled); a tenant without teams gets one row with team_id NULL.
   All settings are the tenant settings (identical on every row). id is NULL (no per-install id any more). */
CREATE OR ALTER VIEW dbo.vw_LegacyInstallation AS
SELECT CAST(NULL AS int) AS id, inst.BotUserId AS user_id, t.TenantId AS user_tenant_id,
       COALESCE(tm.InstalledByAadObjectId, t.InstalledByAadObjectId) AS user_obj_id, inst.DisplayName AS user_name, inst.Email AS email,
       tm.TeamId AS team_id, COALESCE(tm.Name, t.DisplayName) AS team_name,
       (SELECT STRING_AGG(CAST(au.AadObjectId AS nvarchar(max)), ',') FROM dbo.TenantAdmin a
          JOIN dbo.TenantUser au ON au.TenantUserId = a.TenantUserId WHERE a.TenantId = t.TenantId) AS super_users,
       dbo.fnIsoZ(COALESCE(tm.InstalledOn, t.InstalledOn)) AS created_date, CAST(NULL AS nvarchar(max)) AS token,
       CAST(0 AS bit) AS isDeleted, t.WelcomeMessageSent AS welcomeMessageSent, COALESCE(tm.ServiceUrl, t.ServiceUrl) AS serviceUrl,
       CAST(1 AS bit) AS isUserInfoSaved,
       CASE WHEN t.Status = 'Uninstalled' THEN ISNULL(dbo.fnIsoZ(t.UninstalledOn), '1900-01-01T00:00:00.000Z')
            WHEN tm.TeamId IS NOT NULL AND tm.IsBotInstalled = 0 THEN ISNULL(dbo.fnIsoZ(tm.UninstalledOn), '1900-01-01T00:00:00.000Z')
       END AS uninstallation_date,
       COALESCE(tm.UninstalledByAadObjectId, t.UninstalledByAadObjectId) AS uninstallation_user_aadObjid,
       sub.TenantSubscriptionId AS SubscriptionDetailsId, tm.GeneralChannelId AS channelId, tm.GeneralChannelName AS channelName,
       s.VisitorCheckEnabled AS EnableSafetycheckForVisitors, s.VisitorQuestion1 AS SafetycheckForVisitorsQuestion1,
       s.VisitorQuestion2 AS SafetycheckForVisitorsQuestion2, s.VisitorQuestion3 AS SafetycheckForVisitorsQuestion3,
       t.PostInstall2DaySent AS twoDaysPostInstallation, t.PostInstall7DaySent AS sevenDaysPostInstallation,
       t.PostInstall15DaySent AS fifteenDaysPostInstallation,
       CAST(CASE WHEN t.BotBlockedByTenant = 1 OR tm.BotBlocked = 1 THEN 1 ELSE 0 END AS bit) AS BotBlockedByTenant,
       t.RefreshTokenEnc AS refresh_token, s.SendSms AS send_sms, us.SmsSentCount AS sent_sms_count,
       s.EmergencyContactsJson AS EMERGENCY_CONTACTS, s.PhoneField AS PHONE_FIELD, s.SendWhatsapp AS SEND_WHATSAPP,
       s.LocationFilterEnabled AS FILTER_ENABLED, s.WhatsappTokenEnc AS WHATSAPP_TOKEN, s.WhatsappPhoneNumberId AS WHATSAPP_PHONE_NUMBER_ID,
       'Tenant' AS AVAILABLE_FOR, s.SosChannels AS SOS_NOTIFICATION, t.IsAppPermissionGranted AS IS_APP_PERMISSION_GRANTED,
       s.SmsInfoDisplay AS SMS_INFO_DISPLAY, s.SendEmail AS SEND_EMAIL, CAST(COALESCE(s.UpdatedOn, t.UpdatedOn) AS datetime) AS LastUpdatedDateTime,
       s.DefaultLanguage AS LANGUAGE, s.WhoCanCreateIncident AS WHO_CAN_CREATE_INCIDENT,
       s.SosRemindBeforeAckEnabled AS IsReminderEnabledBeforeAcknowledgement, s.SosRemindBeforeAckMaxCount AS MaxReminderCountBeforeAcknowledgement,
       s.SosRemindBeforeAckIntervalMin AS ReminderIntervalMinutesBeforeAcknowledgement,
       s.SosRemindBeforeAckNotifyInitiator AS NotifyInitiatorIfNoResponseBeforeAcknowledgement,
       s.SosRemindAfterAckMaxCount AS MaxReminderCountAfterAcknowledgement, s.SosRemindAfterAckIntervalMin AS ReminderIntervalMinutesAfterAcknowledgement,
       s.SosRemindAfterAckNotifyBoth AS NotifyInitiatorAndResponderIfNoResponseAfterAcknowledgement,
       s.SosRemindBeforeAckMessage AS NotifyNoResponseBeforeAcknowledgementMessage, s.SosRemindAfterAckMessage AS NotifyNoResponseAfterAcknowledgementMessage,
       s.FollowUpChannels AS FOLLOW_UP_INCIDENT_NOTIFICATION, s.IncidentChannels AS SEND_INCIDENT_MESSAGES_VIA,
       s.SosRemindAfterAckEnabled AS IsReminderEnabledAfterAcknowledgement, s.IntegrationConfigJson AS INTEGRATION_CONFIGURE,
       s.SosReminderBeforeUpdatedOn AS SOS_REMINDER_BEFORE_ACKNOWLEDGEMENT_UPDATED_AT, s.SosReminderAfterUpdatedOn AS SOS_REMINDER_AFTER_ACKNOWLEDGEMENT_UPDATED_AT,
       s.UpdatedBy AS LAST_UPDATED_BY, s.ShowSosButton AS SHOW_SOS_BUTTON, CAST(us.AiTokensUsed AS nvarchar(40)) AS AI_TOKENS_USED,
       us.WhatsappSentCount AS SENT_WHATSAPP_COUNT, us.VoiceCallCount AS SENT_VOICE_CALL_COUNT, t.LastAccessOn AS LAST_ACCESS_DATE_TIME,
       t.FreeAccessConfirmSent AS freeAccessConfirmMessageSent,
       sub.SubscriptionType, t.Status AS TenantStatus, s.DisableAiGenerateMessage, tm.IsBotInstalled
FROM dbo.Tenant t
JOIN dbo.TenantSetting s ON s.TenantId = t.TenantId
JOIN dbo.TenantUsage us ON us.TenantId = t.TenantId
LEFT JOIN dbo.TenantSubscription sub ON sub.TenantId = t.TenantId AND sub.IsCurrent = 1
OUTER APPLY (SELECT x.* FROM dbo.Team x WHERE x.TenantId = t.TenantId) tm
LEFT JOIN dbo.TenantUser inst ON inst.TenantId = t.TenantId AND inst.AadObjectId = COALESCE(tm.InstalledByAadObjectId, t.InstalledByAadObjectId);
GO
/* MSTeamsSubscriptionDetails shape (current subscription per tenant) */
CREATE OR ALTER VIEW dbo.vw_LegacySubscription AS
SELECT sub.TenantSubscriptionId AS ID, CAST(sub.CreatedOn AS datetime) AS [Timestamp], sub.LastAction AS [Action],
       sub.SubscriptionDate, sub.ExpiryDate, sub.IsProcessed AS isProcessed, sub.SubJson, sub.MarketplaceSubscriptionId AS SubscriptionId,
       sub.SubscriptionType, sub.TenantId, sub.PurchaserEmail AS UserEmailId, sub.UserLimit, sub.PurchaserAadObjectId AS UserAadObjId,
       sub.TermUnit, sub.Notified5Day AS isFiveDayBeforeMessageSent, sub.NotifiedAfterExpiry AS isAfterExpiryMessageSent,
       sub.LicensesAssignedForExistingUsers AS isLicenseAssignedForExistingUser, sub.Notified3Day AS isThreeDayBeforeMessageSent,
       sub.Notified7Day AS isSevenDayBeforeMessageSent, sub.TrialStartDate, sub.StartDate AS SubcriptionStartDate, sub.InitDate,
       CAST(sub.UpdatedOn AS datetime) AS LastUpdatedDateTime, sub.BillingUsageJson AS BILLING_USAGE_DETAILS,
       sub.Status, sub.IsTrialExpired, sub.PreviousSubscriptionType
FROM dbo.TenantSubscription sub WHERE sub.IsCurrent = 1;
GO
PRINT '06-compat-views done';
