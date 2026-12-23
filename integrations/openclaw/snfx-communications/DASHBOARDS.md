# Communication dashboards

The Communication pages do not create channel accounts, migrate credentials,
reconnect providers, or replace OpenClaw's existing WhatsApp/Signal integration.
Telephone calls remain on the official Voice Call lifecycle and existing Calls
companion. Apple/iCloud calling/messaging and personal Teams call records are
not supported capabilities and have no controls.

## Application integration

Mount `createCommunicationMessagingRouter({connect, readConversation, enabled,
onError})` from `lib/communicationMessaging.js` at
`POST /api/communication/messaging`, behind the existing authenticated session,
CSRF and Communication-module gates. `enabled()` must reflect current module
and native-runtime configuration. Its operations are `dashboard`,
`signal-history` (`after?`, `before?`, `limit?`), and `draft` (`channel`,
`recipient`, `message`); each requires the owned native `conversationId`.
WhatsApp recipients use the existing exact direct JID format, Signal recipients
use E.164. There is deliberately no HTTP send, provider-delete or read-state
mutation operation.

The router invokes stock authenticated `tools.invoke`, with the existing
agent/session and `conversationReadOrigin: "direct-operator"`. Native tool
admission, current invocation, enabled plugin and the exact existing personal
caller/source grants remain authoritative. The operator marker is stock
transport context, never a tool argument or a fabricated owner/run identity.
`messaging_dashboard` must be included in the applicable native tool allowlist.
The new tool returns grant flags and this caller's unexpired drafts, not an
inbox. Existing `snfx.communications.get/update` Admin grant methods are unchanged.

`createCallsView(options)` in `public/js/communication/calls.js` reuses
`createCallsWidget({...options, surface: "page"})`. Messaging exports
`createMessagingView(options)` and `createMessagingWidget(options)` from one
shared component. Factories return `{element,start,stop,clear,conversationChanged}`.
Supported options:

- `endpoint`: defaults to `/api/frost/calls` or
  `/api/communication/messaging`; shared widget transports can inject their
  native routing endpoint without copying the component or provider state.
- `fetch(url, init)`: defaults to the existing CSRF fetch helper.
- `conversation()`: returns the selected existing native `{id}`; notify the
  component with `conversationChanged()` when switching.
- `propose(text)`: optional native Frost composer handoff, not send approval.
- `document`, `window`: optional host/test environment.
- Calls `confirm(text)`: optional synchronous/asynchronous destructive-local-
  removal confirmation.
- Calls `historyEndpoint`: optional administrator-only retained-history endpoint.
  Providing it to the page exposes an explicit scope selector; it never replaces
  the exact-conversation action endpoint or grants administrator authority.
- Messaging `onCreateTodo({draftOnly:true,title,body,source})`: optional explicit
  user-selected handoff. Populate/open the existing shared To Do **draft editor**;
  do not call its create-task mutation. The user must review/save the draft in
  To Do. No task creation is requested by Messaging.

Load `public/ui/styles/communication-dashboards.css`, plus the existing
`frost-native-widgets.css` and `frost-calls.css` for the shared Calls component.

## Evidence and mutation limits

### Grouped provider administration

`public/js/communication/providersAdmin.js` exports the asynchronous
`mountCommunicationProvidersAdmin(host, options = {})`. Mount it into its own
container inside Communication Admin; it replaces that container's children,
loads read-only status once, and resolves to `{element, refresh, stop}`.
Call `stop()` on unmount to abort pending reads/writes and reject late results.
Options: `headers()` (sync/async existing CSRF headers), `fetch(url, init)`,
`window`, `confirm(text)` (sync/async), `callsEndpoint` (default
`/api/frost/calls`) and `messagingEndpoint` (default
`/api/admin/communication/messaging`). Load
`public/ui/styles/communication-dashboards.css`.

The Twilio section posts only `{operation:"readiness"}` to the existing Calls
endpoint, displays its masked existing number and actual configuration checks,
and offers explicit refresh and the Twilio console link. Credentials are never
read/replaced and configuration checks do not claim carrier reachability.
There is **no qualified native provider-configuration write router**, so no
invented Twilio credential editor, save operation or reconnect is exposed.
Resolve setup prerequisites through the existing runtime owner and
`docs/frost-calls.md`. The personal Teams section explains unsupported personal
call-record/dialing/messaging capabilities without fake controls.

Mount `createCommunicationMessagingAdminRouter({connect,enabled,onError})`
from `lib/communicationMessaging.js` at
`/api/admin/communication/messaging` behind the existing authenticated session,
AdministratorGuard, CSRF and Communication/native-runtime gates.
`connect()` needs the existing `operator.admin` scope. The native
`snfx.communications.get/update` methods retain their existing current-client,
source-binding, revision-conflict and durable readback checks. No new native
method, provider configuration or credential store is introduced.

- `POST /get {}` returns strictly projected `source:"communications-settings"`,
  existing revision, permission flags and bounded caller/source/recipient/draft
  counts. It does not expose saved bindings, messages or credentials.
- `POST /update {expectedRevision,grant,confirmation}` changes only the existing
  private-message authorization ledger and invalidates outstanding drafts.
  `confirmation` is `REPLACE PRIVATE MESSAGING GRANT` for complete replacement
  or `REVOKE PRIVATE MESSAGING GRANT` when `grant:null`.
