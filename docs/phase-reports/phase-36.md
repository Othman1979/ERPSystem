# Phase 36: Purchase price hints

## Delivered

- Added batched `POST /api/v1/purchases/price-hints` for last purchase, supplier-specific history, and average cost.
- Added purchase price hints to purchase invoices, requests, orders, and quotes. Requests can copy the last purchase price into estimated price using the company's tax-inclusive setting.
- Added Arabic and English messages and documented the design in ADR-052.

## Verification

- `pnpm --filter api build` — passed.
- `pnpm typecheck` and `pnpm lint` — passed; the final web package typecheck and targeted lint passed after the component-spec adjustment.
- OpenAPI document and API client were regenerated using `pnpm --filter api openapi:document` and `pnpm api-client:generate`.
- MariaDB E2E on fresh `erp_purchase_price_hints_test_1796320865` — purchase price hints, golden procurement, and idempotency-route review: **3 suites, 15 tests passed**. `erp_test` was not used.
- Original affected web specs — **5 files, 47 tests passed**: the four purchasing-page specs and purchase-price-hint component spec.
- UI was not visually checked.

### Review follow-up

- Requests without `itemUnitId` use factor one even when an item has no base-unit row; an explicit unit ID uses its stored factor, including for a base-unit row. Invalid units return null hints only for their line.
- History includes the stored-tax-derived `unitPriceInclTax`; the request action uses it only when company prices include tax.
- `pnpm --filter api build`, `pnpm typecheck`, and `pnpm lint` — passed after the review fixes.
- The price-hints E2E passed on fresh `erp_purchase_price_hints_followup_test_1796321943` (**1 suite, 1 test**); `erp_test` was not used.
- The affected purchase-price-hint and purchase-request specs passed (**2 files, 14 tests**). The API client was regenerated from the generated OpenAPI document.
