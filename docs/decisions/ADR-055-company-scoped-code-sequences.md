# ADR-055: Company-scoped master-data code sequences

**Status:** Accepted
**Date:** 2026-12-04

## Context

Companies need predictable codes for master data without requiring users to enter every code manually. The same tenant database can contain multiple companies, so automatic sequences must not cross company boundaries or collide with manually entered codes. Existing document numbers also need controlled settings.

## Decision

1. Add one `CodeSequence` per tenant, company, and entity type. The supported entity types are `CUSTOMER`, `SUPPLIER`, `ITEM`, `WAREHOUSE`, `EMPLOYEE`, `COST_CENTER`, and `CASH_BOX`.
2. Each sequence stores its prefix, next number, and padding. Defaults are `CUS-`, `SUP-`, `ITEM-`, `WH-`, `EMP-`, `CC-`, and `CB-`, with padding 3.
3. A missing or blank code on create is allocated within the entity's creation transaction. The allocator locks the company-scoped sequence, seeds a new sequence from the highest existing numeric suffix, skips existing manual codes, and advances the next number atomically. A nonblank submitted code remains a manual override. `BOTH` parties use the customer sequence; suppliers use the supplier sequence.
4. The sequence settings API and screen are part of always-on core accounting/settings. `settings.manage` protects sequence updates. The settings screen also permits updating a document sequence's prefix, next number, and padding, but refuses to lower its current next number.
5. `ITEM_GROUP` is out of scope. Groups are tenant-scoped rather than company-scoped, so their code remains manual and their create DTO is unchanged.

## Consequences

- Two companies in one tenant may use the same generated code without sharing sequence state.
- Prefix changes cannot set `nextNumber` at or below the highest matching numeric suffix already in use.
- The interface shows the next available preview and allows inline edits; server-side constraints remain authoritative.
- Item-group code generation would require a separate tenant-scoped design and is not implied by this decision.
