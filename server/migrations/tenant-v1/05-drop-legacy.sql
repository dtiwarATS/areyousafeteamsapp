/* =====================================================================
   Safety Check: tenant-v1, step 05: DROP LEGACY (irreversible)
   Run after the rollback window, once the new release is stable.
   Drops every zz_legacy_* table/view, the legacy-only helper objects and
   the migration helper functions. mig.Orphan / mig.SettingConflict /
   mig.UserMap are kept unless @dropMigTables = 1.
   ===================================================================== */
SET NOCOUNT ON;
SET XACT_ABORT ON;
DECLARE @dropMigTables bit = 0;   -- set to 1 once nobody needs the migration reports

IF OBJECT_ID('mig.Cutover','U') IS NULL THROW 50004, 'Cutover marker missing: 04-swap has not run.', 1;

DECLARE @sql nvarchar(max) = N'';
-- views first (they reference the tables)
SELECT @sql += N'DROP VIEW dbo.' + QUOTENAME(name) + N';' FROM sys.views
WHERE name LIKE 'zz[_]legacy[_]%' AND schema_id = SCHEMA_ID('dbo');
-- FKs between legacy tables
SELECT @sql += N'ALTER TABLE dbo.' + QUOTENAME(OBJECT_NAME(f.parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(f.name) + N';'
FROM sys.foreign_keys f
WHERE OBJECT_NAME(f.parent_object_id) LIKE 'zz[_]legacy[_]%' OR OBJECT_NAME(f.referenced_object_id) LIKE 'zz[_]legacy[_]%';
-- tables (their triggers go with them)
SELECT @sql += N'DROP TABLE dbo.' + QUOTENAME(name) + N';' FROM sys.tables
WHERE name LIKE 'zz[_]legacy[_]%' AND schema_id = SCHEMA_ID('dbo');

BEGIN TRAN;
EXEC (@sql);
DROP FUNCTION IF EXISTS mig.fnDt;
DROP FUNCTION IF EXISTS mig.fnClean;
IF @dropMigTables = 1
BEGIN
  DROP TABLE IF EXISTS mig.UserMap;
  DROP TABLE IF EXISTS mig.SettingConflict;
  DROP TABLE IF EXISTS mig.Orphan;
END
COMMIT TRAN;
PRINT '05-drop-legacy done.';
