# ADR-052: Purchase price hints

**Status:** Accepted
**Date:** 2026-12-03

## Context

Purchasing forms need recent purchase prices and average cost without issuing one request per line. Hints must use saved, tax-exclusive line amounts, remain tenant- and branch-scoped, and never change the price entered by a user.

## Decision

Expose a read-only batched `POST /api/v1/purchases/price-hints` endpoint:

```json
{
  "lines": [{ "itemId": "123", "itemUnitId": "456" }],
  "supplierId": "789",
  "warehouseId": "101"
}
```

`supplierId` and `warehouseId` are optional. For each item, the endpoint returns the latest posted purchase line and, when a supplier is selected, the latest posted line from that supplier. It calculates unit price as stored `netAmount / qtyBase`, converted to the requested unit and rounded to six decimal places. Drafts are excluded; consignment-settlement invoices remain part of history. Ordering is invoice date descending, then invoice ID descending.

Each history entry also returns `unitPriceInclTax`, derived from the stored net and tax amounts. Hints display the tax-exclusive price; the purchase-request action copies the inclusive or exclusive price according to the company's `pricesIncludeTax` setting. A request without `itemUnitId` uses factor one even when no base-unit row exists; a supplied item-unit ID uses that row's factor even if it references the base unit. An invalid item-unit reference yields null hints only for that line.

Average cost comes from the matching `item_costs` pool: company pool `0` unless the supplied warehouse is a consignment warehouse, in which case that warehouse's pool is used. Branch visibility uses the existing branch-scope helper, and a supplied warehouse must be accessible to the caller.

The four purchasing forms request all their lines in one query. Hints are informational only. Purchase requests omit supplier-specific history and can copy the latest general purchase price into the estimated-price field.

## Consequences

- The endpoint is read-only and does not require an idempotency key.
- Both price bases are returned as decimal strings; display formatting and dates are localized in the web client.
- The server owns tenant, company, warehouse, and branch scoping.
