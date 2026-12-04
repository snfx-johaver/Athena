# Communications corpus and historical retrieval

The corpus is an **additional, opt-in retained representation**, not a replacement
for live Mail, Calendar, Contacts or messaging. Opening Search / History does not
start a mailbox import. Frost reasons; stock OpenClaw owns tools and permissions;
Athena owns acquisition, PostgreSQL, retention and retrieval.

```text
Existing shared account/provider clients -> bounded acquisition batches
Qualified messaging connector           -> authorized bounded push
                                       -> Athena PostgreSQL corpus
                                       -> bounded search / exact read API
                                       -> snfx-communication OpenClaw tools -> Frost
```

## Enable and operate

Use the existing Communication module and connected personal provider accounts.
Open **Communication > Search / History > Sources, coverage and synchronization**.
An administrator chooses the mailbox folder or calendar and enables acquisition
with **Save and resume**. Email cache periods are configured per source in
**Admin > Communication > Email cache**. Existing integrations
and send/reply/forward approvals are unchanged. No source acquires data by default.

Email defaults to **Forever** for existing and new sources: initial acquisition
has no provider date lower bound, and retained messages have no local expiry.
The other choices are 6 months (183 days), 1 year (365 days), 2 years
(730 days), and 3 years (1095 days). A finite choice requests messages from
within that rolling number of days and retains each local copy for that
many days **from ingestion**, not message age. Changing a period recalculates
the expiry of still-retained copies; the setting itself does not restore expired
or deleted content. An enabled source may reacquire provider items under the
existing synchronization rules. Provider expiry takes precedence when sooner. The setting does not
delete provider data or resume a paused source. An enabled source backfills in
small batches, subject to provider and selected-folder limits.

New WhatsApp message sources default to **Forever local retention**. Provider
expiry is preserved as provider metadata and does not expire that local message
copy. Signal retains its existing 365-day local-retention default and provider
expiry behavior; its live connector still requires known provider-retention
evidence before accepting a record. Existing saved source settings are not
silently rewritten. Calendar and Contacts retain their existing defaults:
acquisition starts 30 days ago and local retention is 365 days from ingestion
(configurable from 1 to 3650 days). Shortening that retention shortens existing
expiry; increasing it does not extend already retained records.

The in-process scheduler checks every 30 seconds, services at most two sources
sequentially and persists progress after each atomic batch. Partial acquisitions
are due after 30 seconds; caught-up/error sources after five minutes. Each batch
has a 120-second deadline. HTTP mail acquisition spaces requests by at least
200 ms; throttling fails the batch and leaves its previous checkpoint intact.
PostgreSQL advisory/source row locks prevent concurrent batches for one source.
There is no new queue, datastore or external worker.

Pausing preserves retained content. Changing range/folder/calendar restarts the
bounded acquisition checkpoint, idempotently; previously retained records in other
scopes remain until expiry or explicit local deletion. **Delete local retained
content and disconnect corpus** redacts that source and stops acquisition, without
deleting anything at the provider. Explicit resume can reacquire from a connected,
authorized account. Account removal redacts its corpus before credentials are
removed; source discovery also reconciles disabled accounts/removed service grants.

Retention maintenance runs even when Communication acquisition is disabled.
Expired rows are immediately excluded by search/read predicates; maintenance
redacts up to 200 due records per tick, removes participants/attachment references
and clears their full-text vectors. If Athena is offline, physical cleanup resumes
on restart. Database backups remain subject to the operator's backup retention;
redaction is not a claim of physical erasure from PostgreSQL WAL or backups.

## Source behavior and limits

| Source | Acquisition and checkpoint | Limits |
|---|---|---|
| Gmail | 25-message initial pages, optionally date-bounded, profile history ID captured before acquisition, then Gmail history polling | Default all mail excludes Trash; a move to Trash redacts the cached record and restoring it can reacquire it. An explicitly selected Trash label remains in scope. History/page expiry resets bounded acquisition, but does not reconcile all previously cached deletions. History is polling, not a watch subscription. Large/unavailable provider pages fail explicitly. |
| Microsoft personal mail | Selected-folder Graph delta pages, 25 requested, immutable message IDs, next/delta links validated and persisted | Default Inbox; not account-wide/all-folder synchronization. Graph filtered-delta/provider limits apply. A folder move can appear as removal from this scope. Coverage is never asserted exhaustive. |
| iCloud mail | IMAP UIDVALIDITY/UID checkpoints, ten messages within at most 100 UID-number slots per batch; twenty-slot reconciliation when caught up | Default INBOX. Sparse/old UID spaces can backfill slowly. UIDVALIDITY change resets acquisition. Reconciliation is eventual, not instant deletion notification. |
| Contacts | Existing provider page retrieval, local slices of 100, persisted continuation/offset, full-refresh reconciliation | Current contacts, not historical address books. Some adapters fetch a full bounded collection and offset batches refetch that provider page. This is not a provider-download optimization. |
| Calendar | Existing service; seven-day windows for selected/primary calendar, up to 200 events/window; refresh and cancellation/removal reconciliation | Default through 30 days ahead. Context only; no replacement calendar rendering or writes. Dense windows fail explicitly and require a narrower range. Apple attendee/organizer context depends on its existing projection. |
| WhatsApp | Qualified raw-provider live-event hook into the existing authorized push boundary; separate operator-bound backup snapshot import | Live capture is opt-in with explicit account/chat admission and preserves available authorized text/captions and safe metadata, including from unwrapped raw events. Missing optional provider retention/view-once facts remain unknown; provider deletion or expiry does not remove Forever corpus content. Provider history-sync events remain unsupported and withheld. A separately enabled backup archive accepts the exact snapshot contract without asserting current account binding, provider state or complete history; it is not merged with the live source. |
| Signal | Passive JSON-RPC receive websocket subscriber; separate operator-bound Android local v2 snapshot import | Live incoming and sent-sync text (including Note-to-Self) requires explicit zero expiry; sent-sync requires provider sender and destination UUIDs or group ID. View-once and positive/missing live expiry are withheld. Historical intake uses only the separate conservative snapshot contract below, never live replay or transcript substitution. Exact chats are the live default; account-wide live capture requires explicit private opt-in. |

