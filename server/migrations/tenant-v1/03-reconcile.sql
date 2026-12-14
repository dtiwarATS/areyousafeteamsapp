/* =====================================================================
   Safety Check: tenant-v1, step 03: RECONCILE (read-only)
   Every FAIL row must be explained or fixed before 04-swap.
   WARN = review, INFO = numbers for the runbook.
   ===================================================================== */
SET NOCOUNT ON;
DECLARE @r TABLE (Seq int IDENTITY, Status varchar(4), CheckName nvarchar(200), Expected bigint NULL, Actual bigint NULL, Note nvarchar(400) NULL);

/* ---- tenants / users ---- */
INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Tenants = distinct legacy tenant ids', e, a
FROM (SELECT (SELECT COUNT(*) FROM (SELECT user_tenant_id t FROM dbo.MSTeamsInstallationDetails WHERE ISNULL(user_tenant_id,'')<>''
                                    UNION SELECT tenantid FROM dbo.MSTeamsTeamsUsers WHERE ISNULL(tenantid,'')<>''
                                    UNION SELECT TenantId FROM dbo.MSTeamsSubscriptionDetails WHERE ISNULL(TenantId,'')<>'') x) e,
             (SELECT COUNT(*) FROM dbo.Tenant) a) z;

INSERT @r (Status, CheckName, Expected, Actual, Note)
SELECT CASE WHEN a >= e THEN 'PASS' ELSE 'FAIL' END, 'TenantUser >= distinct (tenant, aad) in MSTeamsTeamsUsers', e, a,
       'extra = installers/super users without a user row'
FROM (SELECT (SELECT COUNT(*) FROM (SELECT DISTINCT tenantid, user_aadobject_id FROM dbo.MSTeamsTeamsUsers
                                    WHERE ISNULL(tenantid,'')<>'' AND ISNULL(user_aadobject_id,'')<>'') x) e,
             (SELECT COUNT(*) FROM dbo.TenantUser) a) z;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT 'INFO', 'Legacy user rows -> de-duplicated users', (SELECT COUNT(*) FROM dbo.MSTeamsTeamsUsers), (SELECT COUNT(*) FROM dbo.TenantUser);

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END, 'Duplicate (tenant, aad) in TenantUser', COUNT(*)
FROM (SELECT TenantId, AadObjectId FROM dbo.TenantUser GROUP BY TenantId, AadObjectId HAVING COUNT(*) > 1) x;

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END, 'Active users without ConversationId (cannot get Teams card until a conversation is created)', COUNT(*)
FROM dbo.TenantUser WHERE IsActive = 1 AND ConversationId IS NULL;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'TeamMember = distinct roster links (IS_TEAM_MEMBER=1)', e, a
FROM (SELECT (SELECT COUNT(*) FROM (SELECT DISTINCT team_id, user_aadobject_id FROM dbo.MSTeamsTeamsUsers WHERE IS_TEAM_MEMBER = 1) x) e,
             (SELECT COUNT(*) FROM dbo.TeamMember) a) z;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Teams = distinct legacy team ids', e, a
FROM (SELECT (SELECT COUNT(*) FROM (SELECT team_id FROM dbo.MSTeamsInstallationDetails WHERE ISNULL(team_id,'')<>''
                                    UNION SELECT team_id FROM dbo.MSTeamsTeamsUsers WHERE ISNULL(team_id,'')<>'') x) e,
             (SELECT COUNT(*) FROM dbo.Team) a) z;

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END, 'Tenants without TenantSetting / TenantUsage', COUNT(*)
FROM dbo.Tenant t WHERE NOT EXISTS (SELECT 1 FROM dbo.TenantSetting s WHERE s.TenantId = t.TenantId)
                     OR NOT EXISTS (SELECT 1 FROM dbo.TenantUsage u WHERE u.TenantId = t.TenantId);

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END, 'Installed tenants without any TenantAdmin', COUNT(*)
FROM dbo.Tenant t WHERE t.Status <> 'Uninstalled' AND NOT EXISTS (SELECT 1 FROM dbo.TenantAdmin a WHERE a.TenantId = t.TenantId);

INSERT @r (Status, CheckName, Actual, Note)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END, 'Settings that differed between teams (see mig.SettingConflict)', COUNT(*),
       'latest-updated team value was used (D3)'
FROM mig.SettingConflict;

