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