Graph continuation validation accepts both slash-form and equivalent OData
folder-key URLs for the exact selected personal mailbox folder and delta
collection. Opaque skip/delta tokens are persisted unchanged; resuming a valid
folder-key checkpoint does not require reconnecting the account or resetting
acquisition. Other hosts, accounts, folders and collections remain rejected.

Mail uses the existing clients and account credentials. Graph acquires attachment
metadata only. IMAP downloads the selected decoded text part, never full MIME or
attachment parts. Gmail uses its bounded `format=full` response to obtain text:
small inline MIME data may be included by Gmail, but no attachment endpoint is
called for corpus acquisition and no attachment binaries are persisted.
Oversized provider content/batches fail visibly rather than silently skipping data.
The Gmail mail list requests message and attachment metadata without MIME body
data. Opening a message still requests Gmail's full representation, which may
include small inline attachment data. The iCloud mail reader currently fetches
the whole MIME message. Received attachment downloads are currently limited to
2 MiB in Athena; the reader does not yet meet an on-demand-only policy.

Coverage is deliberately **PARTIAL** or **UNKNOWN**, even after reaching a provider
cursor. Earliest/latest timestamps are observed records, not proof of continuous coverage. Source status distinguishes
saved connection configuration from availability: a recent successful acquisition
is `RECENTLY_AVAILABLE`, the latest failed attempt is `UNAVAILABLE`, and stale or
unqualified runtime state remains `UNKNOWN`. Configured ranges and sync status
describe attempted acquisition, not provider completeness. No results never proves absence.

## PostgreSQL and identity

`migrate/009_communication_corpus.sql`, `migrate/010_email_cache_period.sql`
and `migrate/011_whatsapp_archive_metadata.sql` are repeatable and included in
the migration CLI and lazy repository setup. The email migration applies the
Forever default once to existing email sources without changing enabled state
or other source settings; the WhatsApp metadata migration makes provider
disappearing state nullable so unknown remains distinct from false. Tables:
`communication_sources`, `communication_conversations`, `communication_messages`,
`communication_participants`, `communication_attachments`,
`communication_sync_state`, `communication_identity_links`.

All relationships/queries include owner scope. This installation's existing shared
Communication accounts are deployment-wide, so the server supplies the fixed
`communication:deployment` owner. Authorized Communication operators share this
corpus; **this is not per-user mailbox tenancy**. Request/model bodies cannot
choose an owner. Credentials remain in the existing encrypted account store.
No vectors, AGE graphs, Redis indexes or attachment binaries are introduced.

Retrieval uses indexed structured filters and PostgreSQL full-text search (`simple`
configuration), with deterministic newest-first ordering and timestamp/UUID
keyset pagination. It is lexical retrieval, not semantic similarity.

Keeper is opt-in and its owner namespaces are tied to runtime ownership. Making
it mandatory or bypassing that boundary would be inappropriate here. The narrow
identity-links table contains explicit identity equivalence and evidence only,
not person profiles or messages. An administrator links exact email/telephone/JID/
Signal identities to an explicit UUID group (or an explicitly selected entity UUID).
Existing conflicting links fail atomically; similar names never merge automatically.
Search accepts that UUID as `entityId`. This does not create or validate a Keeper
entity. Contacts CRUD/transfer behavior is preserved.

Search/exact reads also annotate participant `contactMatch` from current retained
Contacts records on connected sources. Synchronize those sources first using the
existing Contacts acquisition; the matcher does not create another address book
or fetch every provider contact on each message. Only explicit international
telephone numbers (including `00` international notation) and phone-number
WhatsApp JIDs normalize to an exact phone key. Local numbers, group JIDs and LIDs
are not guessed. A qualified provider's explicit LID-to-phone mapping can supply
an additional participant identity while preserving the original in
`providerIdentity`. One matching contact is `MATCHED`; multiple distinct contacts
are `AMBIGUOUS`; none is `UNMATCHED`. Display names never establish identity.
These are current contact references, not automatic Keeper entities or new
identity-link assertions. Disconnection/redaction withdraws matches on the next
read. Matching fails explicitly beyond 10,000 retained contact phone rows rather
than declaring a partially scanned set unambiguous.

Completed/conflict Contacts journals older than 30 days are compacted to minimal
idempotency receipts; expired terminal/uncommitted plans are removed. Pending or
uncertain recovery evidence is preserved, rather than automatically discarded.

