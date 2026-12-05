# ADR-057: Sales price lists

- Status: accepted
- Phase: 41
- Date: 2026-12-06

## Context

Items may be sold at different prices for different customers or sales contexts. The price list is selected on a sales quote, order, or invoice; each customer may also have a default. Item cards hold the list prices, including optional per-unit overrides.

## Decisions

- `items.sale_price` remains the RETAIL base-unit price. No RETAIL/base-unit `ItemPrice` row is stored; RETAIL rows may override non-base units.
- Price lists and item prices are company-scoped within the tenant database. RETAIL and WHOLESALE are lazily ensured and migration-backfilled for existing companies; both remain active.
- Resolve a requested price in this order: exact selected-list/unit row; selected-list base price multiplied by the unit factor; equivalent RETAIL resolution for a non-RETAIL list; otherwise no price. Money is rounded to three decimals using half-up rounding.
- Existing item prices retain the `salePriceIncludesTax` interpretation. The web applies the existing `defaultSalesUnitPrice` tax-treatment behavior after resolving a list/unit price.
- Quote, order, and invoice line prices remain user-entered and server-authoritative only as submitted. Changing a document's selected list does not cause the server to re-price its lines. The web updates only lines that still equal their previous automatic suggestion.
- Editing price lists and item prices requires `price.manage`, in addition to normal item-management permissions when changing `salePrice`. OWNER inherits all permissions; ACCOUNTANT and STOREKEEPER receive the permission through role grants.
- Customer defaults apply only to CUSTOMER and BOTH parties. New sales documents use the customer default when present, otherwise RETAIL. A manually selected list is not replaced when the customer changes.
- Reports provide company price-list and item/unit prices through the existing report/export pipeline.
- Sales price hints are read-only, batched, branch-scoped, and use only POSTED invoices. They show the latest sale across customers and, when a customer is selected, the latest sale to that customer. Hints never change line prices.

## Schema and API

`PriceList` and `ItemPrice` are tenant- and company-scoped. `ItemPrice.price` is `DECIMAL(18,3)` and is unique by tenant, list, item, and unit. Parties may store `defaultPriceListId`; sales quotes, orders, and invoices may store `priceListId`. Conversions preserve the selected list.

The price-list service owns idempotent system-list creation. It validates company ownership, active state, units, duplicate input rows, and price permissions. Price resolution and report queries use bounded query sets; raw SQL includes tenant and company filters.

`POST /api/v1/sales/price-hints` accepts up to 200 item/unit lines and an optional customer. It is guarded by TRADE and `sales.manage`, and does not require an idempotency key because it is read-only.

## Deferred

Effective-date pricing, quantity breaks, and bulk percentage updates are out of scope.
