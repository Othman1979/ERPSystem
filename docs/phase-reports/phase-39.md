# Phase 39: Company-scoped master-data code sequences

## Delivered

- Added company-scoped `CodeSequence` rows and a transactional allocator for customers, suppliers, items, warehouses, employees, cost centres, and cash boxes. Blank create codes are generated; nonblank codes remain manual overrides. `ITEM_GROUP` remains manually coded and out of scope because it is tenant-scoped.
- Added default and editable sequence settings, next-number guards, audit records, and document-sequence updates that cannot rewind the current number.
- Added the Sequences settings page, removed document sequences from the fiscal page, and made the six in-scope master-data create forms accept blank codes and show the generated code after save.
- Added English and Arabic translations and updated API and web regression coverage.

## Verification

- API E2E: `code-sequences.e2e.spec.ts` and `isolation-sweep.e2e.spec.ts` passed, 2 suites and 8 tests, on fresh `erp_code_sequences_isolation_test_1796418007`.
- Static tenant-isolation guards passed, 7 tests. Web specs passed, 3 files and 6 tests; the Sequences page is covered by its render spec.
- `pnpm typecheck`, `pnpm lint`, `pnpm --filter api build`, and `pnpm --filter web build` passed.
- The full API suite ran once on fresh `erp_code_sequences_full_test_1796417024`: 183 suites passed, 6 failed, 1 skipped; 2,026 tests passed, 9 failed, 7 skipped. The run exposed two Phase 39 coverage omissions in the isolation sweep and static isolation guard; both were fixed and their focused tests passed afterward. The full suite was not rerun.
- The remaining full-suite failures were the known base failures: `golden-consignment` (2 tests), `paging-master` (2 tests), `posting-transactions`, and `module-controller-coverage` (the pre-existing unclassified platform notification-settings controller). No test used the literal `erp_test`.
- The UI was not visually checked.
