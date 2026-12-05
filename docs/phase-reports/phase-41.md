# Phase 41 — Sales price lists

## Scope

Added company-scoped RETAIL, WHOLESALE, and custom price lists; per-item/per-unit prices; customer defaults; selected-list persistence through sales quote/order/invoice conversions; a resolved-price report; and read-only latest-sale hints. RETAIL base prices continue to use `items.sale_price`.

The web now exposes price-list management in Settings, per-item price editing, customer defaults, selected lists and automatic price suggestions on sales documents, price-list reporting/export, and informational sales-price hints. New copy is localized in Arabic and English.

## Data and authorization

The `price_lists` and `item_prices` migration backfills RETAIL and WHOLESALE for existing companies. Price editing is guarded by `price.manage`; tenant and company isolation are retained. System lists remain active, list IDs flow through quote/order/invoice conversions, and submitted document-line prices remain client-authoritative.

## Verification

See the feature handoff for the fresh-database migration, API/web test counts, typecheck, lint, and build results.