/* ---- subscription / seats ---- */
INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Subscriptions copied', e, a
FROM (SELECT (SELECT COUNT(*) FROM dbo.MSTeamsSubscriptionDetails WHERE ISNULL(TenantId,'')<>'') e, (SELECT COUNT(*) FROM dbo.TenantSubscription) a) z;

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END, 'Tenants without a current subscription', COUNT(*)
FROM dbo.Tenant t WHERE NOT EXISTS (SELECT 1 FROM dbo.TenantSubscription s WHERE s.TenantId = t.TenantId AND s.IsCurrent = 1);

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END, 'Tenants with licensed users > UserLimit', COUNT(*)
FROM (SELECT tu.TenantId FROM dbo.TenantUser tu
      JOIN dbo.TenantSubscription s ON s.TenantId = tu.TenantId AND s.IsCurrent = 1 AND ISNULL(s.UserLimit,0) > 0
      WHERE tu.HasLicense = 1 GROUP BY tu.TenantId, s.UserLimit HAVING COUNT(*) > s.UserLimit) x;

INSERT @r (Status, CheckName, Actual)
SELECT 'INFO', 'Licences revoked by the seat cap', COUNT(*) FROM mig.Orphan WHERE Reason LIKE 'licence revoked%';

/* ---- incidents ---- */
INSERT @r (Status, CheckName, Expected, Actual, Note)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Incidents copied + logged orphans = legacy', e, a, 'orphans = no tenant resolvable'
FROM (SELECT (SELECT COUNT(*) FROM dbo.MSTeamsIncidents) e,
             (SELECT COUNT(*) FROM dbo.Incident) + (SELECT COUNT(*) FROM mig.Orphan WHERE SourceTable = 'MSTeamsIncidents') a) z;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'One-time responses copied (distinct inc,user)', e, a
FROM (SELECT (SELECT COUNT(*) FROM (SELECT DISTINCT mr.inc_id, mr.user_id FROM dbo.MSTeamsMemberResponses mr
                                    JOIN dbo.MSTeamsIncidents i ON i.id = mr.inc_id WHERE ISNULL(i.inc_type,'onetime') <> 'recurringIncident'
                                    AND EXISTS (SELECT 1 FROM dbo.Incident n WHERE n.IncidentId = mr.inc_id)
                                    AND EXISTS (SELECT 1 FROM mig.UserMap m WHERE m.BotUserId = mr.user_id)) x) e,
             (SELECT COUNT(*) FROM dbo.IncidentResponse WHERE LegacyMemberResponseRecurrId IS NULL) a) z;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Recurring responses copied (distinct base row, runAt)', e, a
FROM (SELECT (SELECT COUNT(*) FROM (SELECT DISTINCT rr.memberResponsesId, rr.runAt FROM dbo.MSTeamsMemberResponsesRecurr rr
                                    JOIN dbo.MSTeamsMemberResponses mr ON mr.id = rr.memberResponsesId
                                    JOIN dbo.MSTeamsIncidents i ON i.id = mr.inc_id
                                    WHERE i.inc_type = 'recurringIncident' AND rr.runAt IS NOT NULL) x) e,
             (SELECT COUNT(*) FROM dbo.IncidentResponse WHERE LegacyMemberResponseRecurrId IS NOT NULL) a) z;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Responded (response=1) one-time + recurring', e, a
FROM (SELECT (SELECT COUNT(*) FROM dbo.MSTeamsMemberResponses mr JOIN dbo.MSTeamsIncidents i ON i.id = mr.inc_id
              WHERE mr.response = 1 AND ISNULL(i.inc_type,'onetime') <> 'recurringIncident'
                AND EXISTS (SELECT 1 FROM dbo.Incident n WHERE n.IncidentId = mr.inc_id)
                AND EXISTS (SELECT 1 FROM mig.UserMap m WHERE m.BotUserId = mr.user_id))
           + (SELECT COUNT(*) FROM dbo.MSTeamsMemberResponsesRecurr rr JOIN dbo.MSTeamsMemberResponses mr ON mr.id = rr.memberResponsesId
              JOIN dbo.MSTeamsIncidents i ON i.id = mr.inc_id WHERE rr.response = 1 AND i.inc_type = 'recurringIncident'
              AND EXISTS (SELECT 1 FROM mig.UserMap m WHERE m.BotUserId = mr.user_id)) e,
             (SELECT COUNT(*) FROM dbo.IncidentResponse WHERE HasResponded = 1) a) z;

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END, 'Q3: recurring base rows holding a response', COUNT(*)
FROM mig.Orphan WHERE Reason LIKE 'recurring incident base row has a response%';

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Response targets (users + team channels)', e, a
FROM (SELECT (SELECT COUNT(*) FROM (SELECT DISTINCT su.inc_id, su.user_id FROM dbo.MSTeamsIncResponseSelectedUsers su
                                    WHERE EXISTS (SELECT 1 FROM dbo.Incident n WHERE n.IncidentId = su.inc_id)
                                      AND EXISTS (SELECT 1 FROM mig.UserMap m WHERE m.BotUserId = su.user_id)) x)
           + (SELECT COUNT(*) FROM dbo.MSTeamsIncResponseSelectedTeams st WHERE EXISTS (SELECT 1 FROM dbo.Incident n WHERE n.IncidentId = st.incId)) e,
             (SELECT COUNT(*) FROM dbo.IncidentResponseTarget) a) z;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Schedules (incidents with a sub-event)', e, a
