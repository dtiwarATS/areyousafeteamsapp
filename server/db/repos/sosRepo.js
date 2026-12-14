// SOS requests (TENANT_DB_REDESIGN.md). Updates and deletes still use the legacy-shaped
// dbo.vw_LegacyAssistance view (07-compat-writes.sql triggers); creation needs the new id, so it lives here.
const { sql, one } = require("./sql");

const csv = (v) => (Array.isArray(v) ? v.join(",") : v == null ? "" : String(v));

/**
 * Create an SOS request. Tenant: the first of teamIds that is a known team, else the requester's tenant.
 * Returns the new row in the legacy MSTeamsAssistance shape (vw_LegacyAssistance).
 */
const createRequest = async ({ userId, sentToIds, sentToNames, comments = "", teamIds, userLocation = null,
  triggerSource = null, tenantId = null }) =>
  one(
    `DECLARE @tenant nvarchar(64) = @tenantIdIn, @origin nvarchar(256);
     SELECT TOP 1 @origin = t.TeamId, @tenant = COALESCE(@tenant, t.TenantId)
       FROM STRING_SPLIT(@teamIds, ',', 1) s JOIN dbo.Team t ON t.TeamId = LTRIM(RTRIM(s.value)) ORDER BY s.ordinal;
     IF @tenant IS NULL SELECT TOP 1 @tenant = TenantId FROM dbo.TenantUser WHERE BotUserId = @userId ORDER BY IsActive DESC;
     IF @tenant IS NULL THROW 50001, 'createSosRequest: tenant not resolvable', 1;
     DECLARE @id TABLE (id int);
     INSERT dbo.SosRequest (TenantId, RequestedByTenantUserId, RequestedByBotUserId, OriginTeamId, Comments, UserLocation,
                            Status, TriggerSource, RequestedOn, SentToIds, SentToNames)
     OUTPUT inserted.SosRequestId INTO @id
     SELECT @tenant, (SELECT TOP 1 TenantUserId FROM dbo.TenantUser WHERE TenantId = @tenant AND BotUserId = @userId),
            @userId, @origin, @comments, @userLocation, 'Open', @triggerSource, GETDATE(), @sentToIds, @sentToNames;
     INSERT dbo.SosRequestRecipient (SosRequestId, TenantUserId, SortOrder)
     SELECT (SELECT id FROM @id), u.TenantUserId, MIN(CAST(s.ordinal AS int))
       FROM STRING_SPLIT(@sentToIds, ',', 1) s JOIN dbo.TenantUser u ON u.TenantId = @tenant AND u.BotUserId = LTRIM(RTRIM(s.value))
      GROUP BY u.TenantUserId;
     SELECT * FROM dbo.vw_LegacyAssistance WHERE id = (SELECT id FROM @id);`,
    {
      tenantIdIn: { type: sql.NVarChar(64), value: tenantId },
      userId: { type: sql.NVarChar(256), value: userId },
      teamIds: { type: sql.NVarChar(sql.MAX), value: csv(teamIds) },
      sentToIds: { type: sql.NVarChar(sql.MAX), value: csv(sentToIds) },
      sentToNames: { type: sql.NVarChar(sql.MAX), value: sentToNames ?? null },
      comments: { type: sql.NVarChar(sql.MAX), value: comments ?? "" },
      userLocation: { type: sql.NVarChar(200), value: userLocation },
      triggerSource: { type: sql.NVarChar(32), value: triggerSource },
    },
    "sosRepo.createRequest",
  );

module.exports = { createRequest };
