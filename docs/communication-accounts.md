# Personal Communication accounts

The hybrid office lane uses Athena for provider account configuration, encrypted
credentials and deterministic Calendar/Contacts/Mail/To Do execution. Frost AI
tools and widget interaction retain their OpenClaw admission and approval lane;
their thin adapter calls the **same Athena services**, not a second set of
credentials or provider clients. Direct pages do not require a separate native
provider account.

Enable the relevant modules and use **Admin → Integrations → Communication**.
Provider cards show selected services and connection state. Expand **Application
setup** for Google/Microsoft credentials, **Connect iCloud** for its app password,
or **Configure sign-in** for Apple website login. The standard **?** controls
contain setup guidance and provider-console links. Service selections still
require provider consent; a saved application or permission grant is not a
verified live connection.

For retained, opt-in historical search alongside these live services, see
[Communications corpus and historical retrieval](communication-corpus.md).
Connections are opt-in. **Reuse existing application registrations first**:
Admin identifies supported configuration sources and their precise missing
prerequisites. Existing OpenClaw accounts/tokens are neither copied nor modified.
Grant the selected services to the existing registration through Athena consent;
this is not a request to create another application/API key. No setup operation
sends mail or changes calendar/contact/task data.

Browser OAuth requires an exact trusted HTTPS `AUTH_ORIGIN` or
`CANONICAL_ORIGIN` (HTTP localhost is allowed for development). Without it,
Admin explains the missing prerequisite and browser consent is unavailable;
the application, Microsoft device consent and iCloud connections still work.
Request headers are never used to invent a callback origin.

## Module, pages and shared widgets

Install/enable **Communication** in Admin's Modules panel. Its authenticated
Site Editor section has a top menu for Reports, Calendar, To Do, Messaging,
Calls, Contacts and Email, rather than separate entries in the site's main menu.
Existing standalone workspace entries are grouped into Communication when
rendered; their saved labels and visibility are retained without rewriting content.
Site Content and Pages & Order also show only the Communication section.
Saving layout or content retains the legacy workspace settings behind its tabs;
deleting Communication removes those grouped settings with the section.
Workspaces load their provider data when opened; switching tabs keeps their
views and drafts mounted until sign-out or a content reload.
Calendar and To Do share their renderer, account selection
and persisted preferences with the corresponding Frost widgets. Full pages use
Athena directly; widget requests go through OpenClaw to those same services.
Navigator's Calendar proposals honor the selected supported provider, including
Apple, and disappear when the Communication capability is unavailable.

Disabling the module removes its sections/widgets and rejects its provider and
native-bridge APIs without disabling unrelated modules. Installed-module setup
remains available under **Integrations -> Communication**. Existing native To Do,
calling and messaging connections are kept separate from account consent and
are not silently rewritten.

Communication shows the existing two personal Nexus boards under their board
titles, without agent/domain grouping. The explicit retirement control removes
other Nexus boards and their active database publication/action/search history
transactionally; it refuses unresolved actions and preserves the personal rows
byte-for-byte. It does not erase external backups or upstream systems.

## OpenClaw bridge

The source installer includes `snfx-communication` disabled by default.
Generate its local bridge credential in Communication Admin, then configure the
plugin's `origin` with the exact HTTPS Athena origin and its `token` with the
one-time displayed value. This is a private local bridge credential, not another
provider application/API key. Keep it in private native configuration, never
source or diagnostics. Explicit rotation revokes the previous connection.
Native installation/reload uses the existing supported OpenClaw lifecycle; an
Athena app update does not independently replace or upgrade that runtime.

Widgets invoke `snfx.communication.request` for the supported shared services.
The optional `communication_read`, `communications_search` and
`communications_read` AI tools require explicit native plugin/tool-policy
activation and current trusted invocation authority; the last two are bounded
corpus search and exact-record retrieval. Creating/changing/sending records
requires human review in the shared UI; an AI-supplied confirmation does not
grant approval.
Ambiguous provider writes are not retried automatically.

## Database and security

The unified hub stores one AES-256-GCM encrypted envelope in the existing
`instance_settings` repository, scope `secrets`, key `communicationAccounts`,
using the existing `social/crypto` key mechanism. Keep the installation's
persistent `SESSION_SECRET`/encryption-key material and backups secure.
Plaintext tokens, app passwords and developer private keys must not be copied
into source, browser storage, OpenClaw configuration or diagnostic reports.

