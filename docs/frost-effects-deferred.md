# Deferred external-effect boundaries

The shared Communication services use Athena's PostgreSQL `frost_effects` store
for their server-side provider writes. The store is claimed before the provider
mutation and is never an automatic retry queue. A confirmed provider readback
settles the row as `succeeded`; a lost response, failed readback or interrupted
service leaves the action locked as `unknown` or `attempting`.

| Service | Ledger identity | Guard scope | Evidence for success |
|---|---|---|---|
| Microsoft To Do | Browser/widget `requestId` UUID | Account and list; task mutations also bind the parent task | Existing Graph write readback and state comparison |
| Legacy native To Do | Per-mutation `requestId` UUID | To Do-scoped bearer; list and parent-task guard | Native Graph readback corroborated by the scoped plugin evidence method |
| Contacts create/update/delete | Existing `requestId` UUID | Account and contact; creates serialize unresolved writes per account | Existing provider revision/readback checks |
| Contacts transfer | Prepared `planId` UUID | Source account and contact | Destination readback plus source-deletion verification |
| Mail save-draft, message/folder changes | `actionId` UUID | Account and provider message/folder resource | Provider operation result; provider acceptance is not delivery evidence |
| Mail send | One-use owner-reviewed `reviewId` | Owner, account and exact reviewed draft | Provider acceptance; not recipient delivery |
| Mail RSVP | `actionId` UUID plus provider revision | Account, invitation and response | Existing RSVP response-state readback |
| Calls (Twilio) | Prepared-call UUID and persisted effect key | Calls-scoped bearer and exact `twilio.call` row | Twilio Call SID plus native-call status; the widget shows only the verified ledger SID |
| Messaging send (Signal/WhatsApp) | Per-attempt UUID bound to native run/tool-call identity | Messaging-scoped bearer and `messaging.send` row | Source acceptance and message ID only; no delivery receipt is exposed by the current adapters |

These services keep their existing local/domain journals and approval checks.
The effects ledger is an additional cross-process write lock; a local receipt
does not authorize replay or clear an unresolved ledger row. In particular,
contacts transfer remains a multi-provider operation with its existing
source-retention and non-atomic Google-delete warnings.

## Deferred and unqualified paths

- Mail: `saveDraft`, `mark`, `move`, `flag`, `folderCreate`, `folderRename`,
  `folderMove`, `folderDelete`, `rsvp`, and `send` are guarded in
  `lib/communicationMail.js`. Non-RSVP mutations settle `succeeded` after the
  provider operation returns; they do not gain provider-history readback, and
  provider acceptance is not recipient delivery. RSVP is checked against the
  provider response and send remains a one-use owner-reviewed draft with
  source acceptance not delivery.
- Contacts: create, update, and delete are guarded in
  `lib/communicationContacts.js` and require provider revision/readback checks
  for the mutation outcome. Transfer is guarded across destination creation,
  destination verification, and source deletion, including the existing
  non-atomic Google-source warnings. Unknown/uncertain records remain locked
  and are not automatically retried.
- Payments: only generic purchase approval classification exists in
  `lib/approvalContracts.js`. There is no Stripe/payment provider client,
  payment dispatch boundary, ledger identity, readback reconciler, or receipt
  settlement implementation. Generic MCP catalogue filtering admits tools only
  for declared namespaces with configured capability profiles; no payment
  namespace/profile is declared. An unmatched tool name is refused in
  `lib/mcpToolLoop.js` before `callTool` executes. Payment effects are therefore
  unimplemented and fail closed rather than represented by `frost_effects`;
  a future ledger boundary requires a dedicated provider adapter, exact effect
  identity, provider readback, and reconciler.

- Unknown shared To Do, Contacts and mail effects have no service-specific
  provider history reconciler. Do not retry them. The owner can record a
  verified manual decision in the locked-effect Admin view; the decision never
  resends the effect.
