# Phase 36: Purchase price hints

## Delivered

- Added batched `POST /api/v1/purchases/price-hints` for last purchase, supplier-specific history, and average cost.
- Added purchase price hints to purchase invoices, requests, orders, and quotes. Requests can copy the last purchase price into estimated price.
- Added Arabic and English messages and documented the design in ADR-052.

## Verification

- `pnpm --filter api build` — passed.
- `pnpm typecheck` and `pnpm lint` — passed; the final web package typecheck and targeted lint passed after the component-spec adjustment.
- OpenAPI document and API client were regenerated using `pnpm --filter api openapi:document` and `pnpm api-client:generate`.
- MariaDB E2E on fresh `erp_purchase_price_hints_test_1796320865` — purchase price hints, golden procurement, and idempotency-route review: **3 suites, 15 tests passed**. `erp_test` was not used.
- Affected web specs — **5 files, 47 tests passed** cumulatively: the four purchasing-page specs and purchase-price-hint component spec.
- UI was not visually checked.
