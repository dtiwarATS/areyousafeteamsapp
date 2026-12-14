// Tenant admins (D5) and seat rebalancing (D6 / Q1).
const { sql, q, one, json } = require("./sql");

const T = (tenantId) => ({ tenantId: { type: sql.NVarChar(64), value: tenantId } });

const isAdmin = async (tenantId, aad) =>
  !!(await one(
    `SELECT 1 AS ok FROM dbo.TenantAdmin a JOIN dbo.TenantUser u ON u.TenantUserId = a.TenantUserId
     WHERE a.TenantId = @tenantId AND u.AadObjectId = @aad`,
    { ...T(tenantId), aad: { type: sql.NVarChar(64), value: aad } },
  ));

/** Admin aad ids (legacy super_users list). */
const listAdminAads = async (tenantId) =>
  (await q(
    `SELECT u.AadObjectId, a.Role FROM dbo.TenantAdmin a JOIN dbo.TenantUser u ON u.TenantUserId = a.TenantUserId
     WHERE a.TenantId = @tenantId`, T(tenantId))).map((r) => r.AadObjectId);

/** Adds the installer as Owner (no-op if already admin). */
const addOwner = (tenantId, tenantUserId, by = null) =>
  q(
    `IF NOT EXISTS (SELECT 1 FROM dbo.TenantAdmin WHERE TenantId = @tenantId AND TenantUserId = @uid)
       INSERT dbo.TenantAdmin (TenantId, TenantUserId, Role, AddedBy) VALUES (@tenantId, @uid, 'Owner', @by);`,
    { ...T(tenantId), uid: { type: sql.Int, value: tenantUserId }, by: { type: sql.NVarChar(64), value: by } },
    "accessRepo.addOwner",
  );

/**
 * Replace the Admin list from a legacy super_users CSV/array of aad ids.
 * Owners are kept. Unknown aad ids are ignored.
 */
const setAdmins = (tenantId, aadIds, by = null) => {
  const ids = (Array.isArray(aadIds) ? aadIds : String(aadIds || "").split(","))
    .map((s) => String(s).trim()).filter(Boolean);
  return q(
    `DELETE a FROM dbo.TenantAdmin a WHERE a.TenantId = @tenantId AND a.Role = 'Admin'
       AND a.TenantUserId NOT IN (SELECT u.TenantUserId FROM dbo.TenantUser u
                                  WHERE u.TenantId = @tenantId AND u.AadObjectId IN (SELECT value FROM OPENJSON(@ids)));
     INSERT dbo.TenantAdmin (TenantId, TenantUserId, Role, AddedBy)
     SELECT @tenantId, u.TenantUserId, 'Admin', @by FROM dbo.TenantUser u
     WHERE u.TenantId = @tenantId AND u.AadObjectId IN (SELECT value FROM OPENJSON(@ids))
       AND NOT EXISTS (SELECT 1 FROM dbo.TenantAdmin a WHERE a.TenantId = @tenantId AND a.TenantUserId = u.TenantUserId);`,
    { ...T(tenantId), ids: json(ids), by: { type: sql.NVarChar(64), value: by } },
    "accessRepo.setAdmins",
  );
};

/**
 * Seat rebalance for the tenant's current subscription.
 *  - under the limit: grant to unlicensed active users, admins first, then oldest users (first-come)
 *  - over the limit : revoke last-assigned first; admins and the purchaser are never revoked
 * UserLimit NULL = no automatic change (legacy behaviour). Returns { granted, revoked }.
 */
const rebalanceSeats = async (tenantId) => {
  const r = await one(
    `
SET XACT_ABORT ON;
BEGIN TRAN;
DECLARE @limit int, @purchaser nvarchar(256), @used int, @granted int = 0, @revoked int = 0;
SELECT @limit = UserLimit, @purchaser = PurchaserAadObjectId
FROM dbo.TenantSubscription WITH (UPDLOCK) WHERE TenantId = @tenantId AND IsCurrent = 1;
IF @limit IS NOT NULL
BEGIN
  SELECT @used = COUNT(*) FROM dbo.TenantUser WITH (UPDLOCK) WHERE TenantId = @tenantId AND HasLicense = 1;
  IF @used < @limit
  BEGIN
    ;WITH c AS (
      SELECT TOP (@limit - @used) u.TenantUserId FROM dbo.TenantUser u
      LEFT JOIN dbo.TenantAdmin a ON a.TenantUserId = u.TenantUserId
      WHERE u.TenantId = @tenantId AND u.IsActive = 1 AND u.HasLicense = 0
      ORDER BY CASE WHEN a.TenantUserId IS NULL THEN 1 ELSE 0 END, u.CreatedOn, u.TenantUserId)
    UPDATE u SET HasLicense = 1, LicenseAssignedOn = SYSUTCDATETIME(), UpdatedOn = SYSUTCDATETIME()
    FROM dbo.TenantUser u JOIN c ON c.TenantUserId = u.TenantUserId;
    SET @granted = @@ROWCOUNT;
  END
  ELSE IF @used > @limit
  BEGIN
    ;WITH c AS (
      SELECT TOP (@used - @limit) u.TenantUserId FROM dbo.TenantUser u
      WHERE u.TenantId = @tenantId AND u.HasLicense = 1
        AND NOT EXISTS (SELECT 1 FROM dbo.TenantAdmin a WHERE a.TenantUserId = u.TenantUserId)
        AND ISNULL(u.AadObjectId,'') <> ISNULL(@purchaser,'~')
      ORDER BY u.LicenseAssignedOn DESC, u.TenantUserId DESC)
    UPDATE u SET HasLicense = 0, LicenseAssignedOn = NULL, UpdatedOn = SYSUTCDATETIME()
    FROM dbo.TenantUser u JOIN c ON c.TenantUserId = u.TenantUserId;
    SET @revoked = @@ROWCOUNT;
  END
END
COMMIT;
SELECT @granted AS granted, @revoked AS revoked;`,
    T(tenantId),
    "accessRepo.rebalanceSeats",
  );
  return { granted: r?.granted || 0, revoked: r?.revoked || 0 };
};

module.exports = { isAdmin, listAdminAads, addOwner, setAdmins, rebalanceSeats };