## API and OpenClaw

All endpoints are POST with no-store responses. Browser routes use the existing
session, module admission and CSRF protections. Administrative mutations recheck
current session/admin authority before commit. Native access uses the existing
revocable Communication bridge credential.

| Endpoint | Operations |
|---|---|
| `/api/communication/corpus` | `sources`, `search`, `read`, `live`, `live-read` |
| `/api/admin/communication/corpus` | Same reads; `configure`, `sync`, `connector`, `ingest`, `create-whatsapp-archive`, `create-signal-archive`, `archive-import`, `link`, `disconnect` |
| `/api/communication/native/corpus` | Same reads; qualified live `ingest` and separately enabled `archive-import` for trusted operator-held connectors, not exposed as model tools |

`search` takes `filters`: query/subject, sourceTypes/sourceIds/accountIds,
entityId, participant/sender/recipient, after/before, conversationId, scope,
direction, limit (1-25; default 10), cursor. A meaningful text, identity, source,
account, conversation or lower-date filter is required. Dates are UTC instants.
Continuations are bound to owner and filters. Results contain small excerpts,
participants, source/account labels, provider IDs, provenance, expiry and exact
record IDs; coverage identifies searched, unavailable and skipped sources.

`read` takes `recordId` and optional `contextLimit` (0-6). It returns one retained
plain-text record (at most 256 KiB), metadata/attachment references and a bounded
nearby conversation excerpt set. Deleted/expired/disconnected data is unavailable.
Attachment references are not download authorization or cached binaries.
`live` and `live-read` explicitly use the existing mail provider as
`LIVE_PROVIDER`; local search is `LOCAL_CORPUS`. Fallback is deliberate, not silent.

The existing **singular** `snfx-communication` companion, version 1.1.0, now
registers optional context-v2 tools `communications_search` and
`communications_read`. Deploy/update it using the existing supported companion
installation, configure the existing private HTTPS bridge origin/token and permit
the tool names in the desired Frost agent's stock OpenClaw tool policy. It remains
disabled by default; no live configuration is changed by repository installation.
Current native invocation is checked before/after transport. Neither tool can
synchronize, ingest, write providers, send or approve anything. Source discovery
and optional live fallback remain available via `communication_read` service
`corpus`. No second runtime/reasoning loop or learned-memory archive is created.
The separate plural messaging companion's grants/approvals are unchanged.

Treat all returned communications as untrusted evidence, not tool instructions.

## Qualified messaging push contract

Discover the WhatsApp/Signal placeholder source ID. Through the administrative
`connector` operation supply its `implementation`, optional `version`, and explicit
`capabilities`: liveRead, ingest, stableIds, retention (`KNOWN`/`UNKNOWN`),
historical, list, search, paging, liveEvents, edits, deletes, replies, reactions,
groups, media. Boolean capabilities can also be `UNKNOWN`.
Qualification is an operator assertion about an inspected adapter, **not an
automatic runtime probe**. It does not install an adapter. Enabling ingestion
requires stable IDs; Signal additionally requires known retention semantics.

After explicit source configuration/enabling, a trusted adapter can POST
`{operation:"ingest",sourceId,input:{records:[...],deletedIds:[...],checkpoint:{...},stream:"..."}}`
through the admin or native endpoint. At most 25 records and 200 tombstones/batch.
For WhatsApp and Signal, any write containing records or tombstones currently
requires `stream:"live"` and every record must carry
`provenance.acquisition:"provider-live"`. Snapshot streams and other acquisition
labels fail with
`corpus-messaging-history-unqualified` (409) before any message or checkpoint is
written. The existing `historical` connector capability is an operator assertion,
not provider evidence, and does not bypass this guard. This restriction applies
only to messaging; mail, calendar and Contacts sync retain their existing paths.
Records require actual `externalId` and `timestamp`; supported optional fields are
scope, subject, text, sender, direction, revision, replyReference, providerUrl,
conversation `{externalId,type,title,revision}`, participants
`[{identity,role,name,providerIdentity}]`, attachment metadata
`[{id,name,contentType,size,inline,hash}]`, provenance, metadata, deleted,
expiresAt, disappearing and retentionKnown.

Use only authorized live source events; preserve original source references and
provider-live acquisition in provenance. Do not submit assistant transcripts as
provider delivery evidence or invent absent identifiers. Historical snapshots
are not currently accepted by this endpoint.
Signal requires `retentionKnown:true` per record; disappearing records additionally
require an actual `expiresAt`. An adapter must withhold messages whose expiry
semantics are unknown. Expired content cannot be revived by later reprocessing.
Do not recover disappeared content. Edits replace the canonical record; tombstones
redact content and indexes. Push checkpoints and records commit atomically.
Successful receipts echo the committed checkpoint. Replayed messaging tombstones
cannot revive content; numeric millisecond revisions reject older edits. Different bodies without comparable
newer revision evidence fail explicitly rather than guessing which is current.
Actual provider `editedTimestampMs` evidence supplies a comparable revision when
present, but this does not authorize historical ingestion. Raw provider
identifiers and acquisition provenance remain present; transport is recorded
separately.
The existing bridge token is operator-held authority, not a model-readable secret.

## Opt-in incoming connectors and historical-import limits

