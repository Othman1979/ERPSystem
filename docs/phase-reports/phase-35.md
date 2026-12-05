# Phase 35 — Tenant modules

**Authority:** [ADR-051](../decisions/ADR-051-tenant-modules.md) and the settled Phase 35 brief.

## 1. Delivered

- Added the `INVENTORY`, `TRADE`, and `PAYROLL` tenant modules; accounting remains always enabled.
- Added TRADE ⇒ INVENTORY implication, module-specific access enforcement, platform approval/update flows, audit history, `/me` and admin tenant module values, and dashboard omission for disabled trade and inventory blocks.
- Tagged module controllers and the trade-report handlers; retained all other controllers as explicitly CORE in the controller-coverage test.
- Added module-aware route/ribbon/quick-action filtering, report-tab disabled-plan results, platform-admin module selection/editing, and Arabic/English translations.

## 2. Schema and migration

- Added `TenantModuleCode` and the control-plane `TenantModule` relation/table, keyed by `(tenant_id, module)`.
- Backfilled existing tenants with all three modules. Signup without approval also enables all three; pending signup enables none until approval.
- Migration: `20261203162502_tenant_modules`, generated with `prisma migrate dev --name tenant_modules`.
- This repository uses the same Prisma schema and migration set for control and tenant databases, as it does for tenant/subscription tables. In isolated mode, module reads and writes still use the control database; the shared schema means the table also exists in tenant databases.

```sql
-- CreateTable
CREATE TABLE `tenant_modules` (
    `tenant_id` BIGINT UNSIGNED NOT NULL,
    `module` ENUM('INVENTORY', 'TRADE', 'PAYROLL') NOT NULL,
    `enabled_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `enabled_by_user_id` BIGINT UNSIGNED NULL,

    PRIMARY KEY (`tenant_id`, `module`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tenant_modules` ADD CONSTRAINT `tenant_modules_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill existing tenants
INSERT INTO `tenant_modules` (`tenant_id`, `module`)
SELECT `id`, 'INVENTORY' FROM `tenants`
UNION ALL
SELECT `id`, 'TRADE' FROM `tenants`
UNION ALL
SELECT `id`, 'PAYROLL' FROM `tenants`;
```

## 3. API and screens

- `POST /admin/tenants/:id/approve` accepts optional `modules` (all three by default).
- `PUT /admin/tenants/:id/modules` updates modules and audits before/after values.
- `GET /admin/tenants`, `GET /admin/tenants/:id`, and `GET /me` expose effective modules.
- `TenantGuard` loads modules from the control database. `ModulesGuard`, registered after it, returns `MODULE_NOT_ENABLED`/403 for gated routes.
- The web provides `hasModule`, module-aware navigation, a localized disabled-plan screen, report gating, dashboard omission, and module controls in the platform console.

## 4. Acceptance scenarios

| Scenario | Result |
| --- | --- |
| Existing tenants retain all modules after migration | Verified |
| Signup without approval enables all modules; pending signup enables none | Verified |
| Approval defaults to all modules and accepts explicit selection | Verified |
| TRADE enables INVENTORY; explicit removal of INVENTORY while TRADE remains is rejected | Verified |
| Disabled module endpoints return 403 while core ledger routes remain available | Verified |
| Tenant module changes are admin-only, tenant-isolated, and audited | Verified |
| Shared and isolated tenancy load module state from the control database | Verified |
| Web hides disabled module routes/actions and localizes the disabled-plan result | Verified |

## 5. Verification

- `pnpm typecheck`, `pnpm lint`, and `pnpm --filter api build` — passed.
- Prisma client, OpenAPI models, OpenAPI document, and API client were regenerated using the supported commands — passed.
- API guard/controller coverage specs — 3 suites, 24 tests passed across the focused runs.
- Tenant/module/approval/platform-admin E2E coverage — 6 suites, 33 tests passed across the focused runs on fresh `erp_modules_test_1796315129`; `erp_test` was not used.
- Web specs — 123 files, 978 tests passed.
- `pnpm --filter api test` — run once on fresh `erp_modules_full_test_1796315839`: 172 suites passed, 1 skipped, 3 failed; 1,957 tests passed, 7 skipped, 3 failed. Failures were the reviewed control-plane model exception, an overly broad static idempotency-route matcher flagging admin tenant approval, and a provisioning unit mock missing the new module delegate. All three were corrected and their targeted specs passed afterward.

## 6. Operations, known issues, and technical debt

No new operational commands. Tenant module access is independent of plan billing automation; platform administrators manage it directly.

## 7. Decisions

See [ADR-051](../decisions/ADR-051-tenant-modules.md).

## 8. Before the next phase

Complete the Phase 35 acceptance checks, review the controller-to-module/core mapping, and merge only after the requested CI loop is separately briefed.
