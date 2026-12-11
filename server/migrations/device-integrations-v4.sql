-- Device integrations v4 (Cisco desk phones / IP Speakers via Twilio SIP, Digital Signage CAP,
-- Alarms & Sensors). Design: SC_Teams/docs/DEVICE_INTEGRATIONS_DESIGN.md
-- Additive and idempotent: safe to run more than once. Requires device-integrations.sql and
-- device-integrations-status.sql. Old tables/rows are kept.

------------------------------------------------------------------------------
-- Desk phone number per user, as the customer's SBC dials it (separate from PHONE_NUMBER)
------------------------------------------------------------------------------
IF OBJECT_ID('dbo.DEVICE_DESK_PHONE', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.DEVICE_DESK_PHONE (
    tenant_id          VARCHAR(255)  NOT NULL,
    user_aadobject_id  VARCHAR(100)  NOT NULL,
    phone              NVARCHAR(50)  NOT NULL,
    updated_at         DATETIME2     NOT NULL CONSTRAINT DF_DEVICE_DESK_PHONE_updated DEFAULT (SYSUTCDATETIME()),
    updated_by         NVARCHAR(255) NULL,
    CONSTRAINT PK_DEVICE_DESK_PHONE PRIMARY KEY (tenant_id, user_aadobject_id)
  )
END
GO

------------------------------------------------------------------------------
-- v1–v3 groups of the removed types (IoT, Audio Broadcast) are switched off.
-- Old Cisco / speaker / signage groups had a different config shape: remove them so each
-- tenant starts with one empty v4 configuration per type (agreed: nobody uses them yet).
------------------------------------------------------------------------------
UPDATE dbo.DEVICE_INTEGRATION SET enabled = 0 WHERE type IN ('iot', 'audio')
GO
UPDATE dbo.DEVICE_GROUP SET is_deleted = 1, updated_at = SYSUTCDATETIME(), updated_by = 'v4-migration'
WHERE is_deleted = 0 AND type IN ('iot', 'audio', 'cisco', 'speakers', 'signage')
  AND (config_json NOT LIKE '%"v":4%')
GO
UPDATE dbo.DEVICE_INTEGRATION SET enabled = 0
WHERE type IN ('cisco', 'speakers', 'signage')
  AND NOT EXISTS (SELECT 1 FROM dbo.DEVICE_GROUP g
                  WHERE g.tenant_id = DEVICE_INTEGRATION.tenant_id AND g.type = DEVICE_INTEGRATION.type AND g.is_deleted = 0)
GO
-- Alarms: keep only the oldest group per tenant (it becomes the single configuration).
;WITH a AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY tenant_id ORDER BY created_at) AS rn
  FROM dbo.DEVICE_GROUP WHERE type = 'alarms' AND is_deleted = 0
)
UPDATE g SET is_deleted = 1, updated_at = SYSUTCDATETIME(), updated_by = 'v4-migration'
FROM dbo.DEVICE_GROUP g JOIN a ON a.id = g.id WHERE a.rn > 1
GO
