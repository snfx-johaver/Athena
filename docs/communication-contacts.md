# Communication Contacts

Contacts uses the approved hybrid boundary: Athena owns deterministic contact
operations through `communicationAccounts`; account consent, encryption, enabled
state and token refresh belong to that shared service. No contact credentials,
OAuth flow, account migration, native credential backend or runtime fork exists
here. Existing integrations remain untouched until explicitly reconnected.
Frost/widget transport must call the **same Contacts service** through the
parent's OpenClaw bridge, not reimplement provider operations.

## Integration contract

Server exports from `lib/communicationContacts.js`:

```js
const service = createContactsService({
  accounts, // shared communicationAccounts instance
  journal: createContactsJournal(absolutePrivatePersistentDirectory),
  effects, // shared PostgreSQL Frost effects store
});
const router = createContactsRouter({
  service,
  authorize: (req, operation) => existingCommunicationAuthorization(req, operation),
  onError: ({ operation, code }) => logSafeCode(operation, code),
});
```

Mount `router` at `/api/communication/contacts`, behind existing Athena module
authorization, CSRF verification and normal request limits. The router also uses
the existing `requireAuth` guard. `authorize` must synchronously return **true**
only for the existing user's exact permitted operation; omitting it fails closed.
It must not silently grant administrator or write permission. No new access
boundary is introduced. Route bodies are JSON POST operations listed below.

For an already authenticated native alias without a browser session, inject
`resolveAuthority` instead of fabricating `req.session`:

```js
createContactsRouter({
  service,
  resolveAuthority: async req => {
    const actor = await verifyExistingCommunicationActor(req);
    if (!actor) return null;
    return {
      ownerId: actor.id,
      assertCurrent: effect => existingCurrentModuleAndBridgeAuthority(req, actor, effect) === true,
    };
  },
});
```

Exact callback contract:
`resolveAuthority(req) -> Promise<{ownerId:string,assertCurrent(effect):boolean}|null>`
(synchronous return also accepted). The resolver must authenticate the real
request and resolve its actual owner; `req.communicationActor='openclaw'` is
usable only after the parent has verified the bridge request. `ownerId` must
be nonempty, at most 256 characters and contain no control characters.
`assertCurrent` must synchronously return **true** for each permitted effect,
including concrete transfer source deletion/destination creation, and must
recheck current native invocation/module/write authority. False, undefined,
invalid resolver output or a no-op callback fails closed. Never accept a caller
supplied marker as authentication. The resolved owner is passed to the domain
execution context as `ownerId`; it does not itself grant provider access.

Without `resolveAuthority`, the existing default `requireAuth` and current
browser-session checks are retained, and `authorize(req,effect)` remains
mandatory. With a resolver, no browser session is required or synthesized; the
resolver owns authentication for that mount. An optional additional
`authorize(req,effect,ownerId)` must also return true if supplied.

`createContactsService({accounts,fetchImpl?,journal?,now?})` has
`execute(input,{signal?,assertCurrent})`. `assertCurrent(effect)` is mandatory:
it must throw if the caller/session/write authority is no longer current.
Concrete transfer writes additionally present the actual `create`/`delete`
effect, account ID, data or source ID/revision, and `transferPlanId`. The same
closure must validate exact current native invocation authority when used by
the widget bridge. Never substitute a no-op in production.

The shared account contract is:

- `await accounts.list()` → sanitized `{id,provider,label,capabilities:string[]}`;
  only accounts with the enabled, consented `contacts` capability are exposed.
- `accounts.withAccount(id,'contacts',async account => ...)` supplies server-only
  `accessToken`, or `apple:{username,password,addressBookUrl?}`. It owns scope,
  personal-Microsoft tenant, enabled-state checks and refresh.

Journal storage contains contact data, **never provider tokens/passwords**.
The default is `data/communication-contacts` with private directory/file modes.
Use durable, private application storage and existing Windows ACL protections.
To choose its location, pass
`journal:createContactsJournal(absolutePrivatePersistentDirectory)`.
Do not pass `journalDir` directly. An injected journal must implement durable,
exclusive `create(key,value)`, `append(key,value)` and `read(key)`; no in-memory
production journal. A malformed or interrupted record must fail closed, not be
treated as absent. Preserve records across process restarts and deployments.
The append-only journal prevents retrying a request after network/abort/crash
uncertainty; it is not a background retry queue. There is deliberately no
automatic cleanup or recovery mutation.