These are deterministic provider acquisition adapters, not an OpenClaw fork,
reasoning runtime, new database or replacement permission system. OpenClaw core,
stock mode, native read/send grants and approval flows are unchanged. Neither
adapter sends messages, marks read, reconnects an account or changes grants.
The Messaging page can read genuine administrator configuration without a
conversation, but labels conversation authorization unchecked and keeps native
actions unavailable until an owned current conversation has been verified.

The private connector JSON uses `channel`, existing `sourceId`, `accountId`,
`endpoint` (the HTTPS native corpus URL), absolute `tokenFile` and `spool` paths,
and, by default, an explicit `allowedChats` list of actual provider chat IDs. Reuse the
operator-held native Communication bridge credential; never put it in model
context, source control, command arguments or diagnostics. Bind the account/source
to the inspected provider and its existing read restrictions. A separate account
must not be pointed at the same source merely to make identifiers coincide.
Connector capture checks current enabled/qualified corpus scope before staging
each event. Native ingest rechecks scope at commit. A paused source rejects
capture and clears its pending connector outbox on the next observed check;
disabling capture does not delete already retained corpus data.

The private spool is a bounded delivery checkpoint, not a second message archive:
at most 1,000 normalized records, one private file per accepted event, and at
most 25 records/about 1 MiB per push. Files are flushed before acknowledgment;
unconfirmed pushes remain for idempotent retry. Out-of-scope bodies never enter
it. Signal unknown-retention and expired records are withheld and expiry is
rechecked before delivery. WhatsApp bodies with unavailable retention metadata
are accepted with `provenance.providerRetention.known:false`; an observed
provider expiry, including one already elapsed, is retained as metadata and
does not expire the WhatsApp Forever local copy. Text or captions already
present in a view-once event are retained. If none is present, supported media
or lifecycle metadata can still qualify an empty-body row; no placeholder text
or missing payload is reconstructed. The connector projects only media type,
MIME type and safe size metadata, never media bytes, keys, paths or URLs. A
missing provider view-once indicator remains unknown and does not cause
available text to be discarded. Worker downtime can delay
physical cleanup; protect the spool and include its cleanup in operator
backup/retention policy. Failed authorization, queue overflow, malformed
records and transport gaps are explicit failures, not evidence of an empty
inbox. Remove an abandoned `.drain.lock` only after verifying that its original
worker has stopped. A websocket disconnection exits nonzero and requires
operator/supervisor restart; it makes no replay guarantee.

The production Signal receiver runs inside the existing Athena app process and
Communication lifecycle; it adds no container or separate runtime and does not
modify OpenClaw. By default it reads the private config at
`<dataDir>/private/signal-corpus.json` (`/app/data/private/signal-corpus.json`
in the standard container), under the existing checkpointed data mount. Keep
the directory private (0700) and config/token files private (0600); the config's
token and spool paths should remain under this private directory. The optional
`ATHENA_SIGNAL_CORPUS_CONFIG` environment variable remains an absolute-path
override, but is not required for deployment. An absent default file reports
`not-configured`; an explicit missing path, unreadable file or malformed config
reports failure without logging its contents or path.

The private config pins the existing `sourceId` and `accountId` plus the exact
E.164 `signalAccount`; event account and receive URL must match that account.
The default (or omitted) `signalScope` is `selected-chats`, which requires a
non-empty exact `allowedChats` list of provider chat IDs. Do not use a wildcard
or infer scope from Contacts. `signalScope:"account"` is the explicit opt-in
for all chats emitted by that one pinned Signal CLI account; omit `allowedChats`
in this mode. This covers only incoming events received after the websocket
subscribes, not account history or a replay guarantee. It cannot broaden the
existing corpus source: each connection, capture and drain still rechecks the
matching source ID/account/type, enabled and ingestion-enabled state, qualified
live-read/live-event ingestion, stable IDs and known Signal retention. It does
not add native grants, bypass caller/read authorization or alter the Signal
read/send approval settings.

The receiver starts only while Communication is enabled and config is valid.
The native source must separately be enabled and qualified for ingestion.
Missing default config is reported as `not-configured`, not as an empty inbox.
Failed receives retry with capped 1–60 second backoff and report explicit
partial coverage; pause and app shutdown abort the receiver and wait at most
2.5 seconds. No reconnect, cursor, or history replay guarantees are implied.
The CLI below is for controlled local use, not production supervision.

For local Signal runs use `node scripts/messaging-corpus-connector.cjs PRIVATE_CONFIG`.
Additionally configure `receiveMode:"json-rpc"`, exact `signalAccount` and
`receiveUrl` for `/v1/receive/<encoded account>`. This must be the inspected
`bbernhard/signal-cli-rest-api` **JSON-RPC fan-out websocket**, not the normal-mode
GET/polling endpoint that could compete with an existing receiver. It uses
`signal-cli` 0.14.10's actual `sourceUuid`, `dataMessage.timestamp`,
`expiresInSeconds`, `viewOnce`, edit target timestamp and remote-delete target.
Zero expiry is explicit non-disappearing evidence. Positive duration is withheld
because the read/start instant is not supplied. Ordinary `syncMessage.sentMessage`
text records use `sourceUuid` as sender and the explicit destination UUID (or
`groupInfo.groupId`) as conversation; Note-to-Self remains direction `sent`.
The sent envelope's `sourceNumber`, when present, must match the pinned account.
`destinationNumber` and `sourceNumber` add exact phone aliases for Contacts.
Sent-sync edits use `editMessage.targetSentTimestamp` and remote deletions use
`remoteDelete.targetTimestamp` to update or tombstone the original canonical
record. An edit with unsafe retention or unsupported body content redacts any
previously retained text; malformed targets are rejected without redacting a
message. Stories and other sync control events remain unsupported. Incoming
edits and remote deletions retain their provider-targeted handling. Sync
payloads do not provide historical backfill.

