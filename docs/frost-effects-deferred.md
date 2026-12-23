# Deferred external-effect boundaries

The shared Communication services use Athena's PostgreSQL `frost_effects` store
for their server-side provider writes. The store is claimed before the provider
mutation and is never an automatic retry queue. A confirmed provider readback
settles the row as `succeeded`; a lost response, failed readback or interrupted
service leaves the action locked as `unknown` or `attempting`.

| Service | Ledger identity | Guard scope | Evidence for success |
|---|---|---|---|
| Microsoft To Do | Browser/widget `requestId` UUID | Account and list; task mutations also bind the parent task | Existing Graph write readback and state comparison |
| Contacts create/update/delete | Existing `requestId` UUID | Account and contact; creates serialize unresolved writes per account | Existing provider revision/readback checks |
| Contacts transfer | Prepared `planId` UUID | Source account and contact | Destination readback plus source-deletion verification |
| Mail save-draft, message/folder changes | `actionId` UUID | Account and provider message/folder resource | Provider operation result; provider acceptance is not delivery evidence |
| Mail send | One-use owner-reviewed `reviewId` | Owner, account and exact reviewed draft | Provider acceptance; not recipient delivery |
| Mail RSVP | `actionId` UUID plus provider revision | Account, invitation and response | Existing RSVP response-state readback |

These services keep their existing local/domain journals and approval checks.
The effects ledger is an additional cross-process write lock; a local receipt
does not authorize replay or clear an unresolved ledger row. In particular,
contacts transfer remains a multi-provider operation with its existing
source-retention and non-atomic Google-delete warnings.

## Deferred and unqualified paths

- Unknown To Do, Contacts and mail effects have no service-specific provider
  history reconciler in this change. Do not retry them. Owner resolution belongs
  to the separate locked-effect Admin work in #934; until that work is available,
  the rows remain conservatively locked.
- The standalone legacy `/api/frost/todo` route and its native `snfx.todo`
  provider connection are separate from the shared Communication service and
  are not covered by this ledger integration. The shared Communication page and
  `snfx.communication` bridge use the ledger-backed To Do service.
- A mail provider's accepted response does not prove delivery. Mail, Contacts and
  To Do do not gain automatic reconciliation or resend behavior here.
- Repository inspection found generic purchase approval classification, but no
  dedicated payment-provider adapter or dispatch boundary. No provider is
  inferred or added; payment effects remain unqualified and outside this ledger
  coverage.
- No live provider mutation, payment request or external send was used for
  validation.

The separate scoped calls/messaging bridge credentials and owner resolution UI
remain in #934. This work does not widen or repurpose that bridge bearer.
