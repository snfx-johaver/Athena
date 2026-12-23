# Communication Email

Email is a deterministic Athena service, not an OpenClaw credential or provider
store. Accounts must be explicitly connected in the shared Communication accounts
hub. Existing native integrations and their credentials are not migrated or changed.
Only personal Microsoft accounts, personal Gmail and explicitly enabled iCloud Mail
are supported. Microsoft requires the verified consumer tenant, not an email-domain
guess. No corporate/Scout accounts or data are imported.

## Integration contract

`lib/communicationMail.js` exports:

- `createMailService({accounts, providers?, effects, now?})` returning
  `execute(input, {owner, signal?, assertCurrent?})`.
- `createMailRouter({accounts, service?, onError?, owner?})`, mounted at
  `/api/communication/mail`. It enforces Athena session authentication. Mount it
  behind the application's module gate, CSRF guard and normal request limiter.
  Allow a bounded JSON body of 4 MiB for base64 attachments.

Without `owner`, the router applies the existing session guard, including expiry
and required credential-change checks, and binds actions to `session.username`.
An explicitly injected `owner(req)` resolver replaces that session guard and
must return a nonempty actor string or `null` to deny (401). This supports an
upstream-authenticated native bridge using `req.communicationActor` without
fabricating a browser session. Its scoped authentication, current-authority
checks and AI/widget approval safeguards remain the bridge's responsibility.
The resolver is never taken from HTTP input; a null, blank or invalid result
cannot invoke the service.

The shared accounts object supplies async `list()` and
`withAccount(id, 'mail', callback)`. The latter refreshes and permission-checks an
enabled account; only its callback receives credentials. The account hub owns
OAuth configuration, tokens, encryption and iCloud app-password settings. Email
does not create another account or token store.

All requests are POST JSON:

| operation | fields besides `operation` and `accountId` |
|---|---|
| `accounts` | none; omit `accountId` |
| `folders` | optional `folderId`, `cursor` |
| `list` | optional `folderId`, `query`, `unread`, `sort` (`newest`/`oldest`), `cursor` |
| `read` | `messageId`, optional `folderId`, `draftId` |
| `attachment` | `messageId`, `attachmentId`, optional `folderId` |
| `mark` | `messageId`, boolean `unread`, optional `folderId`, `actionId` UUID |
| `move` | `messageId`, `destination`, optional `folderId`, `actionId` UUID |
| `flag` | `messageId`, boolean `flagged`, optional `folderId`, `actionId` UUID |
| `folderCreate` | `name`, optional parent `folderId`, `actionId` UUID |
| `folderRename` | `folderId`, `name`, `actionId` UUID |
| `folderMove` | `folderId`, `destination` (Microsoft/iCloud), `actionId` UUID |
| `folderDelete` | `folderId`, `actionId` UUID |
| `invitation` | `messageId` (Microsoft; Calendar access required) |
| `rsvp` | `messageId`, `response` (`accept`/`tentativelyAccept`/`decline`), provider `revision`, `confirmed:true`, `actionId` UUID |
| `saveDraft` | `draft`, `actionId` UUID |
| `review` | `draft` |
| `send` | one-use `reviewId`; never a replacement draft |

A draft is `{mode:'new'|'reply'|'replyAll'|'forward',to:[],cc:[],bcc:[],
subject,text,attachments:[]}` with optional `draftId`, `folderId`, and required
`messageId` for reply/forward. Optional `inReplyTo` preserves a validated original
Message-ID when editing an iCloud draft across folders.
Attachments are `{name,contentType,content}` where
`content` is base64. Maximum five attachments and 2 MiB decoded total, body
256 KiB. No filesystem paths or download URLs are accepted. `move` recognizes
provider folder IDs; iCloud/Gmail also recognize `ARCHIVE` and `TRASH`. Graph uses
`archive` and `deleteditems`.

Responses have `{source:'communication-mail',operation,...}`. Lists return
`{messages,nextCursor}`, folders `{folders,nextCursor}`, read `{message}`,
attachment `{attachment:{name,contentType,content}}`. Accounts include action-level
`capabilities` and a verified sender `address`, or an unavailable notice with no
enabled actions. A saved draft returns `{accepted:true,draftId,folderId?}`.
Send success means provider acceptance, never guaranteed delivery.

The server passes the shared PostgreSQL effects store to this service. Mail
mutations, including draft saves and message/folder changes, persist an action
before provider dispatch. Those writes use an `actionId`; owner-reviewed send
continues to use its one-use `reviewId`, and RSVP retains its action ID and
provider revision. Unknown outcomes stay locked and are never resent
automatically. Provider acceptance is not proof of mail delivery. See
[deferred external-effect boundaries](frost-effects-deferred.md) for the
unqualified paths and owner-resolution dependency.

Review returns the exact draft, verified `from`, `reviewId` and expiry. The UI
shows all recipients including Bcc, subject, complete text and attachment
metadata before a separate explicit send. Reviews are owner/account/credential
bound, expire after five minutes and are consumed **before** dispatch. No
mutation has an automatic retry. An unconfirmed write requires checking the
provider before another attempt. Process restart invalidates outstanding reviews.

`public/js/communication/mail.js` exports
`createMailView({document?,surface?,endpoint?,fetch?,request?,confirm?,storage?,now?,
downloadAttachment?})` returning `{element,start,stop,clear}`. Default transport
is the existing CSRF fetch to the page endpoint. `request(input,{signal})`
overrides transport completely: the Frost widget must inject its OpenClaw
transport to the **same** domain service and keep native human approval around
send. Exposing `review` then unrestricted `send` to an AI tool is not human
approval. No provider/token implementation should be duplicated in the widget.
`stop` aborts pending requests and clears loaded mail/drafts.
Load `public/ui/styles/communication-mail.css` for page and widget surfaces.

