# ADR-056: Custom journal voucher kinds

## Status

Accepted for Phase 40.

## Decision

Companies may define active or inactive custom kinds for manual journal vouchers. Each kind has a company-unique code, bilingual name, prefix, starting number, and padding. Kinds are referenced by journal entries and use independent `VK:<code>` document sequences, lazily created for each fiscal year with a fiscal-year-suffixed prefix.

The three selectable built-in kinds (`JOURNAL`, `RECEIPT_VOUCHER`, and `PAYMENT_VOUCHER`) remain virtual and read-only. They continue using the existing `JOURNAL_ENTRY` sequence. Opening and closing entries are not selectable voucher kinds. Custom kinds cannot be deleted; their numbering configuration becomes immutable once an entry refers to them.

`document_sequences.prefix` is widened to `VARCHAR(40)` so the maximum supported kind prefix plus fiscal-year code fits. The existing `JournalVoucherType` enum is unchanged.

## Consequences

- A tenant can define the same kind code in different companies without sharing its numbering sequence.
- Inactive kinds remain visible in settings and history but cannot be selected for new or updated drafts.
- Changing a numbered draft's kind is rejected; unnumbered drafts may change kinds.
- Reversals remain ordinary journal entries and do not inherit a custom kind.
