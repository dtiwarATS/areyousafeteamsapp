# tenant-v1 migration runbook

Design: `SC_Teams/docs/TENANT_DB_REDESIGN.md`. The scripts target Azure SQL Database, where `STRING_SPLIT(..., 1)` works at any compatibility level (verified on level 150). On SQL Server 2022 it would need level 160. The existing `ViewSOSlog` already depends on this.

| Step | Script | When | Writes? |
|---|---|---|---|
| 1 | Backup | Before anything: bacpac export plus a note of the point-in-time-restore timestamp | – |
| 2 | `01-schema.sql` | Any time; safe while the current release runs | New tables; nullable columns on MessageActivityLog / EMAIL_LOGS / AUDIT_TRAIL |
| 3 | Export `MSTeamsSMSlogs` | Before step 6 (Q6); e.g. `bcp dbo.MSTeamsSMSlogs out smslogs.dat -n` to blob storage | – |
| 4 | `02-migrate.sql` | Dry-run on a prod copy, then for real in the window. Re-runnable until step 6 | New tables only (wipes and rebuilds them) |
| 5 | `03-reconcile.sql` | After every 02 run. **No FAIL** before step 6. Review the WARN rows plus `mig.SettingConflict` / `mig.Orphan` | Read-only |
| 6 | `04-swap.sql` | Maintenance window: stop the old release → 02 → 03 → 04 → deploy the new release | Renames legacy → `zz_legacy_*`, new views/triggers |
| 6b | `06-compat-views.sql` | Right after 04, before the new release starts | Transitional **read-only** legacy-shaped views (`vw_Legacy*`) used by not-yet-converted read queries; removed in the performance phase |
| 6c | `07-compat-writes.sql` | Right after 6b | INSTEAD OF triggers on the `vw_Legacy*` views (install, user, subscription, SOS, SOS responder) so remaining legacy UPDATE/DELETE statements write to the new tables; plus `vw_LegacySettings` (read). Removed with the views |
| – | `04-rollback.sql` | Only if the new release must be pulled (inside the rollback window) | Restores legacy names |
| 7 | `05-drop-legacy.sql` | After the rollback window | Irreversible |

Notes:
- `02` runs in one transaction for the core sections. The big log backfills (`MessageActivityLog`, `AUDIT_TRAIL`) run afterwards in 50k batches and only touch rows that are still NULL.
- Legacy incident, subscription and SOS ids are kept (IDENTITY_INSERT), so links and cards that carry those ids keep working.
- Rows that cannot be mapped are never silently dropped: each one is logged in `mig.Orphan` with a reason.
- Seat cap (D6/Q1): when a merged tenant has more licensed users than `UserLimit`, admins are kept first, then the earliest users. Each revoke is logged in `mig.Orphan`.
- Rollback window: data written to the new tables after cutover is **not** copied back by `04-rollback.sql`.

## Tests (dev DB, always rolled back, nothing persists)
Run with Node 20 from the repo root (`<app>` = the `areyousafeteamsapp` folder):
- `node server/migrations/tenant-v1/test/dryrun-rollback.js <app> 01-schema.sql 02-migrate.sql 03-reconcile.sql 04-swap.sql`
  runs the scripts in one transaction, prints the reconcile results, then rolls back.
- `node server/migrations/tenant-v1/test/repo-scenarios.js <app>`
- `node server/migrations/tenant-v1/test/incident-flow.js <app>`: one-time + recurring incidents, delivery writer, responses, admin mark, SMS link, reminders, files, templates, delete (migrated DB, rolled back, outbound calls stubbed).
- `node server/migrations/tenant-v1/test/settings-sos-flow.js <app>`: tenant settings, admins, user writes, usage counters, AI switch and preferences, SOS requests and responder rules, subscription/trial, user sync, DeleteTrialTeams (needs 07; rolled back).
- `node server/migrations/tenant-v1/test/install-flow.js <app>`: bot install flow through `dbOperations.js` on a **migrated** DB (rolled back; proactive messages stubbed).
  creates the schema in a transaction and runs install / roster / seats / settings / uninstall scenarios against `server/db/repos`, then rolls back.