The production service also claims the shared PostgreSQL effects ledger before
provider writes. Create/update/delete use their existing `requestId`; transfer
uses its prepared `planId`. Existing provider revision/readback checks settle a
confirmed action. Ambiguous writes leave an unresolved lock; neither the local
journal receipt nor a new request ID authorizes another provider write. The
owner-resolution UI is tracked separately in #934.

### Operations

| operation | input besides `operation` | result |
|---|---|---|
| `accounts` | none | sanitized accounts with action/field capabilities |
| `list` | `accountId`, optional opaque `continuation` | `contacts`, `continuation`, `checkedAt` |
| `get` | `accountId`, `contactId` | fresh `contact` |
| `create` | `accountId`, `data`, unique `requestId` | verified receipt |
| `update` | `accountId`, `contactId`, `expectedRevision`, changed `data`, unique `requestId` | verified receipt |
| `delete` | `accountId`, `contactId`, `expectedRevision`, unique `requestId` | verified receipt, including a separate 404 read |
| `transfer-plan` | source `accountId`, `contactId`, `expectedRevision`, `destinationId` | expiring `planId`, source, incompatible fields, destination capabilities |
| `transfer-commit` | `planId`, `decisions:{field:targetFieldOrDiscard}`, mandatory `acknowledgeNonAtomicSourceDeletion:true` for Google sources | verified/uncertain receipt; request ID is `planId` |
| `receipt` | `requestId` | read-only existing durable request state |

Contacts are `{id,revision,data,extra}`. `extra` names nonportable provider data;
it never silently authorizes discarding it. Data fields/sections are defined in
`communicationContactsModel.cjs`. Repeated emails, phones and websites contain
`{value,label}`; addresses contain
`{label,street,city,region,postalCode,country}`. Birthdays use ISO dates; year
`1604` represents a birthday without a year. Revisions and IDs are opaque and
must come from fresh provider reads, never a title lookup.

Browser ES-module export:

```js
createContactsView({
  endpoint: '/api/communication/contacts', // injectable for shared surfaces
  fetch: window.snfxCsrfFetch, // default; never fall back to unauthenticated fetch
  // OR request: async (operation, {signal}) => bridge.request(operation),
  openAccounts: () => openExistingConnectionsPanel(), // optional
})
// => { element, async start(), stop(), clear() }
```

Load `public/ui/styles/communication-contacts.css`. The identical component
works as the page or a widget with injected OpenClaw request transport. Lifecycle
methods invalidate late reads and stop/clear abort pending client requests;
aborted mutations are uncertain, not rolled back. The table searches every
loaded contact across provider pages, with phrases, exclusions, field predicates,
field/account/provider filters and sortable columns. Filtering and sorting apply
to all loaded contacts before rendering. The scrollable table renders 50 rows
initially and appends batches of 50 as the user scrolls; scrolling does not fetch
another provider page.
**Advanced sorting** selects primary and secondary fields with independent
ascending/descending directions, natural numeric ordering and missing values
last. Column headings remain synchronized with the primary sort.
Bounded/failed provider pagination is explicitly labeled incomplete.
The popup exposes supported Contact info, Work,
Address, Other and Notes fields and adapts repeated-field labels/cardinality.
Unsupported controls are omitted, not fake-enabled.

Provider logos and accessible, labelled icon actions keep rows on one line;
truncated values retain their full text in hover titles and the editor. Horizontal
scrolling preserves readable columns on narrow screens. Drag a header separator,
or focus it and use Left/Right, to resize. **Columns and layouts** selects visible
fields, order and pixel widths (48–800); Name and the action controls remain
available. Apply changes for this view, save up to 20 named layouts, or save the
current/selected layout as the default. Defaults and named layouts use the
existing revision-checked PostgreSQL layout store under the shared `instance`
owner, not separate per-user layout rows. Its account-scope token guards against
sign-in changes. Failed/conflicting saves retain the open layout draft and do
not claim success. The contact editor uses a native top-layer modal so table
length, section containers and clipping do not move it outside the viewport.