- Calls history now projects the scoped ledger action, idempotency key, state and
  verified Twilio Call SID. The native call UUID is not a Twilio SID. Calls with
  an attempting or unknown ledger row cannot be restarted or removed; the Admin
  resolution records the owner's decision but never resends the call.
- Supported Signal dispatch uses `channel.outbound.loadAdapter('signal')` /
  `sendFormattedText` and currently normalizes only `messageId`; the interface
  does not expose delivered/read status in the result. Supported WhatsApp
  dispatch uses the existing Streamable HTTP MCP `send_message` tool and parses
  only a source acceptance line plus message ID. It does not expose a structured
  delivery or read-receipt status and no separate delivery-history reconciler is
  currently implemented. Messaging sends therefore remain `unknown` and locked,
  even after source acceptance. No automatic resend or delivery-success
  inference is added here.
- The standalone legacy `/api/frost/todo` route and native `snfx.todo` provider
  connection create a separately scoped ledger row before each Graph mutation.
  The native client settles only after verified readback is corroborated by
  `snfx.todo.effectEvidence`; evidence is held in bounded plugin memory for ten
  minutes, so restart or expiry leaves uncertain rows locked for owner review.
  The shared Communication page continues to use its server-side ledger-backed
  To Do service.
- A mail provider's accepted response does not prove delivery. Mail, Contacts
  and shared To Do do not gain provider-history reconciliation or resend
  behavior here.
- Repository inspection found generic purchase approval classification, but no
  dedicated payment-provider adapter or dispatch boundary. No provider is
  inferred or added; payment effects remain unqualified and outside this ledger
  coverage.
- No live provider mutation, payment request or external send was used for
  validation.

Calls, messaging and legacy native To Do use separate service-scoped bridge
credentials and the owner resolution UI. The native To Do bearer can access
only `microsoft.todo.native` rows; it cannot read or settle shared To Do, calls
or messaging rows.

## App approval receipt foundation

The app-owned approval-intent and receipt store is not connected to NEXUS
dispatch. Its decision API requires the authenticated configured owner and
CSRF protection; it records the complete action and origin hash and the
authenticated owner as resolver, and atomically claims a single-use receipt
with an attempting ledger row. Staging fails closed without a server-side origin
verifier; approval and claiming also require independent verification of the
current root and child session generations. Native
`allow-once` decisions and scoped plugin credentials are not app approvals.

The Activity panel can display the complete stored action, owner, origin and
brief hash for a pending intent. Approval is disabled unless the server verifies
that intent's origin and both generations; it rechecks them on decision and claim.
An uncertain response requires an explicit refresh and is never resent.
No stock proof of the originating root run and child run was established, so
neither verifier is configured and there is no production intent producer.
The eventual implementation must establish that generation verification remains
valid across the dispatch boundary; these checks alone do not prove that.
The existing call and messaging paths have not been converted to this receipt
contract; their existing behavior must not be interpreted as satisfying it.
Do not enable NEXUS effects using these components until the exact provenance,
current authority, complete tool-specific action schema and dispatch boundary
are independently verified. The PR 1 cutover keeps user-started widget calls
Frost-owned and available; model-started calls and messaging remain blocked.
NEXUS call ownership is a follow-up contingent on approved receipt dispatch
and generation-safe report delivery to the originating session.

The effects test includes an opt-in two-connection PostgreSQL receipt race.
It requires the existing disposable test database configuration and a database
named `keeper_test_*`; `node tests/frost-effects.js --require-receipt-postgres`
fails instead of skipping when that configuration is absent. The test creates
and removes only its own uniquely named schema.

## Widget receipt foundation

The internal widget receipt store is separate from native tool approvals. It
binds a two-minute, single-use opaque receipt to the configured owner, current
persisted HTTP session, widget action ID, conversation identifier and exact
ledger arguments and guard arguments. The receipt is consumed transactionally
with a new effects row; a conflicting row, expired receipt, changed action or
changed session fails closed. Only hashes of the token, session ID and action
binding are retained. The owner session and credential version are checked
under database locks before committing. A receipt is not evidence that an effect
was dispatched or completed.