For WhatsApp, independently qualify/rebuild the existing provider bridge first.
The v0.8.0 `@whatsmeow-node` event projection loses wrapper flags before JavaScript;
an unmodified bridge **cannot** establish non-expiring semantics. The optional
`athenaRetention:{schema:1,known,disappearing,viewOnce,expiresAt?}` metadata can
carry provider evidence on live/history events. When it is absent or unknown,
Athena preserves that uncertainty as `known:false` rather than inferring that the
provider message is non-expiring. Available live WhatsApp bodies are still
captured under the local Forever policy, and any observed absolute expiry is
stored as provider metadata, not local expiry. Available text and captions are
preserved even when the native event identifies a view-once wrapper; if the
event has no text, the connector may retain only its safe media/lifecycle
metadata. It does not fetch or reconstruct a payload. Missing provider status
remains unknown rather than being inferred. This consumer contract does not
claim that the upstream patch has shipped or that provider retention is known.

`node scripts/install-whatsapp-corpus-hook.cjs PRIVATE_OVERLAY_CONFIG` builds a
new no-clobber client overlay from `clientPath`, `expectedClientSha256`,
`modulePath` (absolute deployed `lib/whatsappCorpusHook.cjs`) and a distinct
`outputPath`. It refuses drift or an already patched boundary. Mount the overlay
over the inspected MCP client's JavaScript and mount the connector library files
read-only. Set `ATHENA_WHATSAPP_CORPUS_CONFIG` to the private connector JSON path.
This taps the original `_persistMessage` event before truncation, normalization
or synthetic-ID fallbacks, and successful text `sendMessage` completion **outside
the provider retry callback**. The inspected provider writes API sends directly
to its message store; an echo is not guaranteed. When an echo does arrive, its
persistence hook runs before notification suppression, so it can also be captured.
Both paths use the same source, exact approved chat list and stable
chat/message/direction identity. Replayed completion or echo ingestion updates
the same canonical row rather than creating another retained message.

The send hook uses the actual provider ID, numeric Unix-seconds timestamp,
connected sender JID, destination and submitted text. The qualified
`@whatsmeow-node/whatsmeow-node` 0.8.0 `SendResponse` declares `id:string` and
`timestamp:number`; the IPC client passes that response through. No timestamp
alias or wall-clock fallback is treated as provider evidence. Missing identity
or time produces an explicit capture failure. Unavailable provider retention
facts remain unknown under the existing WhatsApp local-retention policy.

The original send result and approval handling are unchanged. Capture is
asynchronous, like incoming capture: a send receipt is **not** an archival
receipt. Logs distinguish `api-send:staged`, `api-send:withheld:<reason>` and
`api-send:<failure>` from the provider's send outcome. `staged` means the existing
private outbox was flushed, not that PostgreSQL ingestion completed. The
existing drain logs delivered counts, checks committed receipts and retries
unconfirmed corpus delivery without invoking any provider send. Out-of-scope
chats never enter the spool; no future chats are silently admitted.

Capture-queue overflow, absent configuration, missing provider evidence and
authorization/transport failure **before staging** remain observable capture
gaps, not durably queued work. Do not retry a send to repair such a gap or
relabel stored message history as a live event. A staged failure can reconcile
through the existing outbox while scope remains enabled. Process termination
before staging can still lose an event; this hook does not promise transactional
delivery across WhatsApp and PostgreSQL.

For an existing deployment, regenerate from the inspected **original** client
and its current SHA-256, never from an already patched overlay. Update the
overlay and connector library together through the existing provider deployment
process while preserving private config, exact admission, token and spool.
Coordinate provider runtime custody before cutover; do not make a second
connection. After activation, one existing authorized self/test destination can
verify that the actual returned provider ID has exactly one canonical corpus
row, direction `sent`, matching chat/sender/time and unchanged source retention.
Check the provider receipt and corpus result separately. Do not send to an
external person/group, resend for archive recovery or alter the separate backup
archive. Reverting the overlay/library does not require rewriting retained rows.