Account list responses contain only `id`, `provider`, `label` and service
`capabilities`. The separate administrator view exposes configuration presence,
never tokens/passwords. “Configured” is not a live health assertion. Disabling
or disconnecting an account blocks later service access; disconnect removes
Athena's credentials but does not revoke provider-side consent or delete data.
Revoke consent/app-specific passwords with the provider when desired.

## Google personal accounts

Reuse an existing **web application** OAuth client in your own Google Cloud
project; create one only when there is no compatible registration.
Enable Calendar API, People API and Gmail API for the services selected.
Register the exact HTTPS callback displayed in Admin:

`https://athena.example/api/admin/communication/accounts/oauth/google/callback`

Use a supported existing application reference when offered, or enter the
existing client ID/secret. There is no qualified automatic Google native-secret
export here; a missing reference is not permission to inspect native credential
files. Select supported services and connect. Authorization
requests use state, nonce, PKCE S256 and offline consent; refresh is singleflight.
Calendar requests `calendar`, Contacts requests `contacts`, and Mail requests
`gmail.modify` plus `gmail.send` scopes. Google consent/testing restrictions and
sensitive/restricted scope verification apply. Workspace (`hd`) identities are
rejected. Only services whose full requested service scopes were granted become
available; the domain adapter may impose narrower action capabilities. Existing
grants are included for incremental consent; Athena only enables selected
services. Additional service consent does not require another client ID/key.

## Microsoft personal accounts

Prefer **Reuse existing application**. Athena's existing Microsoft sign-in
client ID (`integrations.msClientId`) is discovered automatically. A supported
native To Do metadata adapter may additionally expose its existing client ID
without exposing/copying native tokens or secrets. These sources use personal
Microsoft device consent: enable personal accounts and public-client/device-code
flow in that same registration if not already enabled. No client secret or
redirect URI is required for this flow. Admin displays a short-lived user code;
open the fixed Microsoft verification URL, sign in personally, then explicitly
check consent completion. The provider device code stays in the server session.

If reusing an existing confidential **web** application instead, retain its
client ID/secret and add the exact callback shown in Admin:

`https://athena.example/api/admin/communication/accounts/oauth/microsoft/callback`

Select confidential web authorization and save the existing application/client
ID and secret **value**. Only create a registration if no existing one can
support the selected personal-account flow. The account connection
uses only `consumers` authorization/token endpoints and verifies the signed
personal-account tenant/issuer
`9188040d-6c67-4c5b-b112-36a304b66dad`; organization accounts are rejected.
Selected services request delegated `Calendars.ReadWrite`,
`Contacts.ReadWrite`, `Mail.ReadWrite` + `Mail.Send`, or `Tasks.ReadWrite`, plus
OIDC/offline consent. Reconnect after consent changes. Selecting another OAuth
application disables old app-bound accounts rather than reusing their tokens.
Selecting a public/device-code application pins its nonsecret client ID and flow
in Athena. Source attribution remains visible, but consent, direct service
operations and refresh do not consult native metadata. A native outage or
changed native registration cannot silently switch Athena to another client;
select a different application explicitly when desired.
Confidential authorization-code application secret references remain live:
changing/removing those sources invalidates pending consent and blocks
mismatched app-bound credentials. The hub never extracts native secrets.

## Apple iCloud personal accounts

This is **not Sign in with Apple**. Enable Apple Account two-factor
authentication. Reuse an existing app-specific password you already possess;
create one at `https://account.apple.com` only if no usable value is available.
Apple does not reveal previously issued passwords, and Athena does not extract
them from native secret files. Save the full Apple Account email and that
password in Admin; the same account credential serves Calendar/Contacts/Mail.
Never enter the primary Apple Account password. Select only
Calendar, Contacts and/or Email. An optional exact HTTPS iCloud address-book
collection can be configured; otherwise Contacts discovers it.

- Calendar: HTTPS CalDAV principal/home/calendar discovery and bounded event
  reads, including recurrence, exceptions, all-day dates and embedded
  timezones. Collection write privileges enable creation; saved event changes
  require a current strong ETag. Creation uses `If-None-Match: *`, update/delete
  use `If-Match`, and independent GET readback proves saved fields or absence.
  Recurring edits/deletes affect **only the selected occurrence**, preserving
  its series. There is no implicit series-wide edit. `RANGE=THISANDFUTURE`
  resources require an explicit series editor and remain noneditable here.
  Honor both calendar and event `canEdit`; weak/missing ETags must not expose
  event write controls. Ambiguous floating-timezone data and partial/error
  responses are rejected, not reported as an empty success. Unconfirmed writes
  are never retried automatically; inspect provider state before repeating one.