## Provider and content boundaries

- Gmail uses the Gmail HTTPS API and the hub's delegated Gmail modify/send
  scopes. Folder labels, 25-item pages, search, drafts, read state, moves and
  MIME sends are real provider operations. List metadata uses full bounded MIME
  responses so attachment indicators reflect real parts. Gmail has no oldest-first
  API sort; date-header sorting is local to loaded messages. Reply MIME includes
  original Message-ID/thread. Flags use Gmail stars; folder edits use labels.
  Deleting a label does not delete its messages. Renaming a label with nested
  children must be done in Gmail, and label moves are not offered.
- Graph uses delegated Mail.ReadWrite and Mail.Send (hub User.Read identifies
  the sender), fixed `/v1.0/me` routes, 25-item pages and bounded signed
  continuations. Both slash and equivalent OData folder-key continuation paths
  are accepted only for the same folder and collection. List selections omit
  the unsupported personal-mail `sensitivity` property. Search uses provider
  order; oldest-first is unavailable during search. Only file attachments, not
  reference/remote attachments, are downloaded.
- iCloud uses verified TLS to `imap.mail.me.com:993` and mandatory STARTTLS to
  `smtp.mail.me.com:587`, full email username and an app-specific password from
  the shared hub. Mailbox UID validity is checked before message operations.
  MIME source is limited to 8 MiB, search to mailboxes of at most 50,000 messages;
  larger items/folders require the provider application. Draft replacement may
  involve multiple provider writes; ambiguous outcomes must not be retried.

Reading preserves rich message formatting (headings, emphasis, lists, tables,
safe links and a small set of non-network text styles). Providers return a
plain-text quote plus optional server-sanitized `html`; Graph requests HTML only
for message reads, not draft write verification. Formatted messages render in a
sandboxed frame without scripts, forms, same-origin access or top navigation.
Its restrictive content policy blocks all resource loads, including external
images, stylesheets and tracking content. Links open only on user activation in
a separate, no-referrer context. Plain-text messages and reply/send review remain
text. Attachments are explicit octet-stream downloads, never inline execution.
No “load remote content” control or arbitrary-host credential fetch exists.

Toolbar and message actions use labelled icons with hover titles. Folder names
stay readable on single rows, with expandable in-place dropdowns for nested
folders rather than replacing the folder list. Graph children load on first
expansion; nested Gmail labels and iCloud mailbox paths retain their hierarchy.

Right-click a folder or use its hover/focus ellipsis for subfolder creation,
rename, supported moves, deletion, mark-all-read and empty-to-Trash. Folder color,
favorites, sibling ordering and unread/total count display are local presentation preferences.
Counts are shown only when the provider supplies them. Gmail system labels and
iCloud special-use folders cannot be renamed or deleted. Folder-wide message
actions collect at most 500 messages before any write, then report partial or
unconfirmed progress explicitly; emptying never permanently purges Trash.

The list has per-message and select-all-loaded checkboxes, Shift-range selection,
and top-level bulk Trash, Archive and Move actions. Confirmed mutations are removed
from the selection; an unconfirmed mutation stops the batch without automatic
retry. Status indicators use provider metadata for attachments, replies/forwards
where available, importance, drafts and meetings. Row-end pin, flag/star and Trash
icons are clickable. Pins affect loaded messages only and are local, not an
Outlook pin synchronization feature.

Mail list settings control default visible columns, widths, compact density,
date grouping and a side-by-side reading pane. The wide list is the default;
opening a message then uses an overlay. Column dividers support dragging and
Left/Right keys. These preferences, folder presentation and pins persist per
account in this browser (or only for the current view if storage is unavailable).
The selected account and each account's last folder, unread filter and date order
are also remembered locally. No message bodies are stored. Sender, subject, recipients and importance sort
loaded messages, with an explicit partial-results notice. Received follows
provider date order where supported and otherwise sorts loaded rows. Date groups
use browser-local calendar boundaries: Today, Yesterday, This week, Last week,
This month, Last month, Older, plus Future/Undated when needed. Groups collapse
independently; scrolling loads the next provider page, with a Load more fallback.

Microsoft meeting messages have an RSVP popover with event times, location,
current response and the default calendar's agenda for that browser-local day,
including overlapping events. Calendar must be enabled for the same connected
account. Invitation and agenda reads use Calendar authority, not Mail permissions
alone. Accept, Tentative and Decline require explicit confirmation, bind the
provider event revision, notify the organizer and verify response-state readback.
An ambiguous response is not retried. Gmail/iCloud inline RSVP is not exposed;
use their provider applications for meeting responses. Other calendars are not
included in the agenda/conflict preview.

## Operator prerequisites and validation

Configure the shared hub's direct OAuth applications and exact callback URLs;
explicitly reconnect and grant the chosen mail scopes. Microsoft must support
personal accounts. Gmail must grant Gmail modify/send. Enable iCloud Mail and
provide an app-specific password; ensure outbound IMAP/SMTP connectivity.
Do not copy legacy/native tokens into Athena. Native AI/widget access requires
the parent thin adapter and its human-approval/current-authority checks.

Runtime packages: pinned `imapflow@2.12.2`, `nodemailer@10.6.1`,
`mailparser@3.15.0`, `html-to-text@10.0.1`. The application manifest/lock and unit
runner must enroll those dependencies and `node tests/communication-mail.js`.
Focused tests are synthetic and never access provider accounts.