## Detail card, quality suggestions and Apple review

The read-only detail card keeps the native dialog and Frost window controls.
It shows initials, name, employment, account/provider badges and clean repeated
field rows with copy controls. Phones use readable NL formatting; addresses
offer an external maps link and LinkedIn websites an explicit open link.
Email/phone quick links use `mailto:`/`tel:`; no message or call starts
automatically. Empty sections say "Not set"; notes remain plain text.
Provider-only fields are disclosed under plain-language names.

`contactsQuality.js` is a pure browser analysis of already loaded records,
not a new contact store or provider scan. The health strip and All contacts /
Duplicates / Needs attention views expose missing values, phone formatting and
name/capitalization suggestions. Phone parsing reuses Calls' punctuation stripping
and international validation; Contacts additionally assumes NL for local numbers.
Duplicate candidates are blocked by phone/email/surname prefix and grouped
transitively, with strong, medium or weak evidence labels. These are suggestions,
not proof of identity or merged people. "Not the same person" saves a bounded
list of record-key pairs alongside Contacts layouts using the same store/owner;
transitive grouping cannot override a dismissed pair. The optional Health
column is off by default. Fix opens the existing editor with a proposed draft,
never auto-saves.

Apple review appears only with a connected Apple Contacts account. Back up all
contacts as vCard from iCloud.com first. A unique strong phone/email match to
Microsoft is Covered only when Apple adds no information; additional values or
provider-only metadata are Adds information. Weak, unmatched and ambiguous
records stay Apple only and require manual identity review. Copy to Microsoft
opens the existing editor after its normal fresh read, adds supported missing
values within Microsoft cardinality/type limits, appends notes and leaves
existing birthdays untouched. Uncopyable values remain explicitly reported;
provider-only metadata cannot be copied by this helper. Covered / Apple only
selection only selects table records for the existing delete / move flows.
CSV export is browser-local. Partial/failed loading displays a banner and disables
review selection, copy and export; loading the view never runs a provider write.

## Deletion progress and synchronization status

Deletion shows the current request immediately and advances its verified count
after each provider receipt. Bulk deletion is a sequential browser operation,
not a background job: keep the page and dialog open. Closing or refreshing
stops the remaining contacts; an in-flight write may still finish. Uncertain
results stop the batch and expose the existing receipt check without retrying
the write. Completion remains visible until Done, including provider-list
refresh failures.

**Account and PostgreSQL sync status** separates loaded provider counts/read
timestamps and verified deletions from PostgreSQL's retained history.
**Refresh PostgreSQL status** reads the existing corpus source-status route; it
does not start synchronization or add provider requests. It reports scheduled
sync state, last successful batch, partial coverage and errors. Provider
deletion does not itself update the retained copy, and a successful corpus
batch is not proof that every deletion has been reconciled.

## Providers and deliberate limits

Microsoft editor reads use the base contact resource. Graph rejects an unfiltered
`$expand=extensions` with `ErrorGraphExtensionExpandRequiresFilter`; reading the
standard fields needs no extension expansion. Existing extension/photo metadata
is untouched by field-only PATCH requests and remains explicitly nonportable
in move review. Fresh revisions and conditional writes are still required.

| Provider | Required existing connection | Actions and limits |
|---|---|---|
| Google | People API enabled; delegated `https://www.googleapis.com/auth/contacts` | List/get/create/update and reviewed MOVE-source/destination; update sends person/source etags and explicit field mask. No Office field. |
| Personal Microsoft | Graph delegated `Contacts.ReadWrite`, consumer-tenant connection verified by shared account service | Default personal contacts folder; list/get/create/update/delete; `If-Match` revisions. Three emails, two home/two business/one mobile phone, one home/business/other address, one business website. |
| Apple iCloud | Explicit iCloud account and **app-specific password**, Contacts enabled | Actual CardDAV discovery/list/get/create/update/delete, conditional PUT/DELETE; vCard 3/4; no Office field. Apple ID or Sign in with Apple alone does not grant CardDAV access. |