- Contacts: HTTPS CardDAV through the shared Contacts service, with its own
  verified action/precondition capabilities. XML numeric character references
  are decoded once before parsing embedded vCards, including encoded CRLF.
- Mail: the shared Mail service uses `imap.mail.me.com:993` with TLS and
  `smtp.mail.me.com:587` with required STARTTLS. SMTP uses the full iCloud Mail
  address. The Apple Account must actually have iCloud Mail enabled; arbitrary
  Apple Account addresses do not imply a mailbox.
- Modern Reminders/To Do, iMessage, FaceTime and Apple calling are **not**
  capabilities of this account connection.

Apple password resets revoke app-specific passwords. Replace the saved
app-specific password explicitly; blank password inputs preserve the current
one, while changing the account username requires a new password.

## Sign in with Apple for the Athena website

Configure separately in the grouped Admin panel. Reuse existing compatible
Apple Services ID/signing-key configuration when available; iCloud's
app-specific password cannot replace a website developer key. Apple Developer
membership and your own Sign in with Apple-enabled primary App ID, associated **Services
ID**, registered website domain and exact HTTPS return URL are prerequisites:

`https://athena.example/api/auth/apple/callback`

Supply Services ID, Team ID, Key ID and its P-256 `.p8` signing private key. The
key uses the existing encrypted integration secret field `applePrivateKey`;
it never belongs in the iCloud provider account or an OpenClaw plugin.
Client-secret JWTs are ES256, short-lived and scoped to Apple and that Services
ID. Authorization codes are exchanged server-side and ID tokens are verified
against Apple's JWKS, including signature, issuer, audience, expiry and nonce.

Sign in locally to an existing Athena account and use **Link Apple** with
current local credentials/MFA. Linking stores an explicit Apple subject →
existing Athena username binding in the existing integration settings, not a
new identity store. No email-based linking is performed, including for verified
private relay addresses. Unlinking/disabling Apple blocks Apple sessions via
the Apple session gate. Website sign-in grants no iCloud Calendar/Contacts/Mail
access.

The flow deliberately requests no email/name scopes and uses the authorization
code `query` response mode, preserving the existing SameSite=Lax session and
CSRF handling instead of weakening cookie policy for a cross-site form POST.

## Server integration contracts

- `lib/communicationAccounts.js`:
  `createCommunicationAccounts({repository, crypto, canonicalOrigin, fetchImpl?,
  now?, getSettings?, getReusableApplications?})`; `repository` is `createInstanceSettingsRepository(pool)` and `crypto`
  is the existing `{encrypt,decrypt,isEncrypted}` helper.
  `list()` is async; `withAccount(id, capability, callback)` validates
  enablement/consent and refreshes OAuth tokens before supplying server-only
  credentials. The callback may nest account rechecks; it does not hold a lock.
  Internal OAuth accounts contain `accessToken`, `accountType: "personal"` and,
  for Microsoft, verified `tenantId`. Apple credentials are
  `apple: {username,password,addressBookUrl?}`.
  `getSettings()` returns the current decrypted settings synchronously and
  enables built-in existing Microsoft client-ID discovery.
  Optional async `getReusableApplications(provider)` returns up to 20 supported
  source records `{sourceId,label,source,clientId,flow,clientSecret?,prerequisites?}`.
  `sourceId` is a stable lowercase identifier, `source` names the precise
  supported interface, and `flow` is `authorization-code` or Microsoft-only
  `device-code`. Selection pins device-code client IDs/flows locally, retaining
  `sourceId` only as attribution. No discovery callback is used by subsequent
  device consent, `withAccount` or refresh. Authorization-code sources retain
  live secret references without copying the source's secret. Never implement this
  hook by scraping native secrets or copying access/refresh tokens. A parent
  adapter can project configured personal/public client metadata from the
  supported admin `snfx.todo.get` response; no Google native-secret export is
  assumed. Discovery failures appear explicitly as unavailable/partial,
  independently of existing Athena Microsoft configuration.
- Mount `createAccountsRouter({accounts,requireAdmin,verifyCsrf,limiter,onError?})`
  at `/api/admin/communication/accounts`. Its GET is the sanitized Admin
  settings view; a separately authenticated GET `/api/communication/accounts`
  returns `accounts.list()` for pages/widgets. Apply module gates externally.
  PUT `/providers/:provider` accepts `{sourceId}` to select an existing
  reference or `{clientId,clientSecret?,flow?}` for existing manually supplied
  app configuration. POST `/oauth/:provider/start` accepts
  `{capabilities,accountId?}` and returns either `{url}` or
  `{device:{userCode,verificationUri,expiresAt,interval}}`. The device code stays
  server-side in the initiating admin session. POST `/oauth/:provider/poll`
  returns `{status:"pending",retryAfter}` or `{status:"complete"}`; it is
  administrator/CSRF/rate-limit guarded and clears completed/expired attempts.
