# Phase 37 — Explicit unposting

**Decision:** [ADR-054](../decisions/ADR-054-unpost.md), superseding ADR-039.

## Scope delivered

- Added audited, reason-required unposting for manual journal entries and receipt/payment vouchers.
- Added draft-only edit and repost flows, preserving numbers within a fiscal year and reallocating across
  fiscal years.
- Prevented deletion of numbered unposted journal drafts and blocked allocation, reversal, and cheque
  actions for draft vouchers.
- Granted `journal.unpost` and `treasury.unpost` to OWNER and ACCOUNTANT.
- Replaced posted direct-edit UI with permission-gated unpost and draft editing.

## Verification

- `pnpm typecheck`, `pnpm lint`, API build, and web build passed.
- Journal and treasury web specs: 2 files, 17 tests passed.
- Journal draft-edit E2E on `erp_unpost_focused_test_1796408090`: 1 suite, 5 tests passed. Cheque/voucher E2E on `erp_unpost_cheque_test_1796409346`: 1 suite, 11 tests passed, including permission, legacy-route, allocation, reversal, and draft-cheque action checks.
- Isolation sweep and module-controller coverage on fresh `erp_unpost_isolation_test_1796409186`: 2 suites, 6 tests passed after updating the route fixtures and CORE controller list.
- Full API suite on fresh `erp_unpost_full_test_1796408236`: 182 suites passed, 1 skipped, 5 failed; 2,009 tests passed, 7 skipped, 7 failed. Failures were `golden-consignment` (2 known base failures), `posting-transactions` (known base static guard plus the unchanged sales-invoice posting path), `paging-master` (expected party totals 10/8, received 20/16), and the newly added route fixtures / CORE-controller classification in `isolation-sweep` and `module-controller-coverage`. The latter two were fixed and passed in the focused rerun above; the full suite was not rerun. The test/source paths for `golden-consignment`, `posting-transactions`, and `paging-master` were unchanged from the integration base; `paging-master` was not separately rerun on that base.

No test used the literal `erp_test`.

## Follow-up guard-coverage round

- Added the journal document-lock check to `JournalService.unpost`.
- Restored refusal coverage for reversed/reversal, closing/opening, generated, bank-matched, reconciled-statement, and closed-period journal entries; added short-reason and cross-fiscal-year repost audit coverage.
- Added voucher coverage for cancelled-only allocations, reversed vouchers, advanced cheques, missing permission/tenant isolation, and editing/reposting a party-less payment to another expense account. The journal and cheque E2E files assert a balanced trial balance in teardown.
- `journal-draft-edit.e2e.spec.ts` and `golden-cheques.e2e.spec.ts` passed on fresh `erp_unpost_regression_test_1796409874`: 2 suites, 26 tests passed. `pnpm typecheck`, `pnpm lint`, and `pnpm --filter api build` also passed.
- On integration base `1665cdb`, the targeted comparison (`paging-master.e2e.spec.ts` and `posting-transactions.spec.ts`) produced 2 failing suites, 61 passing tests, and 3 failing tests. The same three failures reproduced on the feature branch using separate fresh databases: two party-count mismatches in `paging-master` (expected 10/8, received 20/16) and the static `POSTING_TX_OPTIONS` omissions in `purchase-invoices.service.ts:534`, `:587`, and `sales-invoices.service.ts:633`. These are pre-existing and were not changed.
- The two `golden-consignment` failures in the corrective-round full API suite were also reproduced on base `1665cdb` in fresh `erp_unpost_base_golden_test_1796410896`: expected 404/received 400 at the cross-company settlement check, and `CONSIGNMENT_IN_USE` when disabling the unused rounding-case consignment. They are pre-existing.
- Full API suite on fresh `erp_unpost_full_fix_test_1796409993`: 184 suites passed, 1 skipped, 3 failed; 2,021 tests passed, 7 skipped, 5 failed. The five failures were exactly the two base-reproduced `golden-consignment` failures, the two base-reproduced `paging-master` count mismatches, and the base-reproduced `posting-transactions` static guard. No unposting-specific failure remained. Jest reported an open-handle warning after printing results; the still-running runner was terminated.