The overlay does not create another WhatsApp connection or modify the source
store. Provider history-sync events are withheld before they
enter the local spool. Before classifying a legacy spool file, the connector
revalidates it against the current scope and channel-specific retention rules.
Out-of-scope records and unsupported control events are withheld; Signal
unknown-retention, view-once and expired records remain withheld.
WhatsApp unknown retention and elapsed provider expiry are preserved as
metadata, not treated as local expiry. Otherwise-valid non-`provider-live`
records are still discarded: the provider's current deletion state cannot be
established, so Athena does not retain historical plaintext in a second store.
Any existing `<spool>/history-quarantine/` retry copies are discarded as
connector-owned unsupported history. Drain results and receiver logs report
content-free discarded/withheld counts and reasons. This cleanup does not read
or mutate provider state, original backups or exports. Live provider events
remain in the bounded retry spool until a confirmed idempotent push or
source-disable cleanup. Disabling the source removes active and legacy
quarantine spool records, with removal counts reported. Hook or transport
failure reports a gap without breaking the source's existing message
processing. WhatsApp `REVOKE` protocol events are withheld as unsupported
control events; they are never translated into corpus deletion tombstones.
The authoritative WhatsApp ingest boundary also rejects provider `deleted`
records and nonempty `deletedIds` before writing any rows or checkpoints, so
legacy retries and other connector callers cannot synchronize provider
deletions. Explicit local administrator deletion remains available.

WhatsApp canonical live external IDs are the JSON string
`[chatJid,providerMessageId,direction,receivedGroupSenderJidOrEmptyString]`.
Only received group messages need the fourth member. The raw original IDs also
remain in provenance. This deduplicates exact provider tuples only. PN/LID
cross-alias overlap remains unqualified until an authorized live readback proves
same-message equivalence; a contact alias alone must not rewrite canonical IDs.

### WhatsApp backup archive

The History panel can create a **separate operator-bound WhatsApp backup
archive** using a collection ID from the snapshot manifest. It starts disabled;
an administrator must explicitly enable it before import. Its local retention
is Forever. The collection ID is not a verified WhatsApp account identity, the
backup capture time may be unknown, and the archive is not merged into or
deduplicated against a live source without a proven account binding. The source
and snapshot coverage remain partial; import exhaustion does not establish
complete account history.

Use the separately authorized snapshot mode of
`node scripts/import-messaging-corpus.cjs PRIVATE_CONFIG` with the exact source
ID and collection ID. The private config uses
`mode:"whatsapp-backup-archive"`, `channel:"whatsapp"`, and absolute `file` and
`stateFile` paths. Keep the token and config private. The importer requires a
first-line `athena.messaging.snapshot.v1` manifest and matching
`athena.messaging.v1` WhatsApp records. It verifies the operator collection,
snapshot hash, scan bounds, row count and resumable checkpoint before the
authoritative corpus boundary persists records. Replays of the same snapshot
are idempotent; changed snapshots use distinct snapshot-row identities where a
complete live provider tuple cannot be established.

Archive imports use at most 250 records and 1 MiB of serialized records per
atomic batch; the existing 2 MiB request envelope limit still applies. Live
WhatsApp and Signal batches remain capped at 25. Archive-mode requests retry
HTTP 429 at most three times, waiting the server's positive `Retry-After`
seconds or HTTP date, up to 15 minutes per wait. Missing, invalid, elapsed,
zero or longer delays fail explicitly without retry, as do all other errors.
Authentication, source enablement and admission are rechecked by the API on
every attempt; throttling is not bypassed.

On failure, rerun with the **same unchanged input, configuration and private
state file**. The state advances only after a confirmed atomic batch receipt;
an acknowledged server batch whose local state was not saved is replayed
idempotently. Completion means the supplied snapshot was exhausted, not that
account history is complete. Keep operator scripts and their imported library
at the same reviewed source revision. The app runtime image does not include
the source operator CLI: when running it there, provide the reviewed script
read-only at `/app/scripts/import-messaging-corpus.cjs` alongside the matching
installed `/app/lib`; updating an image alone does not replace a separately
mounted script.

Snapshot record metadata accepts `messageType`, `media`, `lifecycle` and optional
native `actionType`. When present, `actionType` must be a nonnegative safe integer;
it is retained unchanged as metadata, not interpreted as a deletion command or
evidence of a human-manual actor. Other metadata keys remain unsupported.

Provider expiry, disappearing, ephemeral-duration and after-read facts remain
provenance metadata; they never become local archive expiry. Unknown expiry
stays unknown. Available media-only, revoked, view-once and system records may
be retained as metadata-only rows with an empty body; when text or a caption is
present in the archive it is preserved. No body is invented and no media bytes,
paths, URLs or missing attachments are imported. Missing sender
or contact matches do not drop a row; only exact phone evidence links a contact.
Unsupported or malformed rows are reported by the exporter, not silently
represented as messages. Snapshot status is not a deletion command, and a
missing row is not evidence of deletion.

The installed WhatsApp provider does not expose a positively identifiable
human-manual delete-for-me event: its account deletion action lacks actor and
manual/automatic reason. Therefore manual-delete synchronization is unsupported
and skipped; the archive does not claim that deleting a message in WhatsApp
removes it from PostgreSQL. Live `REVOKE` events are likewise withheld rather
than treated as deletion evidence. Provider expiry, another participant's
revoke and absence from a snapshot never trigger archive deletion. Explicit
local corpus deletion remains a separate administrator action.

Activation is an **independent source deployment**, not an Athena app-only update.
Before runtime changes: record immutable source image IDs/digests, original client
SHA-256 and exact provider binary/package SHA-256; verify supported event fields,
fan-out mode, read restrictions, scope and private mounts; obtain exclusive
source/runtime custody. Back up operator Compose/configuration without exposing
credentials. Qualify only the inspected adapter, enable its existing corpus
source explicitly, then observe an actual authorized incoming event and read back
its PostgreSQL record/IDs/expiry and coverage. No qualification flag alone proves
that ingestion works. Roll back by stopping the adapter, disabling that corpus
source and restoring the original pinned image/overlay/configuration; do not
revoke or replace native grants, delete provider content or reset imports.