Google `people.deleteContact` has **no documented etag/precondition parameter**.
Google-source MOVE therefore requires a **separate explicit non-atomic source
deletion acknowledgment**, beyond field-loss decisions and ordinary MOVE
confirmation. The plan returns `nonAtomicSourceDeletion:true` and
`sourceDeletionWarning`; the server refuses a commit without
`acknowledgeNonAtomicSourceDeletion:true`, before creating any destination.
The user must stop concurrent edits and accept that the comparison and deletion
are separate requests. An edit between them may be lost even if the destination
was verified and a later source read returns 404. This is not atomic/CAS safety.
No invented `If-Match` is sent to Google. Standalone Google Delete stays hidden;
the reviewed MOVE wizard is the only Google deletion path.
Microsoft organizational directories, shared folders, distribution lists, Google
Other Contacts, contact groups, photo editing, arbitrary extensions and categories
are not exposed. Their data is preserved when untouched; nonportable fields must
be explicitly acknowledged during moves. Microsoft moves conservatively include
an explicit photo/nonportable-provider-metadata loss acknowledgement because the
contact resource does not include that complete separate metadata surface.
Raw notes are text, never rendered as HTML.

Apple discovery is restricted to HTTPS `contacts.icloud.com` and its `pNN-`
shards, with bounded explicit redirects and DAV response validation. It follows
current-user-principal → addressbook-home-set → addressbook collection. Multiple
collections require an explicitly configured exact `addressBookUrl` in the shared
account configuration; no speculative address-book management UI is added.
Resource URLs cannot leave that collection. Weak ETags make existing Apple
contacts view-only. Unknown vCard properties and grouped labels are retained
during unrelated edits. Mail and Calendar are separate
shared capabilities owned by the account/Apple integration, not claimed here.

## MOVE safety and uncertainty

Plans bind a fresh source revision, destination capabilities and a 15-minute
expiry. Every incompatible field must map into a supported text field or
explicitly choose `discard`; opaque native data is loss-only. Mapping is
validated again against current destination capabilities.

The commit durably records intent **before** destination creation. It creates
once, persists the destination ID, reads back and compares every intended value,
then rereads that destination revision before deleting the source. Microsoft
and Apple use a conditional delete against the original source revision.
For explicitly reviewed Google moves, a fresh full selected-resource fingerprint
and etag must exactly match the plan immediately before the documented
`DELETE /v1/{resourceName}:deleteContact`; any detected change stops deletion.
Google cannot condition that deletion, so the acknowledged residual race remains.
A separate authenticated read must observe source 404 before `confirmed:true`.
Google receipts retain `nonAtomicSourceDeletion:true`, the explicit
acknowledgment and the limitation warning even when readback confirms completion.
The shared UI keeps that warning visible after a successful move. There is no
rollback delete and no automatic write retry.
Any ambiguous network/readback/authorization outcome returns or retains an
uncertain receipt. A source conflict leaves the verified destination and does not
claim a completed move. Reusing the same request ID never sends another write;
using it with different input is rejected.

Operators reconcile uncertain outcomes by inspecting existing source/destination
and receipt IDs. Closing or refreshing a view must not be interpreted as success.
Do not start a new create/MOVE merely because a timeout occurred.

## Synthetic validation

Run `node tests/communication-contacts.js`. Tests use synthetic provider HTTP
responses, isolated project-local journals, shared-service fixtures, the actual
router and shared browser component. They make no provider writes or account
setup calls. The parent must enroll this new suite in `test:unit` and add a direct
root `fast-xml-parser` dependency, since only parent owns `package.json`.

Provider references:

- [Google updateContact](https://developers.google.com/people/api/rest/v1/people/updateContact)
- [Google deleteContact](https://developers.google.com/people/api/rest/v1/people/deleteContact)
- [Microsoft contact updates](https://learn.microsoft.com/en-us/graph/api/contact-update?view=graph-rest-1.0)
- [CardDAV RFC 6352](https://www.rfc-editor.org/rfc/rfc6352)
- [Conditional requests RFC 9110](https://www.rfc-editor.org/rfc/rfc9110#section-13)
