# Frost outbound telephone calls

Calls is a companion inside Frost, not another runtime. Official
`@openclaw/voice-call` owns Twilio, realtime audio, call state, session
continuity, transcripts and requester reports in the **existing Gateway**.
`snfx-calls` only validates briefs, restricts outbound admission and projects
stock RPC/report data into the authenticated widget. No Twilio SDK, carrier
webhook or audio proxy runs in Athena.

The companion requires the private Athena effects bridge URL and bearer in
`effectsBaseUrl` and `effectsBearer` (or `ATHENA_EFFECTS_BASE_URL` and
`ATHENA_CALL_EFFECTS_BEARER` in the Gateway's private environment). Generate
the calls credential separately in Admin → Communication → Effect ledger and
scoped credentials; use the messaging credential only for the messaging
plugin. The general Communication bridge credential cannot access the ledger.
After upgrading, configure both scoped credentials before using their plugins;
there is no fallback to the old shared bearer. Without a
confirmed PostgreSQL attempt, it refuses to dial. A call retains its admission
lock until a terminal Twilio result is uniquely verified; unavailable,
nonterminal or incomplete provider evidence leaves the outcome unknown.
Never redial an unknown call. The native call UUID is not a Twilio Call SID.
Terminal reconciliation is independently requested by Athena through the
Gateway's administrator-scoped `snfx.calls.effectEvidence` method; the
Gateway looks up the retained native call UUID using stock `voicecall.status`,
requires an outbound Twilio `providerCallId`, and queries Twilio for that exact
Call SID using its own private configuration. It does not infer a SID from a
phone number and time. The calls-scoped bridge bearer cannot supply a terminal call
receipt. If the native UUID, scoped Gateway connection or provider evidence is
unavailable, the call stays locked. Startup does not automatically recover
attempting rows: an attempt may still be active in another process.

In administrator retained history, **Check Twilio evidence** explicitly reads
the exact outbound call's SID, status and provider duration. The retained
action, effects ledger and current native outbound call must agree on that
SID; current administrator read authority is rechecked throughout. The result
contains no provider credentials, phone numbers or raw provider payload. A
provider status does not establish what was said or whether the task succeeded,
and this single-call check cannot rule out other account calls.

The configured owner can inspect locked effects in the same Admin panel and
record a done or failed decision with a note. Owner access uses the existing
private `KEEPER_REVIEW_OWNER_USER_ID` account binding and current credential
version. The owner must first verify provider state and that execution has
stopped. The decision is stored with an audit record and never sends or retries
the effect. A later, separately requested call may release the old native
admission lock only after reading that matching manual decision from the ledger;
this does not redial the resolved call.

The `frost_call` and `nexus_call` model tools can prepare or inspect calls but cannot start them.
The widget's direct start uses the prepared call UUID as its action identity;
it is not a native model-tool invocation or an approval from a native question.
An authenticated administrator explicitly starts the reviewed revision; the
Gateway and effects ledger still enforce ownership and no automatic redial.
The target Voice Call owner is NEXUS; the authenticated Frost widget is the
only permitted outbound start. NEXUS-owned starts are held until report delivery
can be bound to the originating session generation. A brief prepared in a NEXUS child session is not
proven visible in the original Frost widget; prepare and review the widget's
own brief. NEXUS ownership and originating-session report delivery require
qualification on the selected stock runtime before production use.
The pinned stock runtime resolves the requester session generation at delivery,
not initiation, so even Frost-owned calls may deliver a report to a replacement
conversation. The widget's exact-generation checks do not prevent that stock
delivery risk. The Frost widget remains bound to its authenticated Frost
conversation and exact native session generation. Administrator retained history
includes legacy `frost-mind` records without changing their ownership; those
records are read-only in that view. An unavailable original session does not
authorize reading a replacement through the history view.
If the origin or call owner changes before dispatch, the reserved action remains
uncertain and must be reconciled, never automatically retried.

## Opt-in setup

Confirm the **existing** Gateway, Frost agent and selected services first.
Do not run the fresh installer on existing state. Source installations currently
pin OpenClaw **2026.12.5**. Check the installed Voice Call package's declared
minimum host/SDK version; have the operator qualify a compatible **stock**
release through the existing maintenance procedure, preserving sessions,
plugins, credentials and all configured models. App updates do not upgrade
OpenClaw. Do not force-install an incompatible plugin or fork core.

1. In your existing Twilio account, complete any trial verification and acquire
   a **voice-capable** number under Phone Numbers. Trial accounts restrict
   destinations; review caller ID, geographic permissions and call pricing.
   Complete the account's required **Primary Compliance Profile** in Trust Hub
   and wait for approval before expecting outbound access.
   Do not use the console password as a programmable API credential.
2. Obtain the account SID and API auth token from the Twilio Console. Put
   `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` in the
   Gateway's **private** environment file/secret manager, with access restricted
   to its operator. Pass that file to the existing Gateway service; do not
   attach secrets to source, Docker build contexts, Athena, browser or logs.
   Use OpenClaw SecretRefs for supported secret fields. `.env.example` lists
   the names only; it does not configure the Gateway.
3. Run in the existing Gateway's operator terminal:

   ```sh
   openclaw plugins install @openclaw/voice-call
   ```

   Install the repository's companion with
   `openclaw plugins install /trusted/source/integrations/openclaw/snfx-calls`,
   or use its read-only `/app/athena-plugins/snfx-calls` bundle on fresh
   installations. Preserve the existing `plugins.allow` and load paths; add
   `voice-call`, `snfx-calls` and the existing `openai` provider if needed.
   Grant `nexus_call` through NEXUS's effective tool policy and preserve
   Frost's widget access and existing delegation to NEXUS.
   Deny the general `voice_call` tool in global `tools.deny` to prevent any
   agent from bypassing this reviewed outbound lane; preserve all other tool
   rules. Realtime's bound `openclaw_end_call` remains independent of that
   general tool.
4. **Merge**, never replace, `config/frost-calls.patch.json` into the private
   OpenClaw configuration. Set its agent ID to **NEXUS** and review each
   per-number inbound route without widening the existing inbound policy or
   allowlist. Check global, provider and agent policies and plugin admission:
   an agent allowlist alone cannot override a denial. The offline native
   candidate generator can prepare the ownership and targeted tool changes
   for already-enabled plugins, but does not apply them or install dependencies.
   **Do not apply NEXUS ownership while report binding remains unqualified:**
   doing so holds outbound starts, including those from the Frost widget.
   Set the plugin's `responseModel` to an existing
   frontier model when the agent's general default is a local model. In the
   qualified stock plugin this setting also selects realtime agent-consult
   reasoning; it does not change the normal chat model. The selected OpenAI realtime provider uses its dedicated stock
   realtime model default; it does not send every spoken turn through Frost.
   Existing supported OpenAI provider credentials are preferred; if those
   cannot authorize realtime, supply a private `OPENAI_API_KEY` or supported
   provider SecretRef. A GitHub Copilot credential alone is not an OpenAI API
   credential. Do not enable streaming alongside realtime.

   For an existing **Azure OpenAI** deployment, use the same stock `openai`
   realtime provider with `realtime.providers.openai.azureEndpoint`,
   `azureDeployment`, `model` and a scoped `apiKey` SecretRef. A GA deployment
   uses `/openai/v1/realtime?model=DEPLOYMENT`; omit `azureApiVersion` unless
   deliberately using Azure's dated preview protocol. Use an Azure OpenAI key,
   not a Speech resource key or GitHub Copilot credential. GPT-Live/Codex OAuth
   is a different route and is not compatible with Azure endpoints.
5. Set your actual public HTTPS Voice Call URL (the documented
   `FROST_VOICE_PUBLIC_URL` placeholder is copied into `publicUrl`, not read
   automatically). Forward **only** `/voice/webhook` and
   `/voice/stream/realtime/` to port 3334 in the existing Gateway. The stream
   requires WebSocket upgrades and its dynamic token suffix. Keep the port
   private on the Compose network; do not publish the Gateway control plane
   or disable Athena authentication. For a same-host non-container deployment,
   change `serve.bind` to `127.0.0.1`. Use your existing TLS reverse proxy, or
   stock supported Tailscale exposure, not another application container.
6. Restrict `webhookSecurity.allowedHosts` to the actual public hostname.
   Keep `trustForwardingHeaders: false`; if forwarded identity is necessary,
   configure only the actual proxy IPs in `trustedProxyIPs` and strip client
   supplied forwarding headers at the proxy. Preserve the original public
   scheme, host, path, query and POST body for Twilio signature verification.
   Never set `skipSignatureVerification`. Secure URLs and signature checks
   are required for callbacks; outbound initiation is never a public endpoint.
7. In the Twilio number's Voice configuration, set **Voice webhook**, method
   **POST**, to `https://YOUR_VOICE_HOST/voice/webhook`. Set **Status Callback**,
   also **POST**, to `https://YOUR_VOICE_HOST/voice/webhook?type=status`,
   including the completed event. Outbound callbacks are set automatically
   by the stock plugin. Keep inbound allowlist empty and callbacks disabled
   unless incoming calls are separately authorized; stock realtime requires
   `inboundPolicy: "allowlist"`, not `"disabled"`.
8. Configure `snfx-calls.allowedNumbers` for initial explicitly approved
   destinations. Broad country `allowedPrefixes` are an operator choice, not
   an automatic default. Add premium/high-cost prefixes to `blockedPrefixes`
   and restrict Twilio geographic permissions separately. Default limits are
   one active call, five initiations/hour and ten minutes/call. Empty
   destination allowlists fail closed. Hold silence ends after two minutes;
   native consults pause that idle timer. Tune finite limits for expected IVRs.
9. Put `frost-calls.md` in the existing Frost workspace. The configuration
   patch already includes the call policy in `realtime.instructions`; preserve useful
   stock voice instructions. Do not load all private profile files into the
   realtime capsule (`agentContext.enabled` remains false). Authorized facts
   are supplied by the call brief; deeper context goes through agent consult.
   Instance names, representation names, callback details and private guidance
   stay in private profile/configuration or the reviewed request, never source.

The plugin supports `twilio.region: "ie1"` (Ireland) and `"au1"` as well as
its US1 default. **Prefer IE1 only if your selected stock version, Twilio number,
Media Streams routing and credentials are qualified for that region.**
Use credentials created in that region. A new global account does not imply IE1
capability. `TWILIO_REGION` is a documentation placeholder; set the plugin's
actual field explicitly. Do not silently migrate or force a region.

## Validation and one authorized smoke call

In the existing Gateway terminal:

```sh
openclaw voicecall setup
openclaw voicecall setup --json
openclaw voicecall smoke --to "+316XXXXXXXX"
```

Replace the masked destination with your own verified E.164 test number.
Inspect JSON `ok` and **every check** as well as exit status; `setup` does not
guarantee carrier reachability or realtime credentials. Smoke without `--yes`
is a dry run and must report no live call. Check Frost Calls connection status
and native realtime provider authentication before proceeding.

Only after configuration is complete and the operator **explicitly authorizes
one real test call**, run:

```sh
openclaw voicecall smoke --to "+316XXXXXXXX" --yes
```

The stock smoke default is a short **notify** call, not proof of a full-duplex
conversation. To validate realtime instead, use one explicitly approved
conversation-mode test (`--mode conversation`) with the documented smoke
options, check actual two-way speech, interruption, a substantive Frost consult,
clean hang-up and delivered transcript/report. Do not place both tests without
authorization. No implementation or automated regression test calls a carrier.

Twilio [error 20003](https://www.twilio.com/docs/api/errors/20003) means permission
denied, not necessarily an incorrect token. If its message says the primary
compliance profile is not approved, complete the account's KYC process in
[Trust Hub](https://www.twilio.com/docs/trust-hub); do not rotate otherwise valid
credentials or repeatedly initiate calls. Successful account/call-list reads
and valid webhook signatures do not establish permission to create calls.
Frost preserves the specific compliance refusal without exposing raw provider
messages, credentials or telephone numbers. Verify stock and carrier call state
before releasing an unconfirmed initiation, even when a refusal appears definite.

## Use and boundaries

Enable Calls in the existing Frost widget catalog and use a native **Agent**
conversation owned by configured Frost. Athena checks its existing administrator
authority, session authentication and CSRF protection; it derives native
identity server-side. The browser cannot choose another agent/session or see
provider credentials. Ordinary Chat, Agent, Code, local voice and model flows
are unchanged.

Natural-language requests are drafted into the **existing Frost composer**,
where the owning agent resolves the destination and consequential details.
`frost_call` prepares the typed brief but cannot start a call. The compact
review can be edited and started from the Calls widget by the user.
Follow-up calls prepare a new review; no failed, cancelled or completed call
is automatically redialed. A pre-call edit creates a new immutable brief.

The external companion's chat tool uses the SDK's caller-bound
`callGatewayTool` with required native run identity, preserving native admission
and cancellation. It does not use `api.runtime.gateway.request`, which stock
OpenClaw reserves for bundled or trusted official plugins. Widget RPC handlers
continue using authenticated-request dispatch; no trust allowlist or operator
scope is widened to enable chat calls.

Use **Choose from contacts** to load contacts from the existing consented
Communication accounts, search the loaded names/numbers/accounts and select a
specific phone number. Selection adds that destination to an Ask Frost draft or
fills the destination fields in a manual call brief; it never dials, grants
disclosure permission or expands the approved destination allowlist. Only
international numbers with an explicit country code are selectable; formatting
spaces, parentheses, dots and hyphens are removed without guessing a country.
Provider failures and incomplete pagination are shown explicitly. Contacts load
only on demand and are cleared when the widget stops.

Live state is stock Voice Call state. The waveform is a restrained **state**
visual, not an audio meter. Consult indication observes actual native call
turn hooks and never reveals reasoning, prompts or tool payloads. Transcript
lines come from stock final-speech batches (normally five seconds), not an
invented word stream. Mute/audio monitoring are not supported and no fake
controls are shown. Guidance uses stock `voicecall.steer`.

Stock requester reports remain in the authorized native session. The companion
extracts bounded structured details once using the **same owning Frost model**,
without authorizing tool work. Only actual report evidence supports a confirmed
reservation card; a completed carrier call alone does not. A calendar download
is offered only for explicitly confirmed timezone-aware start **and end** times.
It never writes a calendar or invents reservation duration.

Native plugin-state holds bounded immutable requests, dispatch references and
structured summaries, not a parallel call engine or transcript database.
Prepared requests and settled summaries expire after the private configured
`retentionDays` (seven by default); unresolved initiations and active call references
stay retained until the call settles or an operator reconciles it. Align this
with your existing privacy policy. Native call logs and
session transcripts retain their existing OpenClaw policies and access.
No raw recording is enabled. A missing/partial transcript, failed report or
interrupted summary stays visibly unavailable, not a fabricated success.

An initiation is reserved durably **before** the external RPC. A timeout,
restart or lost receipt leaves it **unknown**, never replayable. Inspect stock
`openclaw voicecall status --json` and Twilio call logs, end any remaining call,
then use the widget's explicit **Release verified initiation** control only
after confirming no carrier call remains. This releases admission, not a
booking confirmation, refund or automatic retry. Closing/minimizing Frost
stops presentation polling, **not** the native phone call.

Upstream references: [Voice Call](https://docs.openclaw.ai/plugins/voice-call),
[realtime and consult](https://docs.openclaw.ai/plugins/voice-call/realtime-and-streaming),
[Twilio regional APIs](https://www.twilio.com/docs/global-infrastructure/using-the-twilio-rest-api-in-a-non-us-region).

## Conversation quality and reporting

Use bidirectional Media Streams with realtime audio, not a speech-to-text/TTS
round trip for each utterance. Twilio sends raw mono 8 kHz mu-law audio; the
stock bridge owns framing, playback marks and clearing buffered speech on
interruption. Preserve its barge-in/VAD defaults until an explicitly authorized
two-way call provides evidence for tuning. Keep spoken replies short, state
the purpose early, and consult Frost for substantive work rather than every
greeting. Leave time for the callee to respond.

At the proxy, preserve HTTP/1.1 WebSocket Upgrade/Connection headers and the
tokenized media path, avoid response buffering, and use finite read/send
timeouts long enough for the call's silence/hold budget. Keep connect timeouts
short. Place the realtime service near the qualified Twilio media region, but
do not force IE1 with US1 credentials. Keep a finite call-duration cap, voicemail
policy and idle hang-up; consults pause the stock idle timer. Actual latency,
interruptions and intelligibility remain unverified until the authorized call.

After hang-up, stock OpenClaw delivers a requester report and transcript to the
owning Frost session. When Calls refreshes, the companion projects that evidence
through the same owning Frost agent into a bounded outcome card: completed,
unavailable, follow-up needed, failed or cancelled. Confirmed reservation details,
cancellation terms and references appear only when supplied in the report.
The widget provides recent history, expandable transcript and copy summary;
calendar export appears only with explicit start/end timestamps. A missing
report stays waiting/unavailable, never a successful booking. The Calls widget
must be included in the deployed Athena build and its companion plugin enabled
before this UI is available.

Twilio references: [Media Streams](https://www.twilio.com/docs/voice/media-streams)
and [WebSocket messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages).

## Optional Azure Speech backup for microphone STT

In **Admin > Voice & Listening**, set Azure Speech's resource key, region and
recognition locales, then select **Azure Speech** as the backup provider and
save integrations. This uses the existing encrypted database settings and does
not change primary STT, TTS, the selected voice, reasoning or call audio.
Blank/masked keys preserve the saved value; explicit removal also disables
environment-key fallback. Private `AZURE_SPEECH_KEY`/`AZURE_SPEECH_REGION` are
optional operator alternatives. The resource must support Fast Transcription
and use the S0 tier; no new Speech resource is created automatically.

Backup submits the recording once only when the primary service is unconfigured,
unreachable, rate-limited, times out or returns an invalid response. Valid silence,
disallowed language, invalid audio and client disconnects never trigger replay.
The primary gets 15 seconds only when backup is enabled, inside the unchanged
30-second overall deadline. Azure uses the remaining budget. Voice diagnostics
and the response identify the actual provider and fallback reason; Azure phrase
confidence is kept as provider evidence, never fabricated Whisper probabilities.
The existing language and transcript-retention rules still apply. Code-switched
Azure output with no single verified language is rejected when an allowed-language
list is configured. Athena stores no raw recording; Azure's account billing and
data-handling policies apply.

API: [Azure Fast Transcription](https://learn.microsoft.com/en-us/rest/api/speechtotext/transcriptions/transcribe?view=rest-speechtotext-2024-11-15).
