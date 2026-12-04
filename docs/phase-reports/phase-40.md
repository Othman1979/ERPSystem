# Phase 40 — Journal voucher kinds

## Scope

Add company-scoped custom journal voucher kinds with independent fiscal-year numbering, expose them through the journal API, and provide management and selection UI.

## Implementation

- Added `journal_voucher_kinds`, nullable `journal_entries.voucher_kind_id`, and a `VARCHAR(40)` document-sequence prefix migration.
- Added virtual read-only system kinds and company-scoped custom-kind CRUD with permissions, audit events, usage counts, input guards, and tenant isolation.
- Custom kinds allocate lazily from `VK:<code>` sequences; ordinary journal voucher types continue to use `JOURNAL_ENTRY`.
- Added the `/settings` voucher-types tab, journal selection and filtering, and kind names in journal views and print output.
- Added ADR-056.

## Verification

- `journal-draft-edit.e2e.spec.ts`: **16/16 passed** on fresh `erp_voucher_types_focused_retry_test_1796421103`.
- `journal-draft-edit.e2e.spec.ts`, `isolation-sweep.e2e.spec.ts`, and `isolation-guards.spec.ts`: **3 suites, 28 tests passed** on fresh `erp_voucher_types_isolation_test_1796422090`.
- Web coverage: `App.spec.tsx`, `JournalPage.partyPicker.spec.tsx`, and `JournalVoucherKindsTab.spec.tsx`: **3 files, 40 tests passed**; `lazyPage.spec.tsx`: **40/40 passed**; the new voucher-types ribbon-route test passed.
- `pnpm typecheck`, `pnpm lint`, API build, and web build passed.
- Full API suite, run once on fresh `erp_voucher_types_full_test_1796421290`: **183 suites passed, 1 skipped, 5 failed; 2,027 tests passed, 7 skipped, 8 failed**. The known base failures were `golden-consignment` (2 tests), `paging-master` (2), and `posting-transactions` (1). The other failures exposed missing tenant/company model registration and isolation-sweep coverage for `JournalVoucherKind`; these were fixed and the three focused suites above passed afterward. The full suite was not rerun.
- No test used the literal `erp_test`.