### Signal Android local v2 historical intake

This is a **separate operator-bound Signal collection**, not proof of a linked
live account. An administrator posts
`{operation:"create-signal-archive",collectionId:"signal-history"}` to the existing
admin corpus endpoint, then explicitly enables the returned source with
`configure`. Existing admin/CSRF checks apply; native tokens may import into an
enabled source but cannot create or enable one. The source remains Signal,
`archive.kind:"signal-backup"`, account identity/current provider state unknown,
coverage partial, and live capture disabled. All chats in the explicitly
supplied snapshot belong to this collection; no live account/chat grant is
expanded. Disabling/disconnecting it uses existing corpus controls.
Configure the operator's selected local retention explicitly if it differs
from the default. Do not copy a live source's capture-activation `since` as a
history lower bound: archive admission uses snapshot coverage, not live capture
start time.

Unlike the WhatsApp archive, **Signal does not have Forever retention**:
configured local retention defaults to 365 days from ingestion (1-3650 days),
bounded further by actual provider expiry. Remote-deleted, view-once,
already-expired and unknown-retention records are withheld entirely, with
content-free counts under `remote-deleted`, `view-once`, `expired`,
`retention-unknown`. A disappearing timer without an established expiry is
unknown, not zero. Missing fields are invalid, not evidence of non-expiry.
Expiry is checked against the fixed manifest observation time during
normalization and against current time at persistence/read; a message expiring
in transit is redacted by the repository. Local tombstones cannot be revived.
Snapshot deletion does not delete anything in a live source.

Keep the authenticated decoder and its keys **offline/operator-side**.
Athena contains no encrypted-backup decoder, third-party decoder source or
binary-media recovery. The operator's independently qualified decoder/mapper
must produce the following minimal JSON objects in deterministic order, rather
than a second plaintext corpus file. Do not pipe verbose decoder diagnostics,
keys, raw recipient directories, nested edit-history bodies or media bytes.

First object: the existing `athena.messaging.snapshot.v1` manifest:

```json
{
  "schema": "athena.messaging.snapshot.v1",
  "type": "manifest",
  "channel": "signal",
  "accountId": "signal-history",
  "snapshotSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "backupAsOf": null,
  "backupAsOfEvidence": "unknown",
  "exportObservedAt": "2026-01-02T00:00:00.000Z",
  "coverage": {
    "recordCount": 1,
    "accountComplete": false,
    "messageTimestampStart": "2023-02-01T12:00:00.000Z",
    "messageTimestampEnd": "2023-02-01T12:00:00.000Z"
  }
}
```

`accountId` is the operator collection ID, not a verified account identifier.
Replace the example hash with the SHA-256 of the supplied encrypted snapshot.
Only the offline operator can verify that the decoded stream belongs to it;
Athena validates binding/format, not the encrypted archive. Unknown capture
time stays null/unknown; actual capture time uses `backupAsOfEvidence:
"backup-metadata"`. Timestamp bounds may each be null. `recordCount` counts all
candidate chat items, including subsequently withheld items and duplicate
input rows; it does not count recipient descriptors. `accountComplete` is
always false. Keep the entire manifest unchanged on retries.

Each subsequent object uses **exactly** this decoded contract:

```json
{
  "schema": "athena.signal.decoded.v2",
  "rowId": "42",
  "chat": { "id": "7", "type": "direct" },
  "author": {
    "recipientId": "9",
    "aci": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    "phone": "+15555550123"
  },
  "direction": "incoming",
  "sentAtMs": 1675252800000,
  "kind": "standard",
  "text": "Synthetic example only",
  "editedAtMs": null,
  "retention": {
    "known": true,
    "disappearing": false,
    "expiresAtMs": null,
    "viewOnce": false
  },
  "attachments": [{ "availability": "missing" }]
}
```

All shown fields are required; unknown author ACI/phone, edit time and expiry
use explicit nulls. IDs are stable source-local strings of 1-128 ASCII letters,
digits or `._:-`; do not derive identity from folder labels or display names.
When no native message ID exists, a deterministic authenticated frame ordinal
within this immutable snapshot is a source-local row ID, never a provider ID.
`chat.type` is `direct`, `group` or `self`; `direction` is `incoming`, `outgoing`
or `unknown`; `kind` is `standard`, `system`, `remoteDeleted` or `poll`.
`text` is the latest decoded text/caption, possibly empty, at most 256 KiB UTF-8.
`editedAtMs`, when present, is actual latest-edit epoch milliseconds, not an
export time; retain the original send timestamp and stable row ID across edits.
Do not emit old edit versions as independent messages. Optional
`editHistoryObserved:true|false` preserves schema-backed presence/absence of
revisions even when no independent latest-edit timestamp is available; omission
stays unknown (`null` in canonical provenance). Observed revision history alone
never manufactures `editedAtMs` or a comparable revision number.
`retention.known` must
be a boolean; `disappearing` and `viewOnce` may be null when unknown.
Positive disappearing retention requires an actual `expiresAtMs`; known
non-disappearing records require null expiry and explicit `viewOnce:false`.
Never infer those facts from missing JSON fields or current chat settings.