FROM (SELECT (SELECT COUNT(DISTINCT INC_ID) FROM dbo.MSTEAMS_SUB_EVENT) e, (SELECT COUNT(*) FROM dbo.IncidentSchedule) a) z;

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Attachments', e, a
FROM (SELECT (SELECT COUNT(*) FROM dbo.filesdata f WHERE EXISTS (SELECT 1 FROM dbo.MSTeamsIncidents i WHERE i.id = f.inc_id)) e,
             (SELECT COUNT(*) FROM dbo.IncidentAttachment) a) z;

/* ---- SOS ---- */
INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'SOS requests', e, a
FROM (SELECT (SELECT COUNT(*) FROM dbo.MSTeamsAssistance) e, (SELECT COUNT(*) FROM dbo.SosRequest) a) z;

INSERT @r (Status, CheckName, Actual)
SELECT 'INFO', 'SOS responder rules: legacy rows -> merged rules', (SELECT COUNT(*) FROM dbo.SosResponderRule)
UNION ALL SELECT 'INFO', 'SOS responder legacy rows', (SELECT COUNT(*) FROM dbo.MSTeamsSOSResponder);

INSERT @r (Status, CheckName, Expected, Actual)
SELECT CASE WHEN e = a THEN 'PASS' ELSE 'FAIL' END, 'Not-safe alert channels', e, a
FROM (SELECT (SELECT COUNT(*) FROM (SELECT DISTINCT tenantId, channelId FROM dbo.MSTeamsNAResponseSelectedTeams) x) e,
             (SELECT COUNT(*) FROM dbo.TenantAlertChannel) a) z;

/* ---- logs ---- */
INSERT @r (Status, CheckName, Actual, Note)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END, 'MessageActivityLog rows still without TenantId', COUNT(*),
       'ambiguous types ("", undefined, VOICE_CALL, TRIAL_SUBSCRIPTION) keep raw IncidentId only'
FROM dbo.MessageActivityLog WHERE TenantId IS NULL;

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END, 'Incident-type log rows of a migrated incident without IncidentRef', COUNT(*)
FROM dbo.MessageActivityLog l
WHERE l.MessageType IN ('onetime','recurringIncident','Follow-up','Manual_Resend') AND l.IncidentRef IS NULL
  AND EXISTS (SELECT 1 FROM dbo.Incident n WHERE n.IncidentId = TRY_CONVERT(int, l.IncidentId));

INSERT @r (Status, CheckName, Actual, Note)
SELECT 'INFO', 'Incident-type log rows whose incident no longer exists', COUNT(*), 'kept with raw IncidentId'
FROM dbo.MessageActivityLog l
WHERE l.MessageType IN ('onetime','recurringIncident','Follow-up','Manual_Resend')
  AND NOT EXISTS (SELECT 1 FROM dbo.Incident n WHERE n.IncidentId = TRY_CONVERT(int, l.IncidentId));

INSERT @r (Status, CheckName, Actual)
SELECT CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'WARN' END, 'AUDIT_TRAIL rows without TenantId', COUNT(*)
FROM dbo.AUDIT_TRAIL WHERE TenantId IS NULL;

/* ---- orphans summary ---- */
INSERT @r (Status, CheckName, Actual, Note)
SELECT 'WARN', CONCAT('Orphans: ', SourceTable), COUNT(*), MIN(Reason)
FROM mig.Orphan WHERE Reason NOT LIKE 'licence revoked%' GROUP BY SourceTable;

SELECT Status, CheckName, Expected, Actual, Note FROM @r ORDER BY CASE Status WHEN 'FAIL' THEN 0 WHEN 'WARN' THEN 1 WHEN 'PASS' THEN 2 ELSE 3 END, Seq;

-- detail sets for review
SELECT TOP 200 * FROM mig.SettingConflict ORDER BY TenantId, SettingName;
SELECT TOP 500 * FROM mig.Orphan ORDER BY SourceTable, LoggedOn;