- `lib/communicationAppleCalendar.js`:
  `createAppleCalendarClient({accounts,fetchImpl?,ical?,now?})` returns
  `{read,execute}` with `(accountId,input,{signal?,assertCurrent?})`.
  `read` remains compatible with `{operation:"calendars"}` or
  `{operation:"events",calendarId,start,end}` with a maximum 93-day UTC range.
  The result is `{source:"apple-calendar",operation,items,truncated}`.
  Calendar items include `id`, hashed `entityId`, `accountId`, `name`, `summary`,
  `canEdit`, `color`. Event items include hashed `id`, `uid`, `iCalUID`, `summary`, `description`,
  `location`, `start`/`end` (`{date}` or `{dateTime}`), `status`, and hashed
  `revision`, `canEdit`, optional `recurrenceId` and `mutationScope:"occurrence"`.
  `execute` additionally accepts `{operation:"event",calendarId,eventId}`,
  `{operation:"create",calendarId,event,confirmed:true}`,
  `{operation:"update",calendarId,eventId,revision,event,confirmed:true}`, and
  `{operation:"delete",calendarId,eventId,revision,confirmed:true}`.
  `event` contains `summary`, optional `description`/`location`, `start`/`end`.
  Results are `{source,operation,event,verified:true}` or
  `{source,operation,deleted:true,eventId,verified:true}`. Reads/detail do not
  claim mutation verification. Recurring mutation results also carry
  `mutationScope:"occurrence"`. Unknown/stale event selections require a
  fresh event list; their opaque IDs bind to a bounded 20-minute server-only
  resource map. `read` and `execute` also accept the parent `accountId` and
  `provider:"apple"` envelope fields, checking they match the selected account.
  Internal calendar IDs are discovered HTTPS iCloud collection
  URLs; the parent Calendar service can project opaque public IDs. Never
  accept arbitrary collection URLs without rediscovery.
  `createAppleCalendarAdapter({accounts,fetchImpl?,ical?,now?})` returns the
  direct parent callback `apple(account,input,signal)`, ready for
  `createCommunicationCalendarService({accounts,fetchImpl,apple})`.
  It maps collection results to `{calendars:[...],complete:true}` or
  `{events:[...],complete:true}`, rejects truncated reads, and passes verified
  detail/mutation results through.
- `lib/appleAuth.js` exports config/sanitization, `linkAppleIdentity`,
  `createAppleSessionGate({getSettings})`, and `createAppleAuthRouter({
  getSettings,users,verifyCsrf,limiter,establishSession,reauthenticate,saveLink,
  fetchImpl?,now?,onError?})`. Mount the auth router at `/api/auth/apple`, and the
  session gate after the existing session middleware. `establishSession` is
  the existing `establishAccountSession`; `reauthenticate` is the existing
  account-security service function. `saveLink({subject,username})` must
  persist `linkAppleIdentity(current.integrations,binding)` through the existing
  encrypted settings writer, refusing a subject already linked to another user.
- Mount `createAppleAuthAdminRouter({getSettings,saveSettings,requireAdmin,
  verifyCsrf,limiter})` at `/api/admin/communication/apple-auth`.
  `saveSettings(settings,req)` must use the existing settings persistence.
- `mountAccountsAdmin(host,{headers:async()=>headers,...})` is exported by
  `public/js/communication/accountsAdmin.js`; it includes `appleAdmin.js`.
  Optional overrides: `fetch`, `endpoint`, `appleAuthEndpoint`, `window`,
  `confirm`. `public/js/apple-auth.js` progressively enables
  `[data-apple-login]` buttons; load it after `authSession.js` on each login
  surface and provide `[data-apple-auth-error]` for errors.

Protocol dependencies are pinned by the parent app manifest:
`fast-xml-parser@5.12.1`, `ical.js@2.2.1`; Mail's separate adapter also requires
its pinned IMAP/SMTP/MIME dependencies. Run `node tests/apple-integration.js`
for synthetic in-memory checks; no test connects to a real provider.

References: [Apple app-specific passwords](https://support.apple.com/en-us/102654),
[iCloud Mail settings](https://support.apple.com/en-us/102525),
[Sign in with Apple authorization](https://developer.apple.com/documentation/signinwithapplerestapi/request-an-authorization-to-the-sign-in-with-apple-server.).