The Calendar review and decision endpoint requires the authenticated owner,
administrator and CSRF controls. It reads the selected account and writable
calendar, rechecks the exact event and provider revision where applicable, and
reads the authenticated owner's selected native conversation history. The
receipt binds that conversation ID, the server-resolved turn language
(`en`, `nl` or `null`), and a hash of the latest owner turn's server-provided
ID and text, plus a hash of the calendar and event review source. A missing turn
ID, unavailable history, changed conversation, turn, language or review source
fails closed when the review is rechecked at decision. That check does not
atomically prevent a new turn after the check.
Ownership of a client-selected conversation does not independently prove it is
the active browser conversation. The Frost editor compares the local browser
conversation generation when opening and closes on conversation changes;
this is not server-attested active context and does not detect every new turn.

The Frost Calendar editor localizes its owner-review flow from authenticated
owner history and requires a known turn language and stable turn ID. Ordinary
save and delete submissions remain disabled. An executable review requires the
privately configured account and calendar IDs, the exact calendar name
`Haverkort - Family Calendar`, the test event title `FROST TEST - delete me`,
and Microsoft create or a nonrecurring single-instance update with no
attendees. Create payloads cannot contain attendee or recurrence fields;
updates require a complete provider review with an empty attendee list and no
recurrence. The exact Graph write plan must also omit those fields. Ineligible
reviews offer no approval control and the decision endpoint refuses to issue a
receipt. The private target IDs are supplied by
`FROST_OWNER_TEST_CALENDAR_ACCOUNT_ID` and `FROST_OWNER_TEST_CALENDAR_ID`; no
instance values belong in source or logs. Production dispatch is enabled only
for this exact target and event subset, and fails closed if the target IDs are
missing or do not resolve to the required calendar. An owner tap issues a
one-use receipt for the exact action and conversation; uncertain outcomes are
not retried automatically.
The ordinary event projection can omit attendees beyond its limit or without an
identity. For Google event changes, the owner-only review source instead keeps
the complete provider event response and, for an occurrence, its separately
read series master. Missing participant identities, provider-reported omitted
attendees, incomplete recurrence data and series-wide changes are rejected.
Microsoft create and update reviews include the exact planned Graph method,
path and body. Existing-event review requires a single-instance event with a
verified organizer, no attachments and no online meeting; the executable test
subset additionally requires an explicitly empty attendee list and no
recurrence. Microsoft delete and Apple event changes remain blocked. Graph
update replaces the body and locations. See
[Microsoft's update contract](https://learn.microsoft.com/en-us/graph/api/event-update?view=graph-rest-1.0).
Provider reads are not an atomic snapshot. Microsoft review labels and effect
descriptions are localized; original event and request data are shown as
technical data without translation or truncation. Session revocation and new
turns cannot be made atomic with later provider I/O.

The dispatch endpoint rechecks the provider review, consumes the receipt and
starts an attempting ledger row in one transaction before the conditional
provider write and readback. A lost response or interruption after that
transaction leaves an unresolved effect, not an automatic retry. Session
authority is checked under database locks at claim; the external write cannot
be atomic with subsequent session revocation. The original conversation, turn
and language are immutable receipt-bound provenance, not a claim that the turn
remains latest. This endpoint does not authorize the native bridge. UI and
dispatch behavior is covered with synthetic approvals and a disposable
provider; no production provider effect was used for validation.

Each Calendar claim also locks a durable row for the owner and Calendar action
type in the receipt/effect transaction. A previous intended, attempting or
unknown action blocks a different Calendar action until independently resolved;
the database transaction is not held across provider I/O.

The native Communication bridge does not carry that session authority. Do not pass an HTTP session ID through a bridge or
treat a bridge bearer, browser-supplied receipt fields or `confirmed` flag as
approval. The native Communication Calendar bridge permits reads only until it
can verify owner-session approval provenance; direct authenticated Calendar
operations are unchanged. This change is limited to Calendar; Calls behavior is
out of scope and unchanged.