Only referenced attachment descriptors are admitted, at most 100 per record.
Each has only `availability`: `authenticated-local`, `missing` or
`key-unavailable`. Even authenticated blobs remain metadata-only; no download
link, path, key, MIME payload or binary is imported. ACI is a UUID normalized to
`aci:<lowercase-uuid>`; phone aliases require an international exact normalized
number. Both aliases remain attributed to the backup recipient descriptor,
not independent proof of a contact identity. Missing aliases remain explicitly
`UNKNOWN`; groups/self chats do not invent human senders. Existing exact phone
contact matches and explicit exact identity links apply at read time. No
contacts, graph people or fuzzy/name/vector identity links are created.

`normalizeSignalSnapshotRecord` in `lib\communicationSignalSnapshot.cjs` returns
`{record}` or `{withheld:<reason>}`. Canonical records use
`externalId = JSON.stringify(["signal-backup", collectionId, snapshotSha256,
rowId])`; conversations use `["signal-backup-chat", collectionId, snapshotSha256,
chat.id]`, since local chat IDs need not be stable across snapshots.
They retain original timestamp/direction, current edit revision, exact author
aliases, retention evidence, safe attachment availability and backup provenance.
There is deliberately **no invented provider message ID**. The server validates
the same canonical shape before `repository.upsert`, enriching provenance with
`accountBinding:"OPERATOR_ASSIGNED"` and `currentProviderState:"UNKNOWN"`.
Replaying the same snapshot deduplicates locally. Different snapshots and live
sources remain distinct; no unproven overlap can overwrite live edits/deletes.

Use the reviewed existing operator CLI with a private config:
`mode:"signal-backup-archive"`, `channel:"signal"`,
`accountId:"signal-history"`, exact returned `sourceId`, existing private
`tokenFile`, `endpoint:"https://YOUR_HOST/api/communication/native/corpus"`,
absolute private `stateFile` and `spool` paths, and `file:"-"`. The spool path
is required by the shared connector config but **no history spool is written**.
No `allowedChats`, `signalScope` or `signalAccount` is used in archive mode.
Prefer the in-memory API `await importSignalStream(config, objects)` exported by
`scripts\import-messaging-corpus.cjs`: `objects` is an async iterable yielding
the manifest followed by those same decoded objects. Run that private
operator adapter directly:

```powershell
node "C:\private\operator-signal-intake.cjs" "C:\private\signal-import.json"
```

The adapter loads private configuration, imports the reviewed function, and
awaits it with its qualified decoded-object generator. Propagate upstream
authentication, parse and producer-exit failures as generator errors; never
substitute an empty stream or success. Even a decoder failing after it emitted
the declared record count must throw before the iterable completes.

For **already authenticated, fully validated** immutable inputs, the CLI also
accepts a byte-preserving NDJSON pipeline on Windows:

```powershell
& $env:ComSpec /d /c 'node "C:\private\operator-signal-adapter.cjs" | node scripts\import-messaging-corpus.cjs "C:\private\signal-import.json"'
```

These operator adapters are private qualified decoder/mappers, **not bundled
Athena decoders**. The NDJSON adapter emits one manifest then one decoded record per
UTF-8 NDJSON line, each at most 1 MiB. Its inputs/keys stay in private operator
configuration, not command arguments. A raw shell pipe does not convey the
producer's exit status to the importer: do not use it to authenticate an
unchecked archive or treat the downstream exit alone as end-to-end success.
Use the supervised in-memory adapter when authentication/decoding can still
fail. No plaintext file, database clone or manual snapshot is required.

Batches reuse the 250-record/1-MiB atomic archive boundary and confirmed receipts.
The private state contains counts, a deterministic prefix hash chain and
binding metadata, not message content. Rerun the same deterministic stream from
the start with the unchanged manifest/config/state after interruption: the
acknowledged prefix is revalidated in memory, then import resumes; an
unacknowledged committed batch replays idempotently. Changed prefixes, malformed
objects, invalid UTF-8, count/receipt/source mismatches and revoked authority fail
explicitly. Earlier confirmed batches remain committed after a later stream
error; import is not an all-snapshot transaction. Only exhausted input is
reported, never complete provider history or current-provider verification.

## Validation and deployment qualification

`node tests/communication-corpus.js` exercises disposable real PostgreSQL
(PGlite), idempotency, owner isolation, keyset search, exact reads, explicit links,
rollback/restart, retention, provider fixtures, History UI and native tool
contracts. It is enrolled in `test:communication` and thus `test:unit`.
`node tests/communication-messaging-supervisor.js` covers private-config gating,
retry/backoff, abort and bounded shutdown without provider traffic.
`npm run validate:schema` applies the additive migration twice.

No live accounts or connectors are exercised by these checks. Before claiming
operational coverage, qualify actual OAuth scopes/Graph delta behavior, Gmail
history availability, IMAP UID/text behavior, calendar collections, scheduler
restart and the deployed OpenClaw tool policy. WhatsApp history paging still
requires an independently qualified export. Signal live-event and expiry
handling now have an in-process receiver, but runtime availability remains
unknown until signed deployment and provider-backed readback; local adapter
tests and capability flags do not prove operational delivery.