- Complete grants retain the native schema:
  `{agentId,callers,signalSources,signalRead,whatsappRead,signalSend,whatsappSend,
  signalRecipients}`. Each binding is
  `{sessionKey,sessionId,lifecycleRevision}`. The advanced UI explicitly
  requires complete current native bindings; blank fields never preserve or
  infer hidden values. It cannot change a single flag by silently discarding
  existing bindings.
  Optional `personalChats: true` explicitly extends enabled WhatsApp and Signal
  read/send flags to operator-created personal UI chats under a currently
  granted root, including future chats. The Admin checkbox is off by default.
  Signal sources and recipients remain explicitly bounded. Workers, groups,
  stale explicit bindings and deletion remain denied; sending still needs
  subsequent exact-message human approval.

All mutation controls require an additional explicit human confirmation.
Unknown/error/uncertain receipts clear writable status and require reload,
without automatic retry. Neither authorization replacement nor revocation
disconnects channels, edits credentials, deletes messages or sends messages.

Signal reads require an explicit load action. They reuse `signal_history_read`:
at most 20 messages, default 24 hours, maximum seven days, five transcript pages
and 100 scanned items across the granted personal sources. Missing/unreceived
history, groups, truncation and scan/result limits are shown. Transcript source
numbers are not recipient identities, so replies require an exact recipient.

WhatsApp MCP `list_chats`/`list_messages` schemas are source-specific and
discovered in native Frost; no undocumented generic account-history API is
assumed. The page exposes the existing native read workflow rather than
misrepresenting missing dashboard history as an empty inbox.

Drafts use the same persistent two-minute, complete-preview-bounded native
ledger. Send review hands its immutable draft ID to Frost. Only the existing
`messaging_send` execution, following subsequent native human allow-once
approval of the exact channel/target/body, may dispatch. Raw channel/MCP writes,
uncertain-send retries and gateway/dashboard send shortcuts remain denied.
The approved send records a durable, single-use ledger receipt bound to that
exact argument hash and the current agent/session/run/tool-call identity.
Reusing a receipt for another effect is rejected; the receipt is evidence of
approval, not authority to retry an uncertain send.

In the default selected-conversation scope, Calls charts describe only the latest
20 retained records, not account-wide carrier history. Local removal requires a
confirmed exact record selection. Unused briefs or confirmed ended calls can
have personal fields redacted; active, unresolved, reconciled, foreign and
changed records are blocked. A minimal expiring native admission tombstone
retains hourly rate accounting, so clearing history cannot bypass dial limits.
Carrier records and native transcripts are never deleted.

## Administrator deployment history

`lib/frostCalls.js` additionally exports
`createCommunicationCallsHistoryRouter({connect,enabled,onError})`. Mount it at
`POST /api/communication/calls/history` **behind the existing AdministratorGuard,
authenticated session and CSRF middleware**. Unlike the ordinary Calls action
router, it accepts no `conversationId`, native identity or live-call operation.
Set the page's `historyEndpoint` to that path only for an authorized
administrator. The default scope remains the clearly labeled latest-20
selected-conversation snapshot.

Requests:

```js
{ operation: 'list', limit: 25 }
{ operation: 'detail', id }
{ operation: 'remove-local', records: [{id, revision}], confirmLocalRemoval: true }
```

List queries accept up to 50 records per page, search text up to 120 characters,
retained transport state or verified structured outcome filters, and UTC ISO
instants (`after` inclusive, `before` exclusive). The page's date controls use
UTC midnight boundaries. Opaque keyset cursors are bound to the exact filters
and configured owning agent, so concurrent new records do not shift page
offsets. The native store scan is bounded to its existing 500-entry ceiling.
Expired and locally redacted records are excluded. The response's `page.matching`
counts all matching retained local records; every chart covers only
`calls` on that returned page, never an invented carrier-wide population.

Native `snfx.calls.history` is registered with `operator.read` and additionally
requires current `operator.admin` authority. It offers only `list` and `detail`.
Native `snfx.calls.history.remove` is registered with `operator.admin` and
additionally requires `operator.write`, current-client authority, the exact
reviewed records and explicit local-removal confirmation. The existing paired
server connection therefore needs read/write/admin scopes for the complete
administrator surface.

The scope is `configured-agent-retained-local`: the existing configured voice
owning agent's retained local records across deployment source conversations,
including retained older generations. It is not arbitrary-agent or account-wide
history. List states/outcomes are cached. Detail requests can read current stock
call status and bounded delivered transcripts, but do not mutate native records,
generate summaries/model turns, release admission locks or refresh retention.
Transcript access requires the original exact source session still to be
available/current; an archived or retired generation produces an explicit
coverage notice rather than reading a replacement conversation. Administrator
transcripts are limited to 500 complete speech lines and 128 KiB, with
incomplete coverage explicitly marked when an output or native scan bound is reached.
Administrator
history never enables start/end/steer/reconcile/follow-up controls. Those remain
on the unchanged exact-conversation admission path.

Administrator redaction accepts at most 20 confirmed-terminal local records.
Unused briefs, active calls, uncertain/reconciled initiations, foreign-agent
records, changed revisions and unresolved dial-lock owners are refused. Native
status is checked again; admission accounting tombstones remain until expiry.
Provider records and native transcripts are never deleted.

Provider-wide Twilio reports are explicitly unavailable. The qualified official
Voice Call interface used here exposes status and delivered reports, not a
bounded account-wide log reader. Its configured authentication may use native
SecretRefs; this interface does not resolve or copy those secrets, add an
application credential store, or improvise a new authenticated Twilio client.
Use the existing Twilio console for carrier-wide reports.

`clear()` clears/stops the browser view only; it is not provider deletion.
Provider errors remain visible, and no charts infer task success from transport
completion, unread counts, delivery status, response times or absent history.
