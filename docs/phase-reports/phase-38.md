# Phase 38 — Editable party and item master data

## Deliverables

- Party codes can be changed through `PUT /parties/:id`; duplicate codes return a field-specific conflict.
- Item codes, kinds, and base units can be changed through `PATCH /items/:id`. Kind/base-unit changes are refused after document, movement, balance, or cost usage.
- Party and item edit dialogs expose the editable fields and show field-specific API errors.
- Party and item updates write before/after audit snapshots containing changed fields only.

## Tables and migrations

No schema or migration change. Existing `parties`, `items`, item usage relations, and `audit_logs` are used.

## Endpoints and screens

- API: `PUT /parties/:id`, `PATCH /items/:id`.
- Web: customer/supplier form and item form.

## Verification

- `pnpm typecheck`, `pnpm lint`, `pnpm --filter api build`, and `pnpm --filter web build` passed.
- Focused API coverage: `parties-in-use.e2e.spec.ts` and `trade-wave2-stock.e2e.spec.ts`, 36 tests passed on fresh `erp_edit_master_e2e_retry_test_1796413758`.
- `openapi-contract.e2e.spec.ts`: 14 tests passed on fresh `erp_edit_master_contract_test_1796414799`.
- Web coverage: the party/item form and payload specs passed (4 files, 15 tests); after correcting the item fixture, `ItemFormDialog.spec.tsx` also passed (3 tests).
- Full API suite, once, on fresh `erp_edit_master_full_test_1796413949`: 183 suites passed, 1 skipped, 5 failed; 2,022 tests passed, 7 skipped, 12 failed. Two `golden-consignment` failures, `paging-master`, and `posting-transactions` are known failures on the integration base. The `module-controller-coverage` failure is also present on the base: the test and `platform/admin/notification-settings.controller.ts` are unchanged from `1665cdb`, where the controller is present but unclassified. The `openapi-contract` failures cascaded from its stale expectation that the newly supported item edit body returns 400; that expectation was updated and the focused file passed 14/14. The full suite was not rerun.
- The Jest runner reported open handles after its summary and was stopped.

## Known issues and debt

The full-suite base failures listed above remain outside Phase 38.

## Decisions

No new accounting or inventory policy decision was required; the update guard preserves the existing document-use invariants.

## Prerequisites for the next phase

No prerequisites.
