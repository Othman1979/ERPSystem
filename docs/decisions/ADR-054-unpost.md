# ADR-054: Explicitly unpost manual journal entries and vouchers

- **Status:** accepted (owner decision 2026-12-04)
- **Supersedes:** ADR-039 and the Phase 24 direct-edit behavior.

## Context

Directly editing a posted accounting document obscures that its posted effect was intentionally removed.
The owner requires an explicit, logged unpost before edits.

## Decision

1. Only manual journal entries and receipt/payment vouchers can be unposted. Invoices remain corrected by
   returns or credit notes.
2. Unposting requires a 3–500 character reason, an idempotency key, and the dedicated
   `journal.unpost` or `treasury.unpost` permission. The reason and a before snapshot are written to audit.
3. A manual entry must be POSTED, not opening/closing/reversal/reversed, unmatched to bank statements, and
   in an OPEN period. It becomes DRAFT while retaining its entry number, period, and lines. Numbered
   unposted drafts cannot be deleted.
4. A voucher and its journal entry become DRAFT together. Vouchers with any allocation history are refused;
   cheque vouchers are refused after a cheque leaves IN_HAND/ISSUED or has later events. Draft vouchers
   cannot be allocated, reversed, or acted on through cheque workflows.
5. Draft journal entries and vouchers are edited through their normal draft update routes. Reposting
   validates replacement lines and the open period. Keep the existing number when reposted in the same
   fiscal year; allocate a new number when the fiscal year changes and audit the previous number.
6. `journal.unpost` is grouped with accounting permissions and `treasury.unpost` with treasury permissions.
   Both are granted to OWNER and ACCOUNTANT by default.

## Consequences

Posted data is not directly edited. Every explicit unpost is visible in the audit log, while subsequent
draft updates and reposting are separately recorded. Existing posted invoices and stock effects are never
rewritten through this flow.
