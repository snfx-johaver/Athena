================================================================================
ATHENA OS — Project Documentation
================================================================================

OVERVIEW
--------
ATHENA OS (AI Tool-enabled Human-centric Network Architecture OS) is a
self-hosted platform with an administrator interface, AI voice assistant,
persistent Boards, infrastructure views, blog, social media scheduling and
media tools. A deployed instance owns its name, appearance, content and
integrations; the original SNFX/FROST installation is one configured instance.

Environment: Node.js on Alpine Linux (Docker), behind an operator-owned proxy.
Installation, signed updates and recovery: docs/athena-lifecycle.md.
Fresh full-stack build and AI-assisted setup: docs/full-stack-setup.md.
That guide covers selectable services, container/infrastructure prerequisites,
critical OpenClaw configuration and the native FROST.md workspace structure.
It is the new-deployment entry point; historical NAS examples below are not
portable installation defaults and must not supply another instance's values.
Platform/instance classification: docs/athena-instance-boundaries.md.
Stable snfx/Frost storage and API identifiers remain for compatibility.

Fresh --with-frost installations pull unchanged, digest-pinned official
OpenClaw; they do not build a patched native runtime. Athena's selected plugins
are separate read-only mounts, inventoried in native/bundle-manifest.json.
Browser/GitHub executables, account authorization and sandbox acceptance are
explicit prerequisites, not implied by an enabled tool or a running container.
Athena owns product/auth/settings/persistence; OpenClaw owns reasoning, native
sessions, tools, approvals and schedules. Independent services retain their
own lifecycle and source/version ownership (docs/full-stack-setup.md).

Frost shows an in-chat warning when a message cannot be saved. Keep a copy
before leaving that chat; failed saves are not automatically replayed.

Admin's Content & Layout section groups Site Content, Pages & Order, Blog Posts
and Layout & Theme. Layout & Theme owns theme selection, colors, visual feature
defaults, and 3D models/textures. Playback and microphone defaults live in
Administration > Sound & Music; editing them does not overwrite visual defaults.
Identity is the sole editor for the site name and tagline; Settings owns time preferences.
Each visual theme restores its own saved models, accent and visual defaults.
An unused theme starts with its catalogue preset. Switching does not change
identity, integrations, music or microphone preferences. Reload the site after
changing a theme or model so the 3D scene uses the newly saved selection.
Frost renders its original avatar shader into an explicit framebuffer, verifies
that output, then copies it to the canvas without changing its colors or glow.
If GPU output fails, the animated SVG retains the same proportions, luminous
crystal, orbital rings, soft particles and measured audio. Only the centre icon
and palette vary by theme; rendering failures include diagnostics.

DEVELOPER VALIDATION
--------------------
ATHENA OS distribution lifecycle: docs/athena-lifecycle.md. The opt-in installer
uses a separate generic Compose stack; existing deployments and .env stay intact.
Product version comes from package.json (current release numbering continues).
Host updates require a configured signed release source and separate host worker;
the web app never receives Docker access. No release source means unavailable.

Before a PR: npm run ci:fast (Node >=26.15.1).
The command has a shared 240-second execution budget, runs at most two independent
checks concurrently and reports each stage's duration. Deadline expiry fails
the gate and terminates its active process trees
(Windows cleanup has a separate five-second ceiling). PR/push jobs still have
a five-minute deadline, leaving one minute for setup and PR-only guards.
PR CI = obviously safe to merge: existing build/browser syntax and Docker
context guards, server/tool syntax compilation, scoped JavaScript correctness
lint, curated pure offline units, real PostgreSQL schema validation in PGlite,
and Secretlint's recommended credential rules over tracked/unignored text.
No bundler or TypeScript is configured; compilation here means syntax checking.
Lint checks duplicate arguments/keys/cases in non-browser JS; browser files use
the existing classic-script/ES-module parser, not an invented typecheck.
Offline release-version and release-workflow guards remain in the lint gate.
No application server, production endpoint, publishing or action execution
runs in PR CI. Tests in the fast allowlist reject network and child processes.
Fast units share 100 seconds, capped at 30 seconds per suite. The measured slow
media-processing, product-modules and navigator suites run only in the complete
test:unit graph; the CI controls verify that enrollment remains reachable.
For existing timing logs, pipe input to node scripts/aggregate-turn-timing.cjs.
It emits aggregate Markdown only; raw log lines, turn IDs and tool call IDs are
not written or printed. Missing timing fields and explicit timeout bounds remain
separate from completed-observation percentiles.
Talk recovery and failed-turn events report server-side send/abandon intervals;
unknown abandoned intervals are right-censored lower bounds, not completed
observations. Recovery uses an independent turn and cannot be joined to its
original Talk input. Delegation continuation-observation timing is an upper
bound from spawn acceptance to observed requester continuation, not child
execution or completion.
The report includes routing, model, tool, delegation and final-pass stages when
their timing fields are available; boundaries without emitted measurements stay
explicitly uninstrumented rather than receiving inferred durations.
Turn-stage category attribution uses the server route-stage category when present,
then turn metadata; MCP tool category is a fallback when turn category is unknown.
For mixed-category MCP turns without authoritative route or turn metadata, tool
groups retain each call's category while turn-level category coverage remains unknown.
`task_creation_to_adapter_metadata` is separate from the server
`request_to_route` timer.
Calendar fast-path events report per-request elapsed time and an enum-only cache
outcome (`hit`, `miss`, or `unavailable`); they do not include calendar queries,
accounts, event details, or cached result text. Talk sends its opaque timing turn
ID only to the same authenticated connection in `response.done`; use it privately
to correlate the cache event, routing event and server enqueue boundary. It is
not proof that the answer was received, rendered or played. The collector does not
print IDs. A cache miss can include a coalesced or unsuccessful refresh.
For MCP rows, `elapsedMs` and `budgetMs` describe only the first `callTool`
wrapper await and its effective timeout. The wrapper may reject by policy before
network transport. `status` reflects the final result after recovery/verification,
so it may describe a later stage than the measured interval.
Chat final-content writes and Talk text/audio response-done enqueue boundaries
are reported separately. Talk enqueue only means the server called WebSocket send
without a synchronous exception; legacy `talk_answer_delivered` events represent
the same boundary. Holding-to-native-result timing is Promise resolution, not proof that
the final answer reached the client. Older events may label that boundary
`delivered`; the collector treats those as Promise resolution only. Legacy
handoff acknowledgements are separate.
The browser-only `frost:delivery_timing` Talk event is not ingested by this log
collector and is excluded from its aggregates; server-side boundaries do not prove
client rendering or audio playback.
At the current Talk sender/recovery source revision, text-task recovery and failed
or cancelled Talk paths emit separate `talk_recovery_terminal` or
`talk_turn_failed` events rather than `talk_response_done_enqueued`; missing records
are therefore not evidence that a turn timed out or failed.
Fast CI runs the workflow/enrollment, offline-denial and deadline controls.
The complete test:ci-controls command (including duplicate lint/syntax/secrets
fixtures and cross-spawn contracts) stays enrolled in full Regression.
Main/manual Regression CI = npm test (the complete enrolled regression suite),
dependency audit, and site/security checks against disposable local PostgreSQL
and an application server. Existing mocked action/publishing contracts stay
there; real actions, publishing and live Scout/SNFX tests never run in CI.
There was no separate browser E2E runner; no E2E tool is added by this split.
Use the Regression workflow's Run workflow trigger for architecture changes.
release.yml requires the complete reusable Regression job to succeed before
promotion, retaining serialization, freshness and atomic-push guards.
Regression and Release check out the same exact event SHA. A failed, cancelled
or skipped required Regression cannot promote a release. Manual runs remain.
Schema validation applies both SQL migrations twice without network or disk
state, checking idempotence and required tables/columns. Optional pgvector
coverage remains outside the fast check (as with vanilla PostgreSQL CI).
The secrets scan skips binary files, not directories or newly added text.
It scans the working snapshot, not Git history; it is not dependency auditing.
Only known fake example.com/example.test BasicAuth fixtures are allowlisted.
ESLint's bulk suppression file records one pre-existing server.js duplicate
lifecycleProjection key from HUB; this CI-only change does not edit HUB code.
New duplicates beyond that baseline still fail. Do not regenerate the baseline
to make a new lint failure green.


================================================================================
TECHNOLOGY STACK
================================================================================

BACKEND
-------
- Runtime:          Node.js 24 (Alpine Linux in Docker)
- Framework:        Express.js 5.2.1
- Authentication:   bcrypt 6.0.0 (local passwords), Microsoft OIDC (OAuth/JWT)
- Sessions:         express-session 1.19.0
- Security:         helmet 8.1.0 (CSP, HSTS, clickjacking, XSS headers)
- Rate Limiting:    express-rate-limit 7.5.0 (HTTP) + custom WS throttle
- Compression:      compression 1.8.1 (gzip)
- WebSocket:        ws 8.20.1 (rate-limited, per-IP connection caps)

FRONTEND
--------
- 3D Graphics:      Three.js 0.170.0 (WebGL, GLTF/GLB loader, postprocessing)
- Animations:       GSAP 3.12.2 + ScrollTrigger
- Rich Text Editor: Quill.js 1.3.7
- QR Codes:         qrcode 1.5.4 (via tubeqr sub-app)

AI / MACHINE LEARNING
---------------------
- Wake Word:        ONNX Runtime Web (browser-side inference)
- Speech-to-Text:   Whisper (via LocalAI backend)
- Chat LLM:         Stock OpenClaw with operator-selected models/providers
- Site RAG:         Opt-in pgvector retrieval over blog posts, with visibility
                    filtering, citations, and exact model/dimension matching
- Text-to-Speech:   Coqui XTTS custom "frost" voice, health-first with Kokoro
                    fallback (see FROST VOICE TTS below)
- Training:         Python 3.9+, librosa, scikit-learn, openWakeWord

DATA / STORAGE
--------------
- Primary:          PostgreSQL (users, blog posts, social state and scheduler)
- Configuration:    JSON files (content.json, settings.json, social-settings.json)
- Job Queue:        BullMQ 5.77.6 (social publish pipeline)
- Message Broker:   Redis 7-alpine (BullMQ backing store)
- Data Access:      migrate/dal.js (PostgreSQL repositories; no JSON fallback)

DEPLOYMENT
----------
- Containerization: Docker Compose (multi-stage Dockerfile build)
- Healthchecks:     Node.js (/api/health) + Redis (redis-cli ping)
- Reverse Proxy:    Operator-selected HTTPS proxy (private instance configuration)


================================================================================
ARCHITECTURE
================================================================================

SERVER STARTUP SEQUENCE (server.js)
-----------------------------------
1. Load .env via dotenv
2. Load file-backed site configuration (content and settings)
3. Mount Express middleware (helmet, compression, sessions, CSRF)
4. Set up rate limiters (global, auth, upload, AI)
5. Mount all API routes
6. Initialize DAL (required PostgreSQL connection)
7. Initialize social module (PostgreSQL pool, migrations, WS handler, Redis)
8. Set up WebSocket rate limiting (per-IP message throttle, connection caps)
9. Serve static files from /public
10. Listen on PORT (default 3000)

MIDDLEWARE STACK
----------------
- helmet()            CSP headers, HSTS, clickjacking protection
- compression()       gzip/Brotli responses, excluding text/event-stream so SSE
                      frames reach clients without compressor buffering
- express.json()      JSON body parsing (5MB limit)
- express.urlencoded  Form data parsing (1MB limit)
- cookieParser()      Cookie parsing
- session()           Sessions: httpOnly, SameSite=lax, 8h maxAge
- CSRF tokens         Crypto-random tokens per session
- Request IDs         UUID per request (X-Request-Id header)
- Content-Type guard  Enforces application/json for /api/* mutations

RATE LIMITS
-----------
- Global HTTP:    1000 requests / 15 minutes per IP
- Auth:           10 attempts / 15 minutes per IP
- Uploads:        20 / 15 minutes per IP
- AI:             30 / 1 minute per IP
- WebSocket AI:   120 messages / minute per IP, max 5 concurrent connections
- WebSocket Social: 60 messages / minute per user


================================================================================
AUTHENTICATION
================================================================================

LOCAL (username + password)
---------------------------
- Password stored as a bcrypt hash in PostgreSQL admin_users
- Timing-attack mitigation: hash dummy password on username miss
- Session regenerated on login (prevent fixation)
- 8-hour session lifetime, 24-hour absolute timeout
- Password complexity enforced: uppercase, lowercase, number, special char

MFA, PASSKEYS AND RECOVERY (Administration > Users)
---------------------------
- Manage the signed-in local account using its current password. Microsoft
  account MFA/passkeys remain managed by Microsoft.
- Optional authenticator-app TOTP (six digits, 30 seconds) is required after the
  password when enabled. Setup must be confirmed before it takes effect.
- Optional WebAuthn passkeys provide passwordless sign-in with required device
  user verification (PIN/biometrics). Enter the local username, then choose
  "Sign in with a passkey". Password sign-in remains available, subject to MFA.
- Set AUTH_ORIGIN in private deployment configuration to the exact public HTTPS
  origin (no trailing slash); CANONICAL_ORIGIN is the fallback. localhost HTTP
  is permitted for development. Request Host headers never select the RP ID.
- Keep SESSION_SECRET persistent and back it up with the database: TOTP secrets
  are AES-256-GCM encrypted with a key derived from it. Changing or losing this
  secret requires recovery-key/passkey sign-in and MFA re-enrollment.
- A recovery key is shown once when enabling MFA or adding the first passkey.
  Store it offline with the password. It replaces the authenticator code at
  password sign-in, NOT the password itself, and works exactly once. Generate
  a replacement after use; regeneration invalidates the previous key.
- Security changes require the password and, when enabled, an MFA/recovery code
  or a passkey/MFA sign-in within five minutes. Password/MFA/passkey changes
  invalidate other browser sessions and existing access tokens.

ACCESS TOKENS AND COPILOT MCP (Administration > Users)
---------------------------
- Create named, expiring tokens (1-365 days) with separate boards:read,
  boards:write, knowledge:read and knowledge:write permissions. Write does not
  imply read. Read scopes include private deployment data; board writes can
  replace/publish content. Issue the smallest necessary permission set.
- The raw token is shown only once; only SHA-256 hashes are stored. View names,
  prefixes, expiry and last-use times, or revoke a token immediately in Users.
- Send Authorization: Bearer <token> to /api/access. HTTPS is required except
  for loopback development. Tokens cannot log into browser/Admin routes and
  never inherit existing Scout/OpenClaw runtime execution authority.
- HTTP endpoints: GET /boards (optional agent, limit), GET /boards/:slug,
  POST /boards, POST /knowledge/search, POST /knowledge/get,
  POST /knowledge/documents. All are relative to /api/access.
- Board publication JSON: {boardId, roleId, title, content, summary?,
  visibility?}. roleId must already be registered; visibility defaults private.
- Knowledge search JSON: {query, limit?}; get: {source_system, source_key}.
  source_system is scout, openclaw or access-token. Publish JSON:
  {source_key, title, content, trust_domain?}; trust_domain defaults private
  and may be work, private or shared. External writes always use access-token
  provenance and cannot impersonate/overwrite native publishers.
- In GitHub Copilot's MCP configuration, add a remote HTTP server at
  https://<your-host>/api/access/mcp with an Authorization: Bearer <token>
  header sourced from a secret input/environment variable. Do not commit it.
  Example .vscode/mcp.json (enter the token at the prompt):
  {"inputs":[{"type":"promptString","id":"athena-token","description":
  "ATHENA access token","password":true}],"servers":{"athena":{"type":"http",
  "url":"https://<your-host>/api/access/mcp","headers":{"Authorization":
  "Bearer ${input:athena-token}"}}}}
- MCP uses stateless Streamable HTTP. tools/list exposes only granted tools:
  boards_list, boards_get, boards_publish, knowledge_search, knowledge_get,
  knowledge_publish. Every tools/call rechecks the required scope. Revoke or
  expire the token to stop both HTTP and MCP access immediately. These tools
  handle data only; they do not execute board actions or grant shell access.

MICROSOFT OAUTH 2.0 (OIDC)
---------------------------
- Frontend acquires idToken via MSAL PKCE flow
- Backend verifies JWT signature using Microsoft's public OIDC keys (cached 1h)
- Validates: signature (RS256), expiry (exp), issuer (whitelist)
- Email must match configured ALLOWED_MS_EMAIL
- Session cookie: __snfx_sid (renamed to avoid fingerprinting)


================================================================================
DATA STORAGE
================================================================================

POSTGRESQL (primary for structured data)
-----------------------------------------
  Host: <operator-configured-host>
  Database: <operator-configured-database>
  User: <operator-configured-user>

  Tables (managed by social/db.js):
    social_users       User profiles (session_username, password_hash, role)
    social_accounts    OAuth tokens per platform (LinkedIn, Instagram)
    social_posts       Draft/scheduled/published social content
    publish_logs       Publish attempt audit trail
    blog_posts         Blog articles (PostgreSQL source of truth)
    embeddings         Permission-aware blog chunks for opt-in Frost retrieval

  Tables (managed by migrate/schema.sql):
    scheduled_jobs     Timed job execution queue
    content_revisions  Content change history
    migration_log      Migration execution audit trail

JSON FILES (data/) — configuration
----------------------------------------------
  content.json      Site sections: { hero: {...}, sections: [...] }
  settings.json     Global config (theme, integrations, models, infra links)

DATA ACCESS LAYER (migrate/dal.js)
----------------------------------
  - PostgreSQL is the source of truth for users and blog posts
  - Runtime user and post reads/writes use PostgreSQL only; there is no JSON
    fallback or dual-write mode

MIGRATION TOOLING (migrate/)
-----------------------------
  migrate/schema.sql   Idempotent PostgreSQL schema
  migrate/platform.js  Transactional schema-only lifecycle migration
  migrate/dal.js       PostgreSQL runtime repositories
  migrate/socialSchema.js  Canonical social DDL section reader

  Managed install and upgrade apply schema changes through the lifecycle;
  see docs/athena-lifecycle.md.

  Admin "Rebuild Site Knowledge" indexes up to 500 permission-aware sources:
  blog posts, site/Curator sections, Frost boards, Grid tabs, and approved
  Markdown documentation. Legacy rows without model, dimensions, and visibility
  metadata are deliberately excluded from retrieval until rebuilt.

CONTENT.JSON SCHEMA
-------------------
  {
    hero: {
      mainTitle: "...",      (HTML from Quill)
      title: "...",          (HTML from Quill)
      subtitle: "..."        (HTML from Quill)
    },
    sections: [
      {
        id: "about",         (URL-safe identifier)
        label: "About",      (display name)
        visible: true,       (show on public site)
        authOnly: false,     (only visible when logged in)
        sortOrder: 0,        (display order)
        template: "default", (rendering template)
        title: "...",        (HTML)
        body: "...",         (HTML from Quill editor)
        email: "...",        (contact section only)
        socials: [...]       (contact section only)
      }
    ]
  }

SETTINGS.JSON SCHEMA
--------------------
The site sections are named Boards (stored template key: command) and
Architecture (stored template key: architecture), and Media (stored template key:
kometa). Existing section IDs and links
are preserved; Frost remains the assistant's name.

  {
    siteName, siteTagline, theme, accentColor,
    mainModel (3D model filename),
    glowingEyes (boolean),
    defaults: { jellyfish, bubbles, snowflakes, coderain, music },
    gaId (Google Analytics),
    infraLinks: [{ name, url, icon }],
    integrations: {
      localaiUrl, localaiKey,
      searxngUrl,
      localaiChatModel, localaiWhisperModel,
      localaiTtsModel, localaiTtsVoice,
      localaiWakewordThreshold,
      msClientId, msAllowedEmail
    }
  }

Code Rain is a fourth, independent ambient toggle on the homepage and Admin.
It defaults off; each visitor's saved preference overrides the Admin default.
The shared WebGL renderer uses gently descending letters, numbers and symbols
with occasional code snippets in curved, layered cyan/blue/violet streams. It lowers
density on slow devices, pauses in hidden tabs, and renders
a still composition with reduced motion. Rendering uses one draw call, one static
115 KB seed buffer and one cached 1 MiB glyph atlas, with a 2560x1440 pixel budget.
There are no per-character DOM elements or per-frame texture/buffer uploads.
GPU resources are created lazily and freed when the effect is turned off.

REDIS (BullMQ job queue)
------------------------
  Host: redis:6379 (compose network alias only - NOT published to the host)
  Purpose: Async job processing for social media publishing
  Config: appendonly persistence, 128MB max, noeviction policy
  Note:   Redis runs with no password, so it must never be given a host port
          mapping. It is reachable only from other services on the compose
          network. Reaching it from the LAN would be unauthenticated access.
          The policy is noeviction, not allkeys-lru, on purpose: this Redis
          backs a job queue, so evicting a key under memory pressure would
          silently destroy a scheduled post. noeviction makes Redis refuse
          writes instead, which surfaces as a loud error rather than a post
          that never publishes.


================================================================================
FEATURES & COMPONENTS
================================================================================

A. ADMIN PANEL (public/admin/)
------------------------------
- Dashboard with stats (posts, pages, uptime, memory usage)
- Site Content editor (Quill WYSIWYG, per-section editing)
- Page Manager (visibility toggles, authOnly locks, sort order)
- Public sections start hidden until a valid content response applies saved
  visibility. Failed or malformed reads never invent visible fallback pages.
- Blog post management (create, edit, publish/draft, delete)
- Infrastructure links dashboard
- Integrations opens directly without a separate Connections navigation layer.
  Its tabs group AI & Knowledge, Voice & Listening, Media, Tools & Network,
  Social Accounts, Analytics, and Database & Services. PostgreSQL and Redis
  belong to Database & Services; embeddings belong to AI & Knowledge; LinkedIn
  and Instagram credentials belong to Social Accounts; Google belongs to
  Analytics. Existing field IDs, masked secrets, storage and save APIs remain
  unchanged. Service settings, database/social settings and reporting access
  retain explicitly labelled separate save controls.
- Switching categories preserves unsaved fields without re-fetching settings.
  Database/social saves stay disabled after failed or invalid reads; explicit
  reload warns before discarding edits. Existing #database and
  #integrations/identity links resolve to the corresponding new categories.
- Credential management (change password, OAuth config)
- Font selection: 16 curated fonts (6 system + 10 Google Fonts)

B. FROST AI ASSISTANT (public/js/frost/)
-----------------------------------------
Browser-side voice pipeline with custom wake word detection.

Files:
  config.js             Dynamic config from /api/ai/config
  Frost.js              UI controller & state management
  VoiceController.js    Audio recording, WebSocket streaming, TTS playback
  WakeWordDetector.js   ONNX-based wake word inference
  wake-word-processor.js AudioWorklet for real-time audio chunking

Widget layout:
Open Widgets to select a maximum of one to six columns independently
for the left and right sides. Columns, positions, minimized and removed states
are saved together to your signed-in account in PostgreSQL. Clearing the browser
cache or signing in on another device restores the account layout.
At 2000 CSS pixels wide each side can use two columns; at 3000 it can use three,
at 3600 four, at 4200 five, and at 4800 six.
Below 2000 each side uses one; at 900 and below chat comes first and rails stack,
and phones use the full-width scrolling layout with touch-sized controls.
Each column is an independent stack: drop a widget above/below another widget
or into empty column space without shifting widgets in other columns. Placement
menus in Widgets also let keyboard/touch users choose any side and column.
Arrow buttons reorder vertically and move across columns at an edge.
Smaller layouts combine columns without rewriting their saved positions; they
return to their assigned columns when space allows. Removed widgets keep their
column and position when re-added. Existing flat layouts migrate automatically.
Browser-only preferences migrate only when the account has no saved layout;
the original copy is kept until the server confirms a save. Account-scoped local
copies provide offline recovery. Widgets shows loading/saving/saved/error status
and retry controls. A newer layout from another tab or device produces a conflict
instead of being overwritten; Reload saved layout archives the rejected local
copy and restores the account version. Editing is gated during initial restore.
Old Microsoft sessions need a fresh sign-in to establish a verified stable
identity. Legacy password sessions with email-shaped usernames also require
sign-in again; ambiguous identities are never guessed.

OpenClaw Markdown widget:
Browse configured agent workspaces, including skills and memory folders.
Double-click a Markdown file (or press Enter) to open a movable, resizable
editor above widgets and chat. Save or Ctrl/Cmd+S writes through OpenClaw's
native revision-checked file API; concurrent edits are never overwritten.
Reload/close warns about unsaved changes. Files remain inside the selected
agent workspace, require sign-in and native OpenClaw mode, and are limited
to 512 KiB. No shell command or model turn is used to browse, read or save.
Enable the widget in Admin if it was not included in an existing availability
selection, then add OpenClaw Markdown from the Frost Widgets catalogue.

Network fits its content by default; manually resized cards keep their saved size.
Network and Frost Awareness use larger, animated decorative particles.
Pause, Eco and reduced-motion preferences still control visual motion.
Retained routing connection guides start collapsed with a short explanation.

Unified Spotify music widget:
Now-playing cards show available album covers, artist/album details and a
subtle playing indicator. Compact icon buttons retain accessible labels and
tooltips; motion pauses with widget updates and respects reduced motion.
One player provides room selection, play/pause, previous/next, volume and
Sonos mute. Volume applies when the slider changes; no separate button.
Personal playlists load by default; saved albums have their own browse tab.
The library starts collapsed; expand it with + while playback controls stay visible.
Search runs only when submitted, for tracks, albums, playlists and podcasts.
Play a result on a selected Spotify Connect device or a configured Sonos LAN
speaker. Connect devices must be available to the authorized Spotify account;
configured Google Cast receivers can launch Spotify natively using separate
private streaming authorization. Transfer resumes Connect playback; transfers
involving Sonos move the current Spotify track, not its queue/position, and
pause the source after target confirmation. TV and line-in cannot be moved.
The detach button beside minimize/close moves the widget above the chat.
Drag its heading, resize its corner, or use Alt+arrows to move and
Alt+Shift+arrows to resize. Reattach restores its saved rail/column/order.
Detached geometry and minimized/closed state remain account-owned.
Native snfx-media executes the installed sonos/spogo skills directly, using
existing persistent Spotify OAuth; no Home Assistant, model turn or Docker
socket is used by widget controls. Native AI music_control uses the same path.
Configure speakers, castDevices and defaultSpeakerId privately in OpenClaw's snfx-media
plugin settings; reusable source has no room addresses or account credentials.
Existing Admin widget availability selections must enable Spotify.
See integrations/openclaw/README.md for native plugin and Cast setup.

Agent widgets:
Frost's split-agent board view places Work and Private in equal-width adjacent
panes when the panel has at least 616px available. Narrower panels stack them in
Work-then-Private order. Filtering, explicit empty states and board routing stay
separate for each agent identity.
Board details separate Executive View, Current Report and See Previous. Dated
report headings delimit runs; dated employee subheadings stay inside their run.
Appointment-shaped H4 labels provide person tabs in Current and Previous, with
the full board's people retained in both views even when a refresh omits someone.
An absent person's tab explains that no notes exist in the selected report; older
notes remain in Previous, never relabelled as current. All people & shared and
Shared context remain available. Shared pre-person context stays
visible when choosing a person; unknown headings remain available through All or
Shared. Selection is independent per view and resets on board/account changes.
When supplied, metadata.report_people is the producer-owned roster (name plus
employee/vendor role). Current keeps every roster member visible, including those
never mentioned in a report; vendors are labelled separately. Previous also keeps
historical non-roster people labelled historical. Without a roster, source labels
across the full board provide stable tabs. No private team names are hardcoded.
Unstructured boards
remain complete documents. Arrow keys, Home and End switch these nested tabs.
Frost status indicators share one accessible vocabulary across overview tiles,
boards, report status tokens, action receipts and widgets: blue/check = OK,
yellow/exclamation = issue, red/cross = critical. Unknown uses a grey question mark;
pending/running and snapshot freshness stay neutral rather than implying health.
Explicit legacy green/amber tokens and leading status emoji use the same dots,
with meaningful labels rather than color names; prose, headings, links and code
do not acquire inferred health labels. Soft pulses stop after 4.4 seconds and are
disabled with reduced motion.
Executive priorities require a producer synopsis, not an automatic bullet-count
summary. Numeric label/value observations and explicitly headed metric tables can
appear as metrics; source, dashboard and date metadata remain in Current Report
rather than becoming performance cards.
Curator Overview grows with its service cards and uses normal document scrolling;
editor, activity-log and galaxy views retain their bounded working areas. Mobile
Curator tabs still scroll horizontally.
The catalogue includes separate cards for all 13 seeded agent identities, including
Work/Life variants. Existing administrator availability lists remain authoritative:
enable new cards in Admin > Widgets, then add or arrange them in Frost > Widgets.
Placement, removal and minimization use the same account-backed layout as other cards.
Each card's small arrow icon opens that exact agent's board, resolving Work/Life
members through the existing role view. It has a labelled, keyboard-accessible target.
Curator and Grid use that same arrow without duplicate text buttons. Short metric
labels and values share one row; longer readings and briefings retain wrapping.
The browser-task launcher is a labelled 44px icon button with a brief soft animation,
not a full-width text action. Reduced motion disables its animation.
Browser snapshots include at most 80 visible interactive controls, prioritizing
visible dialogs. Consequential clicks still require approval; references retain
the observed DOM node so page reordering cannot redirect an approved action.
The isolated worker's BROWSER_LLM_BASE_URL and BROWSER_LLM_MODEL select its own
OpenAI-compatible local planner, independently of native agent routing.
The endpoint is an origin without /v1; an unset endpoint inherits LLAMA_BASE_URL.
Only the dedicated BROWSER_LLM_API_KEY is sent; an empty key omits authentication.
Each request requires loopback/private addressing and rejects redirects. Planning uses the
existing non-thinking request profile with a 1024-token output budget.
Planner calls retain their 45-second bound, stop aborts in-flight planning, and
responses must contain exactly one supported browser tool call, never prose-only
success. Changing planners does not change website action approvals.
Cards reuse the Command menu's role portraits, cropped to the character; uploaded
agent portraits from the authenticated board catalogue take precedence. Compact
headers keep portraits, names and reorder/minimize controls on one row. Cards use
8px outer padding and small footer links with full 44px touch targets.
Icon tiles retain full accessible readings and partial/unavailable explanations.
Reading changes animate once for 450ms (disabled for reduced motion); no decorative
heartbeat implies agent health. Life cards also show exact-agent Gateway session
counts when the existing authenticated status projection supplies them.
Curator reads authenticated Plex/Radarr/Sonarr/Seerr projections; SABnzbd speed comes
from the existing Home Assistant badge, not a new download-service credential.
Grid counts actual architecture components, separating probed health from live-only
evidence, degraded/offline and unknown/stale readings. It never infers health from
missing logs. Its problem buttons focus the existing 3D map; unknown IDs fail visibly.
Other cards show their own published briefings and recent owner-scoped tasks, with
home/security or repository metrics where connected. No mail, calendar or memory
connector is implied. Task summaries cover the latest 100 returned tasks, not totals.
Sources refresh independently every 45 seconds while visible, stop when Frost closes,
and clear on account changes. Failed reads show unavailable rather than retained zeros.

Weather widget:
The Daily / Hourly switch chooses five daily forecasts or the next five hourly
forecasts. Hour labels use the configured weather location's time zone, not the
browser's. Hourly tiles show temperature, condition and rain probability.
The selected view stays active during refreshes; reopening the page defaults to
Daily. Missing hourly data is explicitly unavailable and does not hide daily data.

Home Assistant widget:
The compact badges mirror the dashboard's exact entities, MDI icons, conditions
and links where exposed by MCP. It does not guess group counts or substitute
speed-test downloads for SABnzbd. The supplied tomorrow-birthday condition
intentionally follows today's birthday state. Fire/water alerts link to Security; birthdays to People; Aurora
to Weather where the supplied YAML omitted a navigation action.

The existing Admin MCP hub supplies exact entity readings; no second HA token
store or direct browser-to-HA connection is needed. The optional Home Assistant
URL in Admin > Widgets supplies dashboard links; without it links stay disabled.
The user-restricted Admin badge stays hidden because MCP does not establish the
current viewer's HA identity. No raw entity attributes are sent to the browser.

The authenticated HA aggregate refreshes five seconds after each completed read
while Frost is visible. It has no 45-second value cache; concurrent reads share
only in-flight work. "Auto-refresh" and a timestamp distinguish these snapshots
from push-live events, which the existing MCP catalogue does not expose. Failed
reads clear old values. Lights shows the reported on/off state of light.all_lights,
and Unavailable for a missing, malformed, unknown or unavailable reading. Unsupported
light/door/window counts are omitted from the status sentence. MCP does not expose
HA template expansion, and membership alone cannot establish its group semantics.
The time-based greeting is hidden because MCP does not supply HA's time zone.
Entity pictures are not fetched directly from HA; the Aurora badge uses its
specified MDI icon. Individual reads are not an atomic HA state snapshot.

Wake Word Pipeline:
  1. Audio Capture: 16kHz mono via AudioWorklet (80ms chunks)
  2. Mel-Spectrogram: melspectrogram.onnx -> 32 mel bands
  3. Embedding: embedding_model.onnx -> contextual embeddings
  4. Classification: frost.onnx -> detection score (0-1)
  5. Threshold: trigger on score > 0.85 (configurable)
  6. Cooldown: 2000ms between detections

Voice Modes:
  - Real-time (WebSocket): stream audio -> Whisper -> LLM -> TTS
  - HTTP fallback: POST /api/ai/transcribe, /chat, /tts
  Admin's Allowed speech languages field restricts detected transcription
  languages (for example, en, nl). Empty retains multilingual detection.
  Restricted transcripts without language evidence are rejected, including
  streaming frames; the authoritative batch path remains available.

FROST VOICE TTS — health-first provider selection
  The voices "frost" and "frost_clean" are custom XTTS speakers and exist only
  on Coqui XTTS (:10024). /api/ai/tts used to POST to it unconditionally: if
  XTTS was down or unloaded the request returned 502 and the user got silence,
  while Kokoro (:10021) sat healthy alongside it.

  It now probes XTTS first and degrades instead of failing:

    frost / frost_clean  ->  probe XTTS  ->  healthy   -> XTTS   (WAV)
                                         ->  unhealthy -> Kokoro (MP3)
    any other voice      ->  unchanged, existing LocalAI routing

  The probe is GET <coquiTtsUrl>/speakers, NOT /health. xtts-api-server has no
  /health route and answers 404 there; that 404 is normal, not a fault. Probing
  it would mark XTTS dead on every request and route every Frost utterance to
  Kokoro permanently — while still returning 200. That is a degradation that
  looks exactly like success, so tests/tts-provider-health.js pins the probe
  path both mechanically and against a fake XTTS that reproduces the 404.

  The result is cached for 5s (so one probe covers a conversational turn rather
  than one per utterance) with a 1.5s timeout (/speakers answers from memory;
  only synthesis is slow to cold-start).

  Every response says which provider spoke, so a substitution never has to be
  diagnosed by ear:
    X-TTS-Provider: xtts | kokoro | localai | openai
    X-TTS-Fallback: <reason>     (present only when degraded)

  Config: FROST_ENABLED (default ON — set false to take XTTS out of the path
  entirely, probe included), KOKORO_TTS_URL, TTS_FALLBACK_VOICE. See
  .env.example. FROST_ENABLED is unrelated to FROST_INGEST_TOKEN, which guards
  the Frost board ingest API and has nothing to do with speech.

C. TinyTubeQR — Video, QR & Short Links (apps/tubeqr/)
----------------------------------------------
- Requires authentication (behind requireAuth middleware)
- Download YouTube videos (audio MP3 or video MP4)
- Quality selection (360p - 2160p, or best)
- FFmpeg post-processing (H.264 + AAC for compatibility)
- QR code generation for arbitrary URLs
- Progress tracking via SSE or polling
- Third tab: Tiny URL, moved from Admin, creates and manages short links
  (generate slug, copy, edit destination, enable/disable, delete and usage).
  Inventory and writes remain authenticated through /api/admin/shortlinks;
  only the redirects themselves are public. Existing /tubeqr paths stay stable.

Page (NO auth -- this is deliberate, and pinned by tests/apps-page-routes.js):
  GET  /apps/tubeqr                        The TinyTubeQR interface
  GET  /apps/tubeqr/                       Same registration; express's default
                                           non-strict routing matches both forms
  Served by an EXPLICIT route, because express.static is mounted with
  index:false and therefore does no directory-index resolution anywhere under
  public/. Before that route existed the page 404d unless you typed
  /apps/tubeqr/index.html yourself. Do not "simplify" this by setting
  index:true: that changes resolution for every directory under public/, and
  tests/soft-404.js mirrors the current options deliberately.

  The page being anonymous is not an oversight in the API's guard -- the API
  below is a different path and stays guarded.

Endpoints (all require auth):
  POST /tubeqr/api/video/info              Get video metadata
  POST /tubeqr/api/video/download/start    Start download job
  GET  /tubeqr/api/video/download/progress/:id  SSE progress
  GET  /tubeqr/api/video/download/status/:id    JSON poll
  GET  /tubeqr/api/video/download/file/:id      Serve file
  POST /tubeqr/api/qr/generate             Generate QR code

D. SOCIAL SCHEDULER & INSIGHTS (social/)
-----------------------------
- Schedule posts to LinkedIn, Instagram, Facebook
- OAuth credential management per provider (encrypted at rest)
- BullMQ queue: concurrency 3, exponential backoff, 5 retries
- Account-scoped real-time status via WebSocket (/social/ws) — rate-limited
- PostgreSQL persistence for posts, accounts, publish history
- The calendar/account overview uses a scheduler-specific panel class, not
  the generic social-sidebar sharing-widget class hidden by social filters.
- Social's top navigation preserves Scheduling and adds Social Insights with
  Overview, LinkedIn, Website and Articles views; 7/28/90 complete-day periods,
  previous-period comparisons, daily/cumulative graphs, acquisition, devices,
  locations, visit timing and filterable/sortable page/article tables.
- Report access: Admin > Integrations > Analytics > Google Analytics. For the existing GA4
  property, enable Google Analytics Data API in Google Cloud, create a service
  account, grant its email Viewer access in GA4 Property Access Management, and
  enter the numeric Property ID plus JSON key. This is separate from the G-
  measurement ID that already collects traffic. Saving verifies access through
  the reports; unavailable access never becomes invented zero-valued activity.
  Keys are encrypted with the existing social settings key in
  data/social-settings.json, never returned by either settings API. Blank keeps
  the key; Remove Report Key deletes it without disabling tracking. Report
  fields save separately from the measurement ID and other integrations.
  Field help supports hover, keyboard and touch, with provider setup locations.
- Admin > Integrations > Social Accounts has one LinkedIn - Posting & Insights
  section: credentials, profile access and analytics permission share Save
  connection. Connect LinkedIn saves those same fields before consent; database
  saves cannot overwrite them. Match Profile access to the app's Auth scopes:
  OpenID Connect (default) uses openid/profile and /v2/userinfo; Community
  Management uses r_basicprofile and /v2/me. Both request w_member_social.
  Register /social/api/oauth/linkedin/callback on the same origin as Athena.
  Analytics is opt-in: enable it only when that same app is approved for
  r_member_postAnalytics, then reconnect. One token serves posting and Insights.
  Saving credentials alone does not replace the current token or renew expiry.
  Posting, schedule warnings, status and Insights select the latest updated
  account (ID breaks ties), including when a new app creates a new member ID.
  Shared LinkedIn connection is opt-in: saving it pins the current login's
  selected account for all authenticated site users. Status, account lists,
  Insights and publishing (including existing schedules) use that exact row,
  never another owner's fallback. Reconnecting replaces the shared selection;
  disabling sharing restores per-login selection. Tokens are not copied,
  Instagram remains per-login, and posts/publishing counts remain owner-scoped.
  Reporting uses the
  202610 memberCreatorPostAnalytics API for the selected LinkedIn account.
  Rest.li date-range record delimiters remain literal, not form-encoded.
  Aggregate member totals cover all their posts, not just SNFX publications;
  absent metric values stay unavailable, not zero. Invalid requests surface as
  report errors; an entirely empty report is no-data, not ready. No network
  split is exposed.
  Individual upstream HTTP 5xx metric failures retain confirmed results with a
  partial status and per-metric warnings, without retries or invented values.
  Entirely failed reports remain errors; authorization, invalid requests and
  malformed responses still fail the source. Partial reports use error backoff.
- GA4 uses its property timezone; LinkedIn uses UTC. Totals for unique visitors
  and reach come from provider aggregates, never sums of daily unique counts.
  Separate audiences are not combined. Rankings show at most 100 returned rows;
  sampling, privacy thresholds and row limits are surfaced. Reporting is cached
  for five minutes per owner/period with 30-second error backoff and bounded
  upstream requests. Publishing counts are explicitly not engagement.
- Historical per-article data exists only if previously recorded. New public
  reader opens emit GA4 virtual page views at /blog/<article-id>. A
  blog_article_read event requires 30 visible seconds plus reaching half the
  reader; it counts once per opening and excludes hidden time. It is an engaged
  read signal, not proof someone read every word. No new visitor database,
  identifiers or independent tracking store is introduced.
- Offline provider/visual/instrumentation fixtures and isolated real-router
  regression: npm run test:insights (enrolled in test:unit). Browser fixtures
  are synthetic and never exposed as production analytics.

Module files:
  social/index.js          Init & exports
  social/router.js         API endpoints (auth-gated)
  social/db.js             PostgreSQL pool & migrations
  social/queue.js          BullMQ job worker (concurrency: 3)
  social/ws.js             WebSocket handler (canonical user targeting, rate-limited)
  social/crypto.js         OAuth token encryption at rest
  social/providers/        Platform-specific API integrations

E. BLOG SYSTEM
--------------
- PostgreSQL only. blog_posts is the sole store: migrate/dal.js `posts` issues
  SQL directly with no JSON fallback branch. The dual-write path and its
  DAL_DUAL_WRITE / DAL_PREFER_PG switches were removed in 1.1.0; the runtime
  does not read data/posts.json.
- Draft/publish toggle
- Quill WYSIWYG editing (100KB content limit)
- LinkedIn URL validation for cross-posting
- Public listing on homepage
- Inline image gallery in the reader. Stored as metadata.gallery, an ordered
  [{src, caption}] validated by lib/postGallery.js. Purely additive and
  site-only: `content` stays plain text, and the LinkedIn cross-post path never
  reads the gallery, so an illustrated post produces byte-identical LinkedIn
  output to an unillustrated one. Blog CARDS show the cover image only.

  GET /api/posts RESPONSE SHAPE. The API does NOT expose the metadata jsonb
  column. dal.mapPostRow FLATTENS it, so a list entry is exactly:

    id, title, content, excerpt, date, image, gallery, linkedInUrl,
    position, published

  There is no `metadata` object and no `slug`. Probing `post.metadata.gallery`
  therefore returns undefined on a post whose gallery is perfectly intact --
  which reads exactly like data loss and has already caused one false alarm.
  Read `post.gallery`.

F. 3D SCENE (public/js/scene.js)
---------------------------------------------
- Three.js WebGL renderer with post-processing
- Custom shaders: ChromaticAberration, UnrealBloom
- GLB/GLTF model loading (arctic fox mascot)
- Mobile detection: reduced pixel ratio & geometry LOD
- Responsive camera

G. CURATOR (authOnly section, internal template key "kometa")
------------------------------------------------
Replaces the standalone `kometa-web` container, which ran on NAS port 8008 with
no authentication of any kind. Ten tabs, all behind requireAuth:

  Overview  Executive inventory, request-state and file-quality graphics,
            sampled attention summary and nine source-readiness tiles. Uses
            bounded Media Pulse reads, not a second board or invented trends.
            Null, partial and stale readings stay explicit. Files/requests
            are not playback guarantees. Kometa run/syntax evidence remains.
  Operations Radarr/Sonarr acquisition, Seerr requests, SABnzbd queue/history,
            Bazarr subtitle backlogs, Profilarr databases/linked apps and
            Prowlarr indexer enablement/backoff. Confirmed exact-item controls
            reuse the Media Pulse controller and existing authenticated APIs.
            Queue/history/import-list samples and units are labelled.
  People    Edit the Favourite Actors / Favourite Directors lists. Each list is
            mirrored into two YAML blocks on save — the favourites go into
            "<Kind>" include AND into "Top <Kind>" exclude, so the generic Top
            collection does not duplicate the per-person collections. Losing
            that mirroring silently produces duplicate Plex collections.
            An explicit Plex coverage check adds measured movie plus TV-series
            counts for actors and TV-episode counts for directors; failed
            library reads stay unavailable/partial. Bounded TMDb person search
            compares movie credits with Plex, Radarr and Seerr truth and can
            create/edit/toggle/delete validated TMDb Person lists in Radarr.
  Separator Posters Gallery and replace workflow for existing direct-child PNG
            assets only. PNGs are decoded, CRC/IEND checked, limited to 5 MiB,
            required to retain current dimensions, guarded by expected SHA-256,
            snapshotted, atomically replaced and audited.
  Configuration Read-only live config.yml summary plus bounded /workit YAML
            syntax and root-key diagnostics, and a filterable Plex collection
            index showing actual sort titles. Secrets and raw YAML stay server-side.
  Advanced YAML Read/validate/diff/save for exactly the nine files in
            config/kometa-manager-manifest.json. Symlinks and path escape are
            refused; saves require the expected SHA and create history first.
  Run       Queues one of two fixed operations: Movies collections-only or
            overlays-only. A separate runner owns the Docker socket, bounded
            logs and timeout; the web process never receives the socket.
  Documentation Sanitized live Movies/TV wiring and official Kometa links.
  Activity  Stat cards (last run status, last activity, errors, warnings,
            collections touched) plus a tailed log viewer.
  Galaxy    Plex-owned movie/library visualisation and Kometa collection run map.

Main Media uses media-executive.js and strictly wrapper-scoped
media-executive.css. Media Index adds demand-driven Radarr movie files and
selected-series Sonarr files, joined to Bazarr by exact identities. Media
Manager shows metadata review candidates, not predicted savings or queued
work. Subtitle Manager owns file-level coverage and existing confirmed Bazarr
movie searches; Operations retains only the profile-backlog summary. Target
language belongs in Admin > Integrations > Media and the instance database.
Unknown, forced-only and HI-only tracks never count as full target coverage;
timing remains unverified. Reads are bounded, cached and manually refreshed.
There is no duplicate scanner, scheduled processing or automatic replacement.
An optional private worker adds explicitly started encoding, remux and subtitle
jobs. Only its one-shot processors load models or encoding resources; idle
does not reserve processing models/GPU memory. Shared NVENC admits SDR up to
1080p only; CPU DV7-to-P8.1 remux preserves the coded base layer but discards the
enhancement layer, including FEL detail. 4K/HDR re-encoding and DV5 Vulkan are
not enabled. Admission/active reserve checks are not a hard GPU partition or
latency guarantee. Frost is never paused, unloaded or reconfigured.
See integrations/media-worker/README.md for isolated, opt-in deployment.
Configuration, YAML, Run, Documentation and Activity retain
their existing workflows with readable theme-aware surfaces and named icon
controls. Galaxy, People and Separator Posters never receive the wrapper,
enhancer or new action controller; their markup, styling and handlers stay
unchanged. Existing provider wiring and native grants remain unchanged.
Receipts remain beside each selected action, survive refresh/tab changes and
fall back to the provider when its item leaves the bounded sample. A queued
sync or acknowledged subtitle search is not reported as completed. Refresh is
read-only and manual. Only an observed active media job receives bounded status
polling; it stops at a terminal state, read failure or view disposal. Uncertain
mutations are not retried. Shared authenticated operator authority is retained;
job attribution does not establish a new tenant boundary.

Endpoints:
  GET /api/curator/workbench    Authenticated bounded native media inventory
  GET /api/curator/processing   Authenticated worker status and measured receipts
  POST /api/curator/processing  Confirmed single-file processing (CSRF required)
  POST /api/curator/processing/review Confirmed stop or hash-bound accept/decline
  GET /api/curator/processing/:id/preview Private held-output download with ranges
  GET /api/kometa/people        { configured, actors, directors }
  PUT /api/kometa/people        Validate -> back up -> write (requires CSRF)
  GET /api/kometa/people-metrics Plex movie/TV coverage for saved people
  GET /api/kometa/logs          Available meta*.log files
  GET /api/kometa/logs/:name    Server-side tail + stats, computed in one pass
  GET /api/kometa/definitions   Bounded read-only workit YAML syntax inventory
  GET /api/kometa/config-summary Sanitized live config.yml/library summary
  GET /api/kometa/plex/collection-index Plex collection names, counts and sort titles
  GET /api/curator/overview     Aggregated Plex/Seerr/Kometa/Radarr/Sonarr state
  GET /api/curator/overview?pulse=1 Live executive Media Pulse evidence
  POST /api/curator/media/action Confirmed single-object media provider controls
  GET/PUT /api/kometa/separators[...] Existing PNG inventory/preview/replacement
  GET/POST/PUT /api/kometa/definitions/editor[...] Manifest-gated YAML workflow
  GET/POST /api/kometa/jobs[...] Fixed runner jobs, logs and cancellation
  GET /api/curator/tmdb/search  Bounded server-side TMDb person search
  GET /api/curator/tmdb/person/:id/filmography Plex/Radarr/Seerr comparison
  GET/POST/PUT/DELETE /api/curator/radarr/import-lists[...] Validated list management

Curator's Media Pulse now links to the existing Media section; standalone
CURATOR producer boards are retired rather than new canonical products.
Admin > Integrations > Media stores seven service URL/key pairs; all API keys
are encrypted in instance secrets and blank/masked saves preserve existing keys.
SABnzbd adds queue speed/progress and bounded history/failures; Bazarr adds
movie/episode subtitle backlogs; Profilarr v2 adds linked applications and
database sync timestamps; Prowlarr adds indexer enablement/backoff and health.
Loading/refresh is read-only. Confirmed, authenticated, CSRF-checked controls
pause/resume one SABnzbd item, search subtitles for one Bazarr movie, queue one
Profilarr database sync, or test one Prowlarr indexer connection. No bulk grabs,
deletions, automatic retries or new native execution grants are introduced.
Queued/acknowledged actions are not completion claims. Unsupported responses
remain unknown/degraded; configured does not mean healthy.
Each provider control shows submission progress and its exact response/error
beside that button, not only below the dashboard. Feedback survives evidence
refresh; if the selected item leaves the sample, its provider card retains the
latest receipt. Unconfirmed writes are never automatically retried.
Its executive view reads live provider totals, request states, bounded download
and import samples, file quality and read-only subtitle/playback signals. It uses
the site's existing ring/bar chart styles. Missing/partial sources remain
explicitly unknown; files and completed requests are not playback guarantees.
The daily assessment remains separate, with its own observation/freshness dates.
The two older presentation identities and legacy runtime-library board remain
accessible through History but no longer appear as additional active boards
when the canonical board exists; publishers cannot revive those retired IDs.
Existing Curator inspection uses the normal frozen-action authorization flow.

All other Board Executive views use executive-boards.js with scoped,
theme-aware executive-boards.css: short attention cards, measured KPI tiles,
explicit percentage gauges and the same ring/legend language as Media.
Charts describe disjoint published item/source populations, never invented
historical trends or estate-wide health. Overdue and high-priority items stay
visible; additional findings and measurements expand without losing content.
KEEPER's complete grouped boundaries register stays expanded. Full Markdown,
History, work/private attribution and Board identities are unchanged.
Supported actions also appear on the Executive view, with accessible named
icons for owner feedback and visible submission/receipt/error status.
Pending requests cannot be double-clicked; an unmatched receipt is unconfirmed,
not success. Explicit retries retain their existing idempotency key.
Board-action approval is an operation-specific minimum, shared by the website
and native consumer: observe < prepare < execute. Immediate read-only actions
are queued as observe; prepared read requests and older stronger requests run
at the operation's lower authority, never with extra mutation permission.
The repeatable startup schema accepts observe authorization on both new and
existing databases; disposable PostgreSQL validates the real producer/store
boundary, rejecting controls and retention of historical blocked receipts.
Insufficient approval, wrong owners/runtimes, unbounded payloads and mismatched
message targets/content remain blocked. A blocked historical request is not
replayed automatically; the owner can submit a fresh request after the fix.
Library maintenance buttons require confirmation and CSRF, queue fixed Kometa
jobs, and distinguish queued receipts from completion. No media mutations run
automatically while loading or refreshing the dashboard.

Direct Plex collection writes remain deliberately unavailable: inventory includes both
movie and TV collections and their actual sort titles, but this deployment has
not established a conflict-safe live mutation target in either Plex or one
specific Kometa source. Curator reports that boundary instead of inventing one.

Name validation (lib/kometaPeople.js) is an allowlist, not a denylist: letters
of any script, combining marks, digits, space, . ' ’ and -, first character must
be a letter or digit, 100 chars per name, 200 entries per list. Invalid names
are REJECTED with 400 and named back to the user — never silently dropped. The
original wrote `indent + "- " + name` unescaped, so a name containing a newline
injected arbitrary YAML.

Config: KOMETA_PEOPLE_FILE, KOMETA_WORKIT_DIR, KOMETA_CONFIG_FILE,
KOMETA_SEPARATOR_DIR, KOMETA_LOGS_DIR, KOMETA_BACKUP_DIR,
KOMETA_SCHEDULE_LABEL,
KOMETA_CONTAINER/KOMETA_JOB_TIMEOUT_MS, TMDB_API_KEY,
PLEX_URL/TOKEN, SEERR_URL/API_KEY, RADARR_URL/API_KEY and SONARR_URL/API_KEY
(see .env.example). Media service values may also be saved under Admin >
Integrations; secrets are masked on reads and never sent to the Curator browser.
All optional — when the files are absent the API reports configured:false and the
page renders a calm "not configured on this host" state, so a fresh clone, local
`npm start` and CI are unaffected.

Under Docker Compose the host-side Kometa mounts come from .env and are required
— see the
docker-compose.legacy.yml header for why no default is safe for a bind mount. Note that
KOMETA_LOGS_DIR carries both meanings: the host directory in .env, and the
container path server.js reads. docker-compose.legacy.yml pins the container-side value
to the mount target so the host path cannot leak in through env_file.
KOMETA_WORKIT_DIR is mounted read-write because Linux cannot atomically rename
over an individual file bind mount. The checked-in nine-file manifest is the
write boundary: browser paths are never accepted, and symlinks/escapes fail.
KOMETA_SEPARATOR_DIR is a dedicated writable directory. The `kometa-runner`
service alone mounts `/var/run/docker.sock`; `snfx-online` communicates through
the `kometa-runner-state` volume and cannot submit command text or arguments.
The runner uses lib/kometaLog.js to classify each run's stdout/stderr. ERROR or
CRITICAL log levels mark the job failed even when Docker exits 0; warnings alone
do not. Cancellation, timeout, and the original exit code remain unchanged.
Build the sidecar from the repository root with its targeted-copy Dockerfile
(docker build -f apps/kometa-runner/Dockerfile .), as configured in Compose.


================================================================================
SECURITY MEASURES
================================================================================

How to verify these claims: see SECURITY.md, or run `npm run test:security`.
CI runs that suite after `npm run test:site` against its booted test server with
ADMIN_USER, ADMIN_PASS and FROST_INGEST_TOKEN set. A standalone run without
those values still skips authenticated and ingest checks, so a green manual run
can cover less than the list below. If a control changes, change the code, this
list and that test together.

NETWORK & TRANSPORT
-------------------
- Reverse proxy:    HTTPS termination at Synology NAS
- Frame-Ancestors:  'none' (prevent embedding/clickjacking)
- HSTS:            Disabled (HTTP on internal network, HTTPS via proxy)
- X-Powered-By:    Disabled

AUTHENTICATION & SESSIONS
--------------------------
- bcrypt:           12-round password hashing
- Session:          httpOnly, SameSite=lax, Secure on by default in production
                    (lax not strict: SameSite=strict would withhold the cookie
                     on the Microsoft OIDC callback redirect and break SSO)
                    (Secure is NOT derived from req.secure — the upstream nginx
                     does not forward X-Forwarded-Proto, so it is keyed on
                     NODE_ENV. Override with SESSION_COOKIE_SECURE=false only
                     for a genuinely plain-HTTP deployment. See SECURITY.md §6)
- Fixation:         Session regenerated on login
- Timeout:          8h idle (rolling cookie), 24h absolute lifetime
                    (both route trees enforce the same rule — the absolute cap
                     lives once in lib/sessionGuard.js and is applied by
                     requireAuth, by the /social mount and its inner gate, and
                     by both WebSocket upgrade handlers. /social previously
                     checked only req.session.authenticated, so a session used
                     exclusively there refreshed its rolling window forever and
                     never reached the cap)
- Cookie name:      __snfx_sid (avoid fingerprinting)
- OIDC JWT:         RS256 signature verification with cached Microsoft keys,
                    issuer validation, and exact audience binding to the saved
                    Microsoft client ID

INPUT VALIDATION
-----------------
- Helmet CSP:       Script/style/img/connect source whitelists
                    (script-src still carries 'unsafe-inline'/'unsafe-eval' for
                     the Three.js shader pipeline and the Quill editor, so CSP
                     is not an XSS backstop here — see SECURITY.md)
- CSRF Protection:  Crypto-random tokens, timing-safe comparison
- Content-Type:     Enforced on all API mutations
- Body limits:      5MB JSON, 1MB URL-encoded, 100KB blog content
                    (oversized bodies are rejected with 413, not 500 — the
                     global error handler honours 4xx statuses)
- Path traversal:   Basename extraction + startsWith guard
- URL validation:   Protocol + hostname whitelist (LinkedIn, YouTube)
                    The LinkedIn rule lives in lib/linkedInUrl.js and is applied
                    by ALL THREE writers of blog_posts.linkedin_url: the admin
                    editor (server.js), the scheduler cross-post
                    (social/router.js) and the publish worker's write-back
                    (social/queue.js). It was previously enforced on the admin
                    path only, so the scheduler could store a value the admin
                    path would refuse. It returns '' rather than throwing, which
                    means a near-miss is dropped in silence — so a LinkedIn URN
                    is converted to a URL BEFORE it reaches the validator, never
                    stored raw.
- File uploads:     Extension whitelist, MIME match, magic byte check, 5MB max
                    (no SVG: an uploaded SVG is a document context and would
                     execute inline script in this origin. Uploads are served
                     with a sandbox CSP.)
- Log fields:       IP values validated to address shape before storage, and
                    escaped again on render in the admin panel

RATE LIMITING
--------------
- HTTP endpoints:   Per-IP limits (global, auth, upload, AI)
- WebSocket AI:     120 msg/min per IP, 5 concurrent connections max
- WebSocket Social: 60 msg/min per user, auto-disconnect on breach
- Stale cleanup:    Rate limit entries garbage-collected every 5 minutes
- Client identity:  Derived through the trust-proxy chain, never from the raw
                    first X-Forwarded-For entry (which a caller controls and
                    could use to mint a fresh identity per request). Verified
                    intact end-to-end from an off-network client 2026-09-02;
                    LAN traffic still resolves to the gateway because it is
                    hairpinned, which is correct. A health probe warns only if
                    no public client is ever seen (PROXY_IDENTITY_CHECK=off).

WEBSOCKET AUTHENTICATION
-------------------------
- Realtime AI:      Signed session cookie parsed and the same session-validity
                    rule the HTTP routes use (authenticated + within the 24h
                    absolute cap). A missing Origin is rejected, not skipped.
- Social (/social/ws): Same origin allowlist and same session-validity rule.
                    This path previously had no origin check at all.
- Origin matching:  Exact, case-insensitive equality against ALLOWED_ORIGINS —
                    never a prefix test. A prefix test would accept
                    https://example.invalid.evil.com for an allowed
                    https://example.invalid, because the attacker chooses the
                    suffix. Configure full origins, no trailing slash.
- Secrets:          The upstream LocalAI key is attached server-side only and is
                    never reachable by an unauthenticated caller.

INFRASTRUCTURE
--------------
- Docker:           Non-root user (snfx), no-new-privileges
- Healthchecks:     Node (/api/health) + Redis (redis-cli ping)
- Memory limits:    1GB Node, 256MB Redis
- Logging:          Size-capped JSON driver (10MB x 3)
- Error handling:   Generic messages to client, details to server log


================================================================================
DEPLOYMENT
================================================================================

PORTABLE DOCKER COMPOSE (docker-compose.yml)
----------------------------------------------
The default is only ATHENA + PostgreSQL + Redis. Both dependencies are private,
healthchecked services; PostgreSQL persists independently of the app image.
Use the existing installer from a trusted checkout with a separate empty root:

  sudo node scripts/athena-install.js --local /srv/athena 9900 --start

This generates private secrets and generic content, builds the checkout,
initializes schema, fixes new bind-path ownership and verifies health.
Whisper, XTTS, OpenClaw and model services are deployed separately and configured
in Administration. No external AI stack or NAS mounts are required to install.
See docs/athena-lifecycle.md for source/signed-release bootstrap, persistent
paths and named rollback. Never run the generic stack against live legacy state.

LEGACY NAS DOCKER COMPOSE (docker-compose.legacy.yml)
----------------------------------------------
Services:
  snfx-online (Node.js app)
    - Build: Multi-stage Dockerfile (deps at build time, non-root user)
    - Port: ${BIND_ADDR:-127.0.0.1}:9900 -> 3000. The host interface comes from
      .env; the default is loopback so that a checkout which never set
      BIND_ADDR fails closed instead of binding 0.0.0.0. Production sets the
      LAN address. tests/compose-bind-address.js fails the build on a bare
      "9900:3000".
    - Healthcheck: wget /api/health every 30s (3 retries, 30s grace)
    - Volumes: data/ (read-write), uploads, runner state, plus Kometa mounts
      whose HOST paths come from .env (KOMETA_CONFIG_FILE and KOMETA_LOGS_DIR
      read-only; KOMETA_WORKIT_DIR and KOMETA_SEPARATOR_DIR read-write).
      All host paths are REQUIRED with no default --
      Docker creates a missing host path rather than refusing, and for a file
      mount that yields a directory where the app expects YAML.
    - Memory: 1GB limit, 256MB reservation
    - Logging: 10MB x 3 files max
    - Security: no-new-privileges, runs as 'snfx' user

  redis (BullMQ backing store)
    - Image: redis:7-alpine
    - Port: none - deliberately not published to the host. The app reaches it
      over the compose network via the 'redis' alias. Redis has no password,
      so a host port mapping would expose the whole keyspace to the LAN.
    - Healthcheck: redis-cli ping every 15s
    - Persistent: appendonly yes
    - Memory: 128MB max, noeviction (never evict: these are queued jobs)
    - Depends: snfx-online waits for redis healthy

  docker-compose.legacy.yml and Dockerfile live at the REPO ROOT, beside the source
  they build:

    docker-compose.legacy.yml declares which ports reach the LAN, a security
                         boundary worth reviewing. tests/redis-defaults.js
                         parses it and fails if the redis service ever
                         regains a ports: block.
    Dockerfile           defines the image contents and the yt-dlp pin.
                         tests/docker-build-context.js parses its COPY
                         instructions and fails if any source is excluded
                         by .dockerignore.

  They were previously in a Deployment/ subdirectory. "build: ." resolves
  against the directory compose runs in, so from a checkout it pointed at that
  subdirectory -- which held an old copy of the app. Every COPY source
  resolved there, so the build SUCCEEDED and produced an image without the
  current security modules. Silent, not loud. Keeping both files beside the
  source removes the ambiguity: "." is the application either way.

  A leftover Deployment/ directory in a working checkout is an untracked
  duplicate. Nothing reads from it, .dockerignore keeps it out of the build
  context, and it is safe to delete. tests/docker-build-context.js fails while
  it is still present.

  The files that actually run are the ones on the NAS, so diff them before a
  rebuild if they may have drifted.

  RESIDUAL CAVEAT -- the image is now correct from either location, but the
  runtime paths are not deployment-neutral:

    ./data:/app/data   mounts the checkout's own data/, not live NAS state.
    env_file: .env     reads the checkout's own .env. That file is gitignored,
                       so in a fresh clone it does not exist and compose stops
                       with an error before starting anything.

  So a local "up --build" builds the right image but runs it against local
  data. See BUILD & DEPLOY below.

DOCKERFILE (Dockerfile)
----------------------------------
  Stage 1 (deps):   npm ci --omit=dev in node:26.15.1-alpine
  Stage 2 (runtime): Install python3/ffmpeg/yt-dlp, copy node_modules,
                     copy app code, create non-root user, expose 3000

  Benefits vs. previous approach:
    - 2-second startup (vs 30-60s with npm install at runtime)
    - Reproducible builds (pinned via package-lock.json)
    - Offline-safe (no network required at container start)
    - Smaller attack surface (non-root, no build tools at runtime)

DEPLOYMENT FOLDER STRUCTURE
---------------------------
  The application root on the NAS is flat: the compose file, Dockerfile and
  .dockerignore sit at the top level beside the app. The repo root now has the
  same shape, which is what makes "build: ." mean the same thing in both.

  application root            (NAS, and mirrored by the repo root)
    Dockerfile              Multi-stage production build
    docker-compose.legacy.yml Explicit legacy NAS container orchestration
    docker-compose.yml      Portable ATHENA, PostgreSQL and Redis topology
    .dockerignore           Build context filter
    package.json            Dependencies
    package-lock.json       Pinned versions
    server.js               Express entry point
    config.js               Runtime configuration
    THIRD_PARTY_NOTICES.md  Legal attribution (COPYed into the image)
    .env                    Environment variables (git-ignored)
    apps/                   Sub-apps (tubeqr, kometa-runner)
    data/                   JSON data files
    lib/                    Shared modules (origin allowlist, session guard)
    migrate/                Migration tooling & DAL
    public/                 All frontend assets
    social/                 Social scheduler module

BUILD & DEPLOY
--------------
  Run these ON THE NAS, in the application root:

    docker compose build          # Build image (installs deps)
    docker compose up -d          # Start containers
    docker compose logs -f        # Watch logs
    docker compose restart        # Restart after code changes

  "build: ." is the directory compose runs in. Because the compose file now
  lives beside the source in both places, that is the application either way --
  a build from a checkout produces a correct image rather than a stale one.
  What it does NOT give you is production runtime state: ./data and .env are
  the checkout's own. Deploy first, then build there.

SHIPPING A RELEASE TO THE NAS
-----------------------------
  The deploy target is NOT a git checkout, so a release is shipped as a tar of
  a merged commit. Build the archive with this exact line:

    git -c core.autocrlf=false -c core.eol=lf archive <SHA> \
      -- ':(exclude)data' ':(exclude)public/uploads' \
         ':(exclude)public/models/*.glb' ':(exclude)public/audio' \
         ':(exclude)public/models-alternative' '.'

  Four details in that line are load-bearing, each one learned from a failure:

  core.autocrlf=false / core.eol=lf. `git archive` honours the checkout's line
  ending config, so running it from a Windows clone silently produces a CRLF
  tarball. Every file then differs from the commit it claims to be. This is
  invisible until you compare hashes -- see VERIFYING below.

  ':(exclude)data'. data/content.json, data/settings.json and
  data/social-settings.json are TRACKED, and their committed contents are stale
  defaults, not production state. Extracting them over the deploy directory
  replaces the live site's sections and links with empty placeholders, and
  (because tar restores ownership) leaves them root-owned, which the container's
  non-root user cannot write -- the app then crash-loops on EACCES at startup.
  Excluding at ARCHIVE time rather than at extract time is deliberate: the
  hazardous files never enter the tarball, so a careless `tar -x` months later
  cannot reintroduce them.

  ':(exclude)public/uploads'. Only .gitkeep is tracked here, so the uploaded
  FILES are never at risk -- but the archive still carries a public/uploads/
  DIRECTORY entry, and tar restores directory metadata. Extracting it resets the
  ownership the bind mount depends on (see docker-compose.legacy.yml). If the directory
  ever does get extracted, re-apply `chown <container-uid>:<gid> public/uploads`
  or every upload fails with EACCES while existing images keep serving normally.

  ':(exclude)public/models/*.glb', and NOT the bare public/models tree. This
  line excluded the whole tree until 5.24.2, and that was wrong in a way
  nothing reported. public/models is ~306 MB of .glb scene meshes AND ~3 MB of
  wake-word ONNX graphs under public/models/wakeword/, which 5.0 newly tracked
  in git. Excluding the parent ships a release whose wake-word models are
  absent, and they have survived every deploy so far only because `tar -x` does
  not delete what it was not given -- the copies on the NAS were placed by hand
  in May and nothing has maintained them since.

  That matters more than "a retired feature is missing", because PR #184
  retired this detector by SETTING rather than by deletion:
  `voiceTriggerMode: 'wake-word-model'` is still selectable in the admin panel,
  deliberately, because the model is the evidence of how that approach failed.
  A payload without the graphs leaves the option visible and broken, and the
  person who selects it is the one trying to compare the old detector against
  the new trigger.

  Measured on HEAD: the whole-tree exclusion yields 28 MB / 357 entries and
  carries no public/models/wakeword/ files at all; the '*.glb' form yields
  31 MB / 363 entries and carries all four.

  What the deploy script enforces is the state of the BOX, not the shape of the
  archive -- those are different questions and conflating them produced a false
  abort in 5.24.6. After extraction it counts the files in
  public/models/wakeword/ ON DISK; zero is fatal and stops the deploy, and a
  listing it cannot read is reported as an instrument failure rather than as a
  clean zero. For every wake-word file the payload did carry it also compares
  sha256 against the extracted copy, so a truncated weight sidecar is refused
  even though all four names are present.

  A payload carrying none of them while the box already has them is a WARNING,
  not a stop. `tar -x` does not delete what it was not given, so that deploy
  leaves a working site; what it means is that the archive was built with the
  superseded pathspec and could not have restored the models had they been
  missing. Build the archive correctly and you will never see either message.

  The model/audio exclusions are size, not safety: without them the archive is
  611 MB against 31 MB.

VERIFYING A DEPLOY
------------------
  Compare git blob hashes on both sides. Do NOT compare file contents through a
  shell that re-encodes them -- PowerShell adds BOM/CRLF and reports mismatches
  that are artefacts of the comparison rather than of the deploy.

  The NAS has no git and no python3, so compute the blob hash from first
  principles:

    sz=$(wc -c < "$f"); { printf 'blob %d\0' "$sz"; cat "$f"; } | sha1sum

  and compare each against `git rev-parse <SHA>:<path>` locally. Anything that
  differs means the transfer altered the file.

  Then confirm the container can actually write what it owns:

    docker exec snfx-online sh -c 'test -w /app/data && test -w /app/public/uploads && echo OK'

  Normal payload deployments default to DEPLOY_SCOPE=app: existing Redis and
  private workers must pass readiness checks, then only snfx-online is rebuilt
  with --no-deps. Independent worker images/configuration are not reconciled.
  A missing dependency stops the app cutover; it is not silently bootstrapped.
  For a first installation or an intentional coordinated stack update, use:

    DEPLOY_SCOPE=stack bash scripts/deploy-snfx-5.0.sh /tmp/snfx-payload.tar

  That explicit scope builds/starts the app and workers, including Compose
  dependencies. Worker-only updates remain the worker deployment owner's job.

  Back up before extracting -- and do NOT hand-roll a `tar -czf` to do it.
  There is one command, it runs on the NAS, and it takes no payload:

    bash scripts/deploy-snfx-5.0.sh --backup-only <label>

  Validate retention first without creating or deleting anything:

    DRY_RUN=1 KEEP_BACKUPS=10 bash scripts/deploy-snfx-5.0.sh --backup-only <label>

  It writes .deploy-backup/<label>-<stamp>.tar.gz beside the application root,
  and it already knows the five excluded trees, the naming convention that
  keeps retention scoped to your own label, and the pruning floor. It also
  dumps the DATABASE to .deploy-backup/<label>-<stamp>.sql.gz and verifies the
  dump by counting rows inside it.

  That last part is the reason to prefer it over a tar you write yourself. The
  site's posts are NOT on the filesystem at all: at HEAD, data/ tracks exactly
  three files (content.json, settings.json, social-settings.json) and holds no
  posts. An earlier data/posts.json was tracked and has since been removed, so
  a backup that predates this note may contain a stale copy and give the
  impression the posts are covered. The live rows are in blog_posts in the
  snfx-postgres container (migrate/schema.sql). Of the 73 archives found in
  .deploy-backup, none contained the database.

  Measured there: only 21 of those 73 followed this script's naming; the rest
  were hand-rolled by coding sessions, and three were 437 MB each against this
  script's ~54 MB, because a bespoke tar has none of the excludes and swallows
  public/models, public/audio and public/models-alternative. The deploy script
  now audits the archive it writes and warns if an excluded tree got in -- but
  it can only audit its own output, which is the other reason to use it.

  Nothing in this path deletes an existing backup, and retention only ever
  prunes within the label it was given.


================================================================================
ENVIRONMENT VARIABLES
================================================================================

Variable                  Default              Purpose
--------                  -------              -------
NODE_ENV                  development          Production mode toggle
PORT                      3000                 HTTP listen port
SESSION_SECRET            (random on start)    Session encryption key
INITIAL_ADMIN_USERNAME    admin                First-boot username; must change
INITIAL_ADMIN_PASSWORD    (required)           Private first-boot password; must change
ALLOWED_ORIGINS           http://localhost:3000 WebSocket origin whitelist.
                                               REQUIRED in production: the
                                               localhost default matches no
                                               real browser Origin, so every
                                               upgrade is refused with 403 and
                                               Frost voice silently stops
                                               working. A startup warning is
                                               logged when it is unset.
REDIS_HOST                redis                Redis server address (compose
                                               network alias; not host-published)
REDIS_PORT                6379                 Redis port (in-container)
PG_HOST                   (from .env)          PostgreSQL server
PG_PORT                   (from .env)          PostgreSQL port
PG_DATABASE               (from .env)          Database name
PG_USER                   (from .env)          PostgreSQL user
PG_PASSWORD               (from .env)          PostgreSQL password
LOCALAI_BASE_URL          (from settings)      LocalAI chat API endpoint
LOCALAI_API_KEY           (from settings)      LocalAI auth key
SEARXNG_BASE_URL          (from settings)      Meta-search engine URL


================================================================================
WAKE WORD TRAINING PIPELINE (wakeword/)
================================================================================

Dev-only tooling for training custom wake word models.

SCRIPTS
-------
  frost-collect.js    Record positive/negative audio samples
  frost-train.js      Full pipeline: augment -> preprocess -> train -> export
  frost-export.js     Copy trained ONNX models to public/models/wakeword/

PYTHON TRAINING (wakeword/training/)
-------------------------------------
  preprocess.py           Audio -> mel-spectrograms + embeddings
  augment.py              Time-stretch, pitch-shift, noise injection
  generate_synthetic.py   Clone positive samples via audio synthesis
  train.py                RandomForest classifier on embedding context
  requirements.txt        librosa, scipy, numpy, scikit-learn, onnx

DATA DIRECTORY
--------------
  wakeword/data/
    positive/             "Frost" wake word recordings (20+ clips)
    negative/             Background noise & speech (50+ clips)
    positive_augmented/   Augmented positive clips
    features/             Preprocessed features (X_train.npy, y_train.npy)

MODELS OUTPUT
-------------
  wakeword/models/frost.onnx  -> copied to public/models/wakeword/frost.onnx


================================================================================
PROJECT FILE STRUCTURE
================================================================================

Entries marked (git-ignored) are real at runtime but absent from a fresh
clone -- they are binaries, build outputs or local state. Everything else is
tracked.

snfx-online/
  server.js                   Express app entry point
  config.js                   Runtime configuration (COPYed into the image)
  package.json                Dependencies & scripts
  package-lock.json           Pinned dependency versions
  eslint.config.js            Scoped duplicate-argument/key/case correctness lint
  eslint-suppressions.json    One pre-existing HUB duplicate-key lint baseline
  .secretlintrc.json          Recommended offline secret rules and exact fake fixtures
  Dockerfile                  Multi-stage production build
  docker-compose.yml          Portable ATHENA, PostgreSQL and Redis topology
  docker-compose.legacy.yml   Explicit legacy NAS container orchestration
  .dockerignore               Build context filter
  .env                        Environment variables (git-ignored)
  .env.example                Template for .env
  THIRD_PARTY_NOTICES.md      Legal attribution (COPYed into the image)
  SECURITY.md                 Vulnerability disclosure policy
  CHANGELOG.md                Generated by standard-version; not hand-edited
  readme.txt                  This file
  AGENTS.md                   Measurement traps a session must read before working

  .github/
    workflows/                Fast PR checks, reusable/manual regression, gated release
      ci.yml                  Offline syntax/lint/units/schema/secrets PR gate
      regression.yml          Complete regression and disposable local integration
      release.yml             Serialized release with freshness and atomic ref push

  apps/
    media-worker/
      .dockerignore           Narrow allowlist for the optional worker build context
      Dockerfile              Private fixed-operation runner; app never receives its socket
      processor.Dockerfile    Disposable CPU/NVENC processor with pinned media tools
      requirements.txt        CPU-only subtitle processing dependencies
      runner.js               Admission, fixed jobs, resource release and reviewed acceptance
      batches.js              Durable preview-bound batches, pause/cancel and scheduling
      backups.js              Minimal original-backup ownership and guarded manual purge state
      policy.js               Validated instance scheduling policy shared with Admin
      tracks.js               Probe-backed language retention and exact cleanup previews
      catalogue.js            Explicit incremental filesystem inventory with mount-outage protection
      metadata.js             Shared provider/disk filters, subtitle planning and savings scenarios
      devices.js              Explicit player assumptions and unknown-aware compatibility predictions
      process.py              One-shot media/subtitle processing; no Frost fallback
      accept.py               Pinned-directory, no-clobber commit with retained original
      purge-backup.py         Hash-bound original-only purge with exclusive quarantine
    kometa-runner/
      Dockerfile              Isolated Docker CLI image; web process has no socket
      runner.js               Fixed collections/overlays commands, timeout and cancel
    tubeqr/
      router.js               YouTube downloader sub-app (auth-gated)
  integrations/
    media-worker/
      README.md               Opt-in isolated worker setup, limits and review workflow
      worker.example.json     Generic private root/digest/profile configuration shape
      provision-models.py      Explicit checksum-pinned offline CPU model provisioning
    openclaw/
      README.md               Persistent OpenClaw Talk deployment configuration
      configure-agent-contract.js  Idempotent per-agent AGENTS.md contract merger
      configure-microsoft-root-hints.js  Read-grant-only OneDrive routing hints
      configure-copilot-runtime.js  Atomic, agent-scoped openclaw.json patcher
      install-copilot-runtime.sh    Host installer, validation, restart and receipts
      safe-mcp-catalogue.js Strict allowlisted OpenClaw MCP inventory/status projection
      readonly-health-facade.mjs Fixed Network/Protect aggregate reads with runtime schema checks
      configure-readonly-health.js Additive exact health grants and executable MCP readback
      configure-unifi-direct.mjs  Verified direct UniFi cutover and exact GRID-only grants
      snfx-unifi/
        index.mjs             Native GRID Network and Protect API tools
        client.mjs            Pinned HTTPS, scoped credentials, bounded reads and typed effects
        controls.mjs          Current native authority and exact reversible GRID effect guards
        openclaw.plugin.json  Direct UniFi plugin manifest
      package-board-publisher.js Standalone extension dependency closure and SHA-256 manifest
      package-keeper-native.js Standalone Keeper package with canonical presentation dependency closure
      snfx-xtts.mjs           Bounded stdin-to-WAV adapter for local XTTS
      snfx-communications/
        index.mjs             Opt-in private reads, approved drafts and status-only readiness
        access.mjs            Revisioned private grants and durable single-use draft store
        boundary.cjs          Raw mutation denies and exact read-only MCP source filters
        guidance.cjs          Lazy private-messaging and connection-only readiness contract
        history.mjs           Bounded authorized ingested Signal text projections
        prompt.mjs            Current caller-scoped discovery pointer
        readiness.mjs         Projected WhatsApp connection flag without private-read grants
        send-policy.mjs       Exact-draft native human approval and one-use consumption
        sources.mjs           Existing MCP and native Signal transport adapters
        qualify-host.mjs      Isolated host-SDK controls with fake source transports
        openclaw.plugin.json  Optional tools and trusted-policy manifest
        package.json          Standalone pinned MCP SDK dependency
        package-lock.json     Public registry lock and dependency integrity
      contracts/
        FORGE.md              Bounded repository implementation contract
        GRID.md               Bounded infrastructure-as-code contract
      snfx-board-publisher/
        BOARD-CONTRACT.md     Structured executive metadata, action bindings and legacy Markdown compatibility
        index.mjs             OpenClaw agent_end hook and authenticated board publisher
        task-tools.mjs        Native task session start, progress, exact steering and cancellation
        action-consumer.mjs   Leased action claims, exact agent dispatch and durable receipt replay
        payload.mjs           Stable bounded *-life Command Centre payload builder
        knowledge-sync.mjs    Allowlisted knowledge projection and read-only retrieval tools
        knowledge-manifest.json Shared execution-contract projection manifest
        agent-execution-contracts.json Machine-readable mandates, tools, approvals and handoffs
        openclaw.plugin.json  Plugin identity, activation and configuration schema
        package.json          OpenClaw extension package entry
    scout/
      snfx-board-action-consumer.mjs Strict LinkedIn/HUB preparation and durable feedback consumer
      hub-board-projection.cjs Safe canonical HUB sources and persistent employee identity projection
      hub-action-worker.cjs   Existing on-demand Scout HUB preparation and feedback adapter
      hub-vault-contract.patch Exact canonical publisher/worker/guidance integration patch
      snfx-knowledge-publisher.mjs One-shot Work/Shared selective knowledge publisher
      knowledge-manifest.example.json Exact-heading Scout knowledge allowlist example

  config/
    openclaw-mcp-catalogue.policy.json Safe display/route classification for MCP inventory
    openclaw-searxng.patch.json5 Official SearXNG provider patch with env SecretRef
    kometa-manager-manifest.json Exact nine-file YAML edit allowlist

  browser-worker/
    Dockerfile                Isolated Playwright runtime with no published port
    package.json              Browser-only dependencies
    package-lock.json         Pinned browser worker dependency versions
    policy.js                 Public-destination and consequential-action policy
    taskFlow.js               Follow-up resume and ordered browser action lifecycle
    worker.js                 Bounded browser jobs, approvals and manual takeover

  unraid-metrics/
    Dockerfile                Private read-only NVIDIA and storage telemetry runtime
    worker.js                 Authenticated GPU and Unraid pool percentage endpoint

  bin/                        (git-ignored: binaries & runtime output)
    yt-dlp.exe                YouTube download binary
    ffmpeg.exe                Video/audio processing binary
    downloads/                Completed downloads (auto-cleaned)
    temp/                     Temp files & server logs

  data/                       (git-ignored) Instance-owned runtime state
    content.json              (git-ignored) Instance-owned site page sections
    settings.json             (git-ignored) Instance-owned configuration
    social-settings.json      (git-ignored) Instance-owned social configuration

  lib/                        Shared modules (COPYed into the image)
    boardFramework.js         Board framework
    builtInAssetAliases.js    Exact built-in asset compatibility routes and catalogue choices
    cameraLiveStreams.js      Certificate-pinned native camera stream transport
    chatProviderPolicy.js     Chat provider policy
    socialInsights.js         Read-only GA4/LinkedIn reporting, validation and owner-scoped cache
    socialAccountSelection.js Explicit shared LinkedIn selection with per-login defaults
    nativeCancellationDiagnostic.js Native cancellation diagnostics
    nativeInventoryBridge.js  Native inventory bridge
    nativeTaskContinuity.js   Native task continuity
    nativeOrphanReconciliation.js Observed-idle local cancellation with UNKNOWN native outcome
    boardFrameworkRouter.js   Board framework HTTP routes
    envoyDraftContract.js     ENVOY draft contract
    envoyQueueEvidence.js     Owner-bound native saved-draft evidence and Admin reader binding
    execPolicyRebuild.js      Native execution policy rebuild
    frostGreetingTemplate.js  Local standalone greeting answers without native submission
    frostPresentation.js      Native presentation projection
    frostBackgroundTasks.js   Background task feature flag resolution
    instanceMedia.js          Instance media
    instanceMusic.js          Durable instance music catalogue and built-in removal settings
    instancePresentation.js   Instance presentation
    initialSiteContent.js     Generic new-install content for the site editor
    instancePresentationRouter.js Instance presentation routes
    instanceSettingsPersistence.js Instance settings persistence
    instanceSettingsRepository.js Instance settings repository
    instanceThemes.js         Instance theme profiles
    keeperAthenaEnrichment.js Authorized Athena metadata and aggregate communication evidence reconciliation
    keeperChatContext.js      Selective deadline-bounded private Keeper recall for Chat
    keeperContentDiscovery.js Bounded native content candidates, canonical promotion and Off staging gates
    keeperContentSources.js   Authorized retained content, source fingerprints and exact contact resolution
    keeperEmbeddingSeed.js    Bounded private staged-vector artifacts and provenance/digest validation
    keeperEmbeddingTarget.js  Dedicated Keeper embedding generation identity and activation
    keeperExtensions.js       Keeper graph and vector extensions
    keeperGraphActivity.js    Fail-closed Chat/voice/Agent activity snapshot for the graph worker
    keeperGraphExplorer.js    Bounded private graph exploration
    keeperGraphMessageSources.js Versioned, authorized message sources for graph rebuild
    keeperGraphModelAdmission.js Bounded local-only graph inference admission
    keeperGraphRebuild.js     Disabled staging-only graph extraction contract and worker
    keeperGraphRebuildStore.js Isolated staging ledger for graph rebuild
    keeperGraphRuntime.js     Private graph worker configuration and admission wiring
    keeperGraphSyncService.js Scheduled Keeper graph projection synchronization
    keeperGraphVisibility.js  Retention-aware graph and canonical evidence read guards
    keeperInventory.js        Keeper inventory
    keeperInventorySources.js Keeper inventory sources
    keeperKnowledge.js        Keeper knowledge
    keeperKnowledgeProjection.js Stock Knowledge vocabulary, source identity and explicit relationship reconciliation
    keeperLockDiagnostics.js Bounded privacy-safe Keeper transaction diagnostics
    keeperMemoryReview.js     Bounded memory proposals and owner review decisions
    keeperTurnProposals.js    Native turn proposal storage without fact writes
    keeperNativeRouter.js     Native Keeper routes
    keeperOntology.js         Keeper ontology
    keeperRouter.js           Keeper routes
    keeperScope.js            Keeper ownership scope
    responseLanguage.js     Per-turn English/Dutch response language
    nativeAgentPresentation.js Native agent presentation
    openclawConversation.js   Native OpenClaw conversations
    openclawCopilotAuth.js     Paired Gateway provider authentication
    openclawDraftBridge.js     Native draft bridge
    openclawModels.js         Native model discovery
    transcriptionLanguage.js Transcription language
    talkTurnIdentity.js       Owner-bound Talk conversation and turn identity
    allowedOrigins.js         WebSocket origin allowlist (exact-match)
    architectureStatus.js     Architecture page probes: HTTP + Loki container liveness, hub found by self-identification not list order; three states where `down` means a probe ran and failed
    architectureService.js    Architecture page minute-scale demand-driven cache, endpoint-sensitive snapshots and cross-sweep MCP hub pin (stored -> env -> measured default)
    architecture/topology.js  Auth-gated Grid content, semantic routing layers and status bindings; effective configuration, existing provider telemetry, draggable 3D/flat views and reduced-motion support
    architecture/system.js    Whole-system component catalogue and role-based blueprint layout; additional log-observed services remain explicitly unclassified
    canonicalHost.js          Apex -> www redirect (301 GET/HEAD, 308 other)
    shortLinks.js             Short-link slug/URL validation, 302 redirect; reserved list is derived once at module load, so a route or public/ file added later is not reserved until restart
    microsoftAuth.js          Microsoft OIDC settings and claim validation
    microsoftTodo.js          Native Microsoft To Do settings and validated receipts
    navigator.js              Owned native journeys, private Maps setup and mapped Audi observations
    sessionGuard.js           Shared auth gate & 24h absolute session cap
    sessionArchivePolicy.js   Reads validated stock OpenClaw archive windows
    sessionArchiveAdmin.js    Review-before-apply local archive Admin editor controls
    adminAccounts.js          First-login credential validation and database-backed restricted-session gate
    ownerAccount.js           Shared owner check: active administrator with current server session
    accountSecurity.js        Authenticator MFA, verified WebAuthn, recovery and scoped access-token issuance
    accountSecurityStore.js   Transactional security state, one-use challenges and token revocation
    accountSecurityRouter.js  Local account security settings and passkey sign-in routes
    accessTokenRouter.js      Scoped board/knowledge HTTP API and stateless Copilot MCP endpoint
    clientAbandonment.js      True request-abort and premature-response-close detection
    redisDefaults.js          Redis connection defaults
    pulseBoardFacts.js        Bounded source-generated PULSE facts, actual read clocks and paired canonical boards
    repositoryBoardEvidence.js Admin-configured repository evidence with actual source refs and bounded coverage
    researchSourceGate.js     Accepts a research answer only with a successful web_fetch and a final Source line citing it
    logger.js                 Structured logging
    globalRateLimitPolicy.js  Public page and safe asset bypass policy for the global limiter
    gracefulShutdown.js       Clean SIGTERM drain. node is PID 1 in the container, and Linux discards a signal to PID 1 that has no handler, so every deploy took a SIGKILL and exited 137 instead of 143
    gridFindings.js           Owner-scoped, idempotent browser findings queue for GRID review only
    gridServiceSession.js     Invocation-bound ECHO service sessions restricted to authenticated GRID findings
    frostMarkdown.js          Markdown rendering for Frost replies
    frostMigration.js         Offline private migration inventory, semantic copy review and rollback gates
    frostSynopsis.js          Conversation synopsis generation
    agentBoardContext.js      Deterministic current-board grounding for explicit agent status questions
    agentExecutionContracts.js Canonical mandates, operations, approvals, receipts and handoff policy
    agentAuthorization.js     Shared minimum approval checks; operation policy remains the execution ceiling
    agentResponsibilityProjection.js Closed source-controlled role, capability and approval summaries
    approvalContracts.js      Frozen approval classification, redacted previews, fingerprints and envelopes
    agentTaskPolicy.js        Bounded low-risk Agent operation inference
    hearthMessagingContract.js Closed Signal/WhatsApp approval and minimized status projection policy
    skillGovernance.js        Fail-closed metadata validation for tracked OpenClaw skills
    keeperKnowledgeWorkflow.js Fixed default-off KEEPER proposal schema, provenance and task handoff
    frostActions.js           Action-item validation, routing and exact authorization envelopes
    frostActionStore.js       Owner-scoped queue claims, leases, receipts and scheduler draft transaction
    frostActionSource.js      Lease-bound current source for exact native ENVOY draft requests
    envoyPreviewResult.js     Strict public-source preview validation with explicit fence normalization
    frostBoardActionCatalog.js Site-owned bounded actions for measured private board capabilities
     frostTurnLedger.js        Durable received/acknowledged turn lifecycle ledger
    frostCalendar.js          Read-only native Outlook and Google calendar adapters
    frostCalls.js             Authenticated reviewed outbound call and report projection adapter
    frostWidgetCalendarApproval.js Owner-only exact calendar review and receipt issuance boundary
    frostWidgetReceipts.js    Owner-session-bound, single-use Calendar receipt persistence
    frostExecutiveMetadata.js Bounded executive items, KPIs, source links and narration filtering
    frostHubTeam.js           Employee-bound safe prep evidence, five sentences and eight-field table
    sentinelLinkedinDraft.js  Direct SENTINEL prompt routing into the strict ATLAS draft lifecycle
    siteKnowledgeSources.js   Permission-aware blog, site, board, shared-document, Grid and approved Markdown source adapters
    siteMetadata.js           Configured site metadata and safe server-rendered public identity
    siteSurfaceSnapshot.js    Private authenticated site surface snapshots and sanitized comparisons
    siteSurfaceSources.js     Site surface grouping and explicit dependent-source projections
    sharedKnowledge.js        Scout/OpenClaw trust boundaries, validation and bounded result shaping
    ttsProvider.js            Health-first TTS provider selection & FROST_ENABLED
    elevenlabsSpeech.js       Bounded opt-in account-voice TTS and Scribe STT adapters
    azureSpeech.js            Opt-in bounded Azure Speech backup transcription and provider evidence
    aiChatOptions.js          Explicit compatible chat reasoning preference
    chatModelSelection.js     Provider-owned model selection and stale local-model reconciliation
    aiProvider.js             Resolves the configured AI provider display name
    aiResponsePolicy.js       Output constraints and vetted publisher authority
    globalRateLimitPolicy.js  Shared global AI request limiter policy and provider-aware retry timing
    writingAssistant.js       Bounded local-model editorial transformations
    modelWarmer.js            Bounded health/slots/catalogue checks and one-token inference; never claims residency
    llamaConnection.js        Endpoint-bound local model admission and canonical app endpoint/credential resolution
    llamaRuntime.js           Read-only stock llama-server health and slot availability
    llamaExplorer.js          Bounded served catalogue with explicitly unknown residency and metadata
    llamaModelManager.js      Explicit unsupported model mutations; no upstream writes
    llamaSettingsMigration.js Idempotent private OpenClaw, DB-export, memory and cron candidate migration
    llamaSettingsApplicator.js Guarded maintenance-only file/DB application with backups and rollback
    frostActions.js           Validates and authorizes actionable board items
    frostActionStore.js       Durable queue, lease and outcome storage for board actions
    frostApprovalReceipts.js  Owner-reviewed staged intent and single-use ledger receipt foundation
    frostEffects.js           Effects ledger idempotency, crash recovery and no-blind-retry controls
    frostEffectsAdmin.js      Owner-only audited manual review of locked effects
    frostEffectsHttp.js       Authenticated HTTP boundary for native plugin writes into PostgreSQL effects ledger
    frostCommandCenter.js     FROST_COMMAND_CENTER_ENABLED flag; defaults OFF
    frostCutoverFlags.js      Default-off Home Assistant and browser-worker strangler flags
    curatorManager.js         TMDb search/filmography and validated Radarr mutations
    curatorMediaProviders.js  Bounded SABnzbd/Bazarr/Profilarr/Prowlarr evidence and confirmed controls
    curatorPulse.js           Live bounded media evidence and retained Curator board identities
    councilBoardEvidence.js   Private canonical board reads with scoped measurements and explicit gaps
    echoReceipt.js            Self-written ECHO receipt transport, saved-content proof and freshness
    curatorServices.js        Server-only Seerr/Radarr/Sonarr status and inventory clients
    mediaWorkbench.js         Bounded provider-file inventory, subtitle evidence and review candidates
    mediaProcessing.js        Exact provider-file revalidation and private fixed-operation client
    kometaConfig.js           Sanitized read-only Kometa config and library summary
    kometaDefinitions.js      Read-only bounded YAML inventory and syntax validation
    kometaDefinitionsEditor.js Manifest-gated YAML validation, diff, history and atomic save
    kometaJobs.js             File-backed fixed-command runner queue and bounded logs
    kometaPeople.js           Comment-preserving editor for Kometa's People YAML
    kometaLog.js              Kometa log classification & one-pass statistics
    kometaSeparators.js       Existing-only PNG validation, history and atomic replacement
    plex.js                   Read-only Plex client for the galaxy's titles & posters
    platformRelease.js        Authoritative product version and bounded signed release validation
    platformReleaseArchive.js Signed release archive verification and immutable image loading
    platformSchema.js         Keep legacy instance seeds out of clean schema replay
    platformUpdates.js        Admin release/status/preflight API and maintenance write guard
    productModules.js         Authoritative product-module selection and admission
    productModuleRoutes.js    Module-aware route admission
    productModuleLifecycle.js Supported module activation and deactivation
    productModuleDeployment.js Fixed module recipe requests and deployment receipts
    marketData.js             Bounded cached market quotes with timestamps and explicit failures
    frostClock.js             Authoritative per-request time context and exact clock answers
    frostReadOnly.js          Fixed read-only source requests and tool-free local phrasing
    frostTurnRecovery.js      Tool-free local synthesis and final-answer narration filtering
    weather.js                Bounded Open-Meteo forecast lookup and Frost weather settings
    linkedinFormatter.js      LinkedIn post formatting
    linkedInUrl.js            One LinkedIn URL rule for all three writers + URN->URL
    oauthAccountStatus.js     OAuth token liveness for the admin badges (no secrets)
    oauthTokenError.js        Closed-set descriptions for token-exchange failures
    socialTokenPreflight.js   Expired-token refusal, schedule risk, honest publish errors
    gatewayIntegrationSettings.js Admin-safe OpenClaw and Hermes settings, masking, and the
                              translation from stored settings into the process environment
                              that the gateway client reads
    copilotIntegrationSettings.js Copilot settings, secret masking and Scout aliases
    openclawAgent.js          Paired OpenClaw agent turns and device-token storage
    openclawPreflightDiagnostic.js Allowlisted native admission failure diagnostics
    openclawCapabilityScope.js Exact native applied-scope receipt correlation (dormant)
     householdFastPath.js      Foreground household, time and weather template fast path
    homeAssistantExposure.js  Read-only Assist exposure and area registry lookups for fixed home-state reads
    homeAssistantOpenclaw.js  Fail-closed HEARTH routing, structured HA receipts and follow-up entity context
    unifiOpenclaw.js          GRID-only direct UniFi routing and audited execution receipts
    unifiCameraWidget.js      Validated native Protect camera widget and snapshot receipts
    openclawRealtime.js       Authenticated browser audio relay through Whisper, OpenClaw and XTTS
    openclawGateway.js        Fail-safe OpenClaw WebSocket status probe
    runtimeRegistry.js        Typed, sanitized runtime inventory and support flags
    serviceCollectors.js      Bounded independently configured service readings
    serviceCollectorSettings.js Validated private collector endpoint configuration
    capabilityProfiles.js     Bounded Direct-mode MCP capability policy
    agentRuntimeAdapters.js   OpenClaw/Copilot adapter contract and support truth
    agentFabric.js            Durable agent task lifecycle and normalized events
    nativeAgentMode.js        Disabled native Agent identity and admission boundary
    frostExperience.js       Bounded Chat, Agent and native Code work-context envelopes
    codeWorkspace.js         Native Quick project changes and diff bridge
    forgeBoard.js            Read-only Forge issue, PR, CI and health evidence
    forgeDelivery.js         Forge issue draft validation and approval constants
    forgeReadiness.js        Evidence-based Forge Gateway readiness
    forgeSettings.js         Forge repository, model and timeout settings
    githubIntegration.js     Shared GitHub credential selection and repository settings
    markdownWorkspace.js      Native bounded Markdown browsing and revision-checked saves
    mediaWidgets.js           Authenticated native Sonos and Spotify widget bridge
    spotifyBrowserPlayback.js Session-bound browser Spotify authorization and playback
    nativeBrowser.js          Owner-bound native Browser dashboard UI transport
    nativeBrowserFrame.js     Single-frame native screencast transport and decoder
    nativeAgentProjection.js Native current-session graph and pending approval projection
    nativeQuestions.js        Current-run native question recovery and answer validation
    nativeExecutionTrace.js   Bounded exact-run tool records for on-demand UI inspection
    agentRouter.js            Authenticated task/runtime/capability API and SSE
    chatHistoryRouter.js      Authenticated owner-scoped Frost conversation API
    nativeConversations.js    Native agent-grouped chat directory, retained history and archive
    nativeMemory.js           Frost "remember" saves and read-only native MEMORY.md recall
    nativeReplyMedia.js       Native reply media projection and ticket-bound artifact downloads
    embeddingAdmin.js         Validated embedding settings and single-flight rebuild lifecycle
    jobs/
      agentDispatch.js        Separate BullMQ agent dispatch queue and worker
      connection.js           Shared Redis connection resolution for agent jobs
    mcpClient.js              The only path to an MCP hub: JSON-RPC over Streamable HTTP
                              with every fetch on a deadline, the SSE framing a POST comes
                              back in stripped before parsing, a bounded body, and a
                              catalogue read that can never reject -- a hub that is down,
                              slow, garbled or angry resolves to "no tools" with a named
                              reason so callers can degrade or fail closed explicitly
    mcpSettings.js            Per-provider MCP grants and the server list. The merge is
                              per key, so saving one provider's checkbox cannot clear
                              another's, and the providers that have no tools channel are
                              refused at the storage layer rather than only in the UI
    mcpTelemetryContract.js   Identifies live Signal and WhatsApp status questions and
                              frames a structured, visible, terminal unavailable result
                              without a model-generated status claim or synthetic receipt
    mcpToolLoop.js            The tool loop, run INSIDE the open stream: content deltas
                              are forwarded live while tool-call deltas accumulate, tools
                              run against the hub, and upstream is re-issued into the same
                              response. Bounded to MCP_MAX_TOOL_ITERATIONS rounds, and
                              every refusal or failure is rendered rather than swallowed
    mcpTrustBoundary.js       Fail-closed separation between untrusted web-grounded turns
                              and private MCP discovery or execution. Unknown grounding
                              markers are untrusted; ordinary private turns keep the
                              existing provider, profile and approval behaviour
    whatsappConversationRead.js Conversation-only WhatsApp reads with bounded paging;
                              excludes Channels/Updates before model evidence
    browserTaskClient.js      Authenticated app-to-worker client and task ownership
    browserTaskUrl.js         Shared browser destination normalization and input errors
    widgetCatalog.js          Canonical widget catalogue and saved availability
    widgetOpenIntent.js       Deterministic catalogue matching for explicit widget requests
    widgetSessionBinding.js   Current owned conversation binding for isolated widget turns
    widgetData.js             Truthful NAS, GitHub, Home Assistant and section metrics
    infrastructureDevices.js Configurable NAS and UniFi resource and update evidence
    widgetLayout.js           Account-owned widget layouts and revision-checked saves
    widgetOpenIntent.js       Catalog-bound explicit widget-open intent matching
    controlWidgetModels.js    Evidence-backed dashboard projections and shared settings validation
    controlWidgets.js         Authenticated control-widget adapters, freshness and awareness persistence
    homeAssistantTelemetryConfig.js Shared direct/fallback MCP selection for read-only HA telemetry
    homeAssistantWidget.js    Exact MCP HA snapshots and dashboard badge projection
    homeAssistantWidgetConfig.js Explicit instance-owned Home Assistant entity mapping validation
    homeAutomationConfig.js   Encrypted PostgreSQL Companion pairing and provider configuration
    homeAutomationCompanion.js Bounded semantic snapshots and allowlisted lighting controls
    homeAutomationService.js  Authenticated Home Automation pairing, provider status and routes
    homeAutomationLegacy.js   Semantic Companion projection for retained Home consumers
    hermesAgent.js            Authenticated Hermes health and model probe
    aiStreamRelay.js         Shared semantic completion contract for direct AI SSE relays
    postOrder.js              Blog post read order & move-one-step arithmetic
    proxyIdentity.js          Client-IP classification + longitudinal proxy health probe
    publicPayloadGuard.js     Strips private-network addresses from public responses
    responseLanguage.js       Per-turn EN/NL response validation and localized failure templates
    searxngSearch.js          The one bounded path to SearXNG: an AbortController deadline
                              that stays armed across the BODY read, caps on result count
                              and per-result content, and a timeout that is reported as a
                              timeout rather than as an unreachable backend
    featureDefaults.js        Public feature defaults: one source for read & write
    instanceThemeSettings.js  Theme-scoped visual profiles and legacy settings alignment
    sectionTitleFallbacks.js  Reads index.html's literal headings for the editor hint
    providerOidc.js           Shared OIDC verification and bounded JSON requests for Communication providers
    communicationAccounts.js Encrypted personal account hub, registration reuse and scoped provider consent
    communicationAppleCalendar.js iCloud CalDAV discovery and conditional event operations
    communicationBridge.js   Scoped optional OpenClaw forwarding to shared Communication services
    communicationCalendar.js Shared provider Calendar reads, reviewed writes and verification
    communicationContacts.js Provider-aware contact edits and reviewed cross-provider transfers
    communicationCorpus.js   Bounded source synchronization and historical retrieval service
    communicationCorpusRepository.js PostgreSQL corpus storage, scoped search and retention
    communicationMail.js     Bounded mailbox operations and one-use reviewed send approval
    communicationMailApple.js iCloud IMAP and SMTP adapter
    communicationMailProviders.js Gmail and personal Microsoft mail adapters
    communicationMessaging.js Native message drafts and reviewed To Do handoff
    communicationModule.js   Optional module surfaces and transactional personal-board preservation
    communicationRequestGate.js Per-account Microsoft request queue and throttle cooldown
    communicationTodo.js     Shared Microsoft To Do provider operations
    contentSections.js        Content sanitisers shared by the whole-doc & per-section PUTs
    speechEvidence.js         Acoustic verdict on a transcript: was there speech behind it?
    turnAcoustics.js          Sanitises per-turn level/tilt for the log; never a gate
    turnRouter.js             Rule-based ATHENA ingress routing and normalized intent
    todoRequest.js            To Do question parsing (summary, full list, named list) and concise answers
    voiceTurnDedup.js         Bounded same-session, same-turn transcript duplicate detection
    logPreview.js             Bounded single-line log previews that keep BOTH ends of the text
    wakeCommunicationBrief.js Live mail, calendar and complete task-count wake summaries
    wakeModel.js              Bounded structural inspection of self-contained wake classifiers
    wakeProfilesRouter.js     Authenticated wake settings, model storage and on-wake briefings
    wakeWordReport.js         Sanitises rolling wake word windows; the path's only server-side instrument
    voiceTuning.js            End-of-utterance wait: default, derived bounds, reject-never-clamp
    voiceDialogue.js          Six-message plain dialogue projection for voice handoff
    preListener.js            Wake trigger mode + pre-listener window; why the wake word model was retired
    uploadsMount.js           Is public/uploads the host mount? Sentinel, not a device guess
    updateSpool.js            Durable single-request publication and read-only host readiness
    uploadFilename.js         Strict upload filename and extension validation
    socialIcons.js            Re-export of public/utils/socialIcons.js for the server
    linkUrl.js                Re-export of public/utils/linkUrl.js for the server
    postGallery.js            Re-export of public/utils/postGallery.js for the server

  migrate/
    schema.sql                Idempotent PostgreSQL DDL
    socialSchema.js           Canonical social DDL section reader for boot migrations
    008_account_security.sql  MFA, passkeys, single-use challenges and personal/system token storage
    platform.js               Transactional schema-only lifecycle migration; no legacy content import
    dal.js                    PostgreSQL runtime repositories
    agentFabricRepository.js  Agent task/run/event/artifact/approval persistence
    chatHistoryRepository.js  Owner-scoped Frost conversations and messages

  public/
    index.html                Main SPA entry point
    auth-redirect.html        Microsoft OAuth callback page
    admin/
      index.html              Admin panel SPA
    apps/architecture/
      architecture.js         Authenticated Grid views, source-labelled telemetry and component inspection
      architecture.css        Grid universe, flat diagrams and responsive component HUD
      universe.js             Constellation layout from the existing graph; orbit, pan, flight, search, history and reduced-motion navigation
    apps/tubeqr/
      index.html              TubeQR interface
      tubeqr.css              TubeQR styles
      tubeqr.js               TubeQR client logic
    audio/                    Background music tracks
    css/
      style.css               Main site styles
      admin.css               Admin panel styles
      social-insights.css     Responsive, theme-aware social analytics dashboard
      social-reader.css       Responsive reading pane and feed list
      social-reader-today.css Scoped Today edition controls
      social-reader-watch.css Watch player and channel presentation
      social-reader-books.css Responsive book library and rich reading controls
      media-executive.css     Strictly scoped main Media surfaces, charts and responsive controls
      executive-boards.css    Shared Council executive cards, charts and accessible action icons
      frost-home-automation-widgets.css Native Lights, Energy and Car presentation
      media-workbench.css     Scoped library, review and subtitle workbench layouts
    ui/styles/
      chat-mode-bar.css       Frost-styled segmented mode bar and reduced-motion behavior
      code-rain.css           Transparent data-stream background and themed Code Rain toggle
      frost-widget-controls.css Shared widget/window button styling and accessible action icons
      frost-home-automation.css Shared Home Automation editor, security and camera presentation
      frost-experiences.css    Chat, Agent and Code selector and project workspace layout
      navigation.css          Shared public/Admin navigation layout and controls
    ui/
      codeRain.js             Shared GPU data streams, adaptive density and visibility lifecycle
    images/                   Static images
    js/
      app.js                  Public site logic
      curator-pulse.js        Executive Media Pulse charts, source coverage and confirmed job controls
      media-executive.js      Main Media overview, provider operations and named icon controls
      executive-boards.js     Council executive renderer and separate read-only operational evidence
      media-workbench.js      Native media inventory, review and subtitle evidence tabs
      media-processing.js     Explicit starts, active-only progress, stop and reviewed output
      media-batches.js        Shared bulk selection, queue/history and saved-policy controls
      social-insights.js      Social page navigation, reporting dashboard and Admin setup links
      social-reader.js        Authenticated feed reader and manual refresh controls
      social-reader-today.js  Today edition history, preferences and controls
      social-reader-watch.js  Watch views, controlled player and provider actions
      social-reader-book-content.js Canonical rich chapter rendering and anchors
      social-reader-book-tools.js Book reader controls and annotation presentation
      social-reader-library.js Book library, collections and goal controls
      reader-media.js         Podcast media controls, offline cache and browser capabilities
      site-analytics.js       Existing GA4 reader views and qualified engagement events
      agent-task-recovery.js  Agent SSE reconciliation and bounded terminal recovery
      chat-history-state.js   Durable conversation resume and model-history reconstruction
      response-language.js    Shared per-turn EN/NL language detection for server and browser
      native-execution-details.js Collapsed, silent, lazy OpenClaw activity disclosure
      embedding-status.js     Truthful indexed/total RAG status presentation
      admin.js                Admin panel logic
      githubAdmin.js          Unified GitHub integration settings and read-only access checks
      account-security.js     Local MFA/passkey/recovery enrollment and system access-token management
      scene.js                Three.js 3D scene
      frost/
        config.js             AI config loader
        FrostState.js         Voice state machine (idle/listening/thinking/speaking/...)
        speechChunker.js      Splits a streaming answer into speakable sentences
        speechPipeline.js     Overlaps TTS synthesis with playback, in order
        sttStream.js          Streams mic audio to Whisper for live partials
        frostNameMatch.js     Tolerant, bounded match for Frost's name in a transcript
        PreListener.js        Pre-conversation listener: speech energy, then confirm by transcript
        AudioHub.js           Single shared microphone and AudioContext pool
        FrostModes.js         Ambient / conversation / command-center derivation
        Frost.js              Frost UI controller
        experienceEnvelope.js Bounded untrusted visible-UI context selection
        nativeComposer.js     Native draft, attachment and media-input controls
        mediaCapture.js       Bounded screen/camera snapshots and capture lifecycle
        dictation.js          Draft-only local transcription and cancellation
        mediaModelPolicy.js   Explicit native image-capability selection
        codeWorkspace.js      Native project editor, views and unsaved draft preservation
        markdownWorkspaceWidget.js Agent workspace browser and floating Markdown editor
        mediaWidgets.js       Unified Spotify/Sonos library and device playback
        spotifyBrowserPlayer.js Shared opt-in Spotify Web Playback SDK player
        floatingWidgets.js    Detachable music widgets with account-owned geometry
        dockedResize.js       Docked pointer sizing, cancellation and keyboard controls
        nativeBrowser.js      Native OpenClaw screenshot window and explicit controls
        nativeReplyMedia.js   Native image, audio, video and file reply rendering
        chatModeBar.js        Accessible Chat / Agent segmented routing control
        persona.js            Shared public-safe Frost writing and voice persona
        sourcePolicy.js       Shared current-turn public-source restriction and research intent
        agentWidgets.js       Per-agent snapshots and Grid component navigation
        homeAssistantWidget.js Compact HA badges and authenticated auto-refresh
        homeAutomationWidgets.js Native Lights, Energy and multi-vehicle renderers
        homeAutomationConfig.js Shared bounded personal Home Automation presentation schema
        homeAutomationEditor.js Focused native widget panels, preview and revision-backed apply
        homeAutomationRuntime.js Shared Companion polling and native Security/domain lifecycle
        homeAutomationHeart.js Home-page integration with existing widget placement settings
        homeSecurityModel.js   Honest mapped coverage, alarms, openings and security state
        visualWidgets.js      Bounded routing and Curator galaxy widget lifecycle
        controlWidgets.js     Five native control cards, evidence views and theme-aware presentation
        controlWidgetScene.js Shared bounded GPU scenes with accessible SVG fallback
        widgetContext.js      Chat-intent mapping for contextual widget reveal
        widgetGrid.js         Inline spanning placement within independent widget columns
        widgetLayoutStore.js  Account layout restore, serialized saves and local recovery
        VoiceController.js    Voice recording & playback
        WakeWordDetector.js   ONNX wake word inference
        wake-word-processor.js AudioWorklet processor
    models/
      wakeword/               (git-ignored: written by wakeword/frost-export.js)
        melspectrogram.onnx   Mel-frequency model
        embedding_model.onnx  Feature extractor
        frost.onnx            Wake word classifier
    uploads/                  User-uploaded files
    utils/
      linkedinFormatter.js    LinkedIn post formatting (shared with lib/)
      socialIcons.js          Contact icon SVGs, choices & derivation (shared with lib/)
      linkUrl.js              Link-scheme allow-list for stored & rendered hrefs
      postGallery.js          Post image allow-list & inline gallery normalisation
      modalFocus.js           Dialog focus trap, background inerting and restoration
      siteTime.js             Site-wide timezone, clock format and wall-time scheduling

  scripts/
    athena-existing-driver.js Explicit reviewed external-DB deployment driver; no automatic adoption
    athena-host.js            Host-only named checkpoints, updates and full-state recovery
    athena-install.js         Generic opt-in installation artifacts and verified bootstrap
    frost-workspace-reconcile.cjs Copy-only, dry-run-first reconciliation of an installed native workspace
    frost-onboarding.cjs      Selected disabled board jobs and sandbox-preserving native browser checks
    audit-exceptions.js       Time-boxed npm audit exceptions for unpublished fixes
    validate-athena-lifecycle.js Explicit disposable Linux Docker lifecycle acceptance
    check-server-js.js         Compile server/tool syntax without executing services
    ci-fast.js                 Total-budget fast CI supervisor and stage timings
    fast-unit-tests.js         Bounded pure-function allowlist for PR iteration
    aggregate-turn-timing.cjs  Privacy-safe per-stage turn/tool timing aggregation
    offline-unit-guard.js      Fail fast suites on network/server/process attempts
    validate-schema.js         Apply SQL twice in disposable offline PostgreSQL
    scan-secrets.js            Scan Git-tracked/unignored text with masked output
    compare-site-surfaces.js  Private site surface export and sanitized comparison CLI
    configure-openclaw-searxng.js Idempotent official OpenClaw SearXNG installer and validator
    openclaw-native-cli.cjs   Private PG-backed connection settings for the native operator CLI
    keeper-native-knowledge-sync.js Stock Knowledge metadata capture, durable pending recovery and exact Keeper projection verification
    keeper-nomic-inventory.js   Read-only Keeper source-vector versus active-visible count comparison
    keeper-nomic-cutover.js     Quiesced all-owner Nomic reindex and deterministic source/target coverage proof
    keeper-vector-fingerprint-audit.js Read-only stored versus historical-revision fingerprint counts
    keeper-embedding-stage.js   Bounded generation staging and read-only verified seed export/inventory
    install-git-hooks.js      npm `prepare`: installs husky's hooks and verifies it
    release-as.js             prebump hook: honours a Release-As commit footer
    deploy-drift.js           Decides if the production gap contains anything that can execute
    uploads-audit.js          Dangling image refs (fatal), unreferenced files and md5 duplicates
    asset-version-collision-guard.js  PRE-MERGE (CI, pull_request only), not a unit
                              test: reads the CURRENT tip of origin/main and
                              refuses any ?v= number this branch claims for a
                              CHANGED asset that the tip already serves. It is
                              outside test:unit on purpose -- it needs a remote
                              ref, and the merge base is not the publish point,
                              which is exactly why tests/static-asset-versioning.js
                              cannot see the defect. Fails loudly, never
                              vacuously: if either side parses zero references it
                              THROWS, because a wrong pattern and a real absence
                              are indistinguishable. Unit-tested by the
                              asset-version-collision suite listed under tests/
    deploy-snfx-5.0.sh        Deploys to the NAS, refusing payloads that would eat live data
    rollback-snfx-5.0.sh      Restores a preserved image; which one is parameterised

  docs/
    athena-instance-boundaries.md  Platform/instance classification, implicit-setting migration and rollback limits
    agent-fabric.md           Direct/Agent modes, APIs, persistence and operations
    frost-reference-architecture.md  Current Frost target architecture
    openclaw-gateway.md       Measured gateway protocol and agent integration
    openclaw-searxng-plugin.md Official plugin activation, validation and rollback
    frost-command-center.md   How the three modes work, and how "off" is enforced
    social-reader.md          Feed reader operation and current limitations
    releases/
      snfx-5.0-rollback.md    Two rollback levels, and which one answers which fault

  social/
    index.js                  Social module init
    router.js                 Social API routes (auth-gated)
    reader.js                 Feed parsing, guarded fetching and user-scoped reader routes
    readerBookProviders.js    Opt-in OPDS and English dictionary provider routes
    readerMedia.js            Additive per-show settings and validated podcast metadata routes
    readerWatch.js            Account-scoped Watch state and bounded provider metadata
    readerTv.js               Opt-in account-scoped public TV lineup, guide and HLS proxy
    db.js                     PostgreSQL pool & schema migrations
    queue.js                  BullMQ worker (concurrency: 3)
    ws.js                     WebSocket handler (rate-limited)
    crypto.js                 OAuth token encryption at rest
    providers/                Platform integrations (LinkedIn, Instagram)

  tests/
    full-checkpoint-deploy.js Signed checkpoint, archive and restore-dry-run guards
    board-framework.js       Board persistence and HTTP controls
    camera-live-streams.js    Pinned camera transport, cancellation and stream cleanup
    agent-cancellation-contract.js Agent cancellation contract
    chat-provider-policy.js  Chat provider policy
    frost-presentation-boards.js Native presentation boards
    keeper-acceptance-safety.js Keeper acceptance safety
    keeper-readonly-role.js  Keeper SQL-reader ACL denial proof
    login-csrf.js            Login CSRF protection
    model-efficiency.js      Model efficiency controls
    native-continuity-journal.js Native continuity journal
    native-inventory-bindings.js Native inventory bindings
    native-task-continuity.js Native task continuity
    native-turn-id.js        Native turn identifiers
    openclaw-browser-install.js Pinned browser installer archive and architecture guards
    openclaw-github-cli-prerequisite.js GitHub CLI prerequisite
    openclaw-github-contract.js GitHub tool contract
    openclaw-native-tool-progress.js Native tool progress
    conversation-model-modes.js Native model selection and persistence
    envoy-scheduler-draft.js ENVOY scheduler drafts
     envoy-draft-executor.js ENVOY draft executor native binding
    exec-policy-rebuild.js   Native execution policy rebuild
    frost-admin-runtime.js   Admin runtime load/save controls
    frost-background-tasks-flag.js Background task setting defaults and resolution
    frost-background-task-speech.js Idle-aware background task speech delivery
    frost-background-tasks-wiring.js Background task UI and server wiring
    frost-install.js         Opt-in native installer packaging, workspace reconciliation and private lifecycle isolation
    frost-onboarding.js      Selected-job receipts, no-replay, shared locks and browser rejecting controls
    frost-hologram.js        Shared hologram rendering
    frost-effects.js         Effects ledger crash recovery, reconciliation and no-blind-retry controls
    frost-widget-calendar-policy.js Owner test Calendar policy and transactional lock controls
    frost-native-entry.js   Native chat and voice admission
    frost-calendar.js       Calendar reads, settings, native commands and selection lifecycle
    frost-request-journey.js Native request journey projection
    frost-runtime-presentation.js Native widget presentation
     household-fast-path.js  Household fast path template and receipt controls
     frost-ingress-weather.js Native weather ingress admission
     turn-router.js         Rule-based ATHENA ingress routing and normalized intent
    frost-visual-audio.js   Visual audio projection
    graph-explorer-ui.js    Stable six-perspective geometry and bounded visual evidence
    installation-defaults.js Generic installation defaults and missing configuration
    instance-config-portability.js Generic defaults and saved instance identity/entity round trips
    instance-presentation.js Instance appearance and theme controls
    instance-settings-persistence.js Instance settings migration and persistence
    keeper-chat-context.js  Selective deadline-bounded private Keeper recall
    keeper-composed-acceptance.js Disposable composed Keeper integration
    keeper-content-discovery.js Content admission, native batch bounds, provenance, authority and Off controls
    keeper-discovery-postgres.js Disposable PostgreSQL completion, abort and reconciliation controls
    keeper-extensions.js    Keeper graph/vector contracts
    keeper-embedding-seed.js Insert-only staged-vector intersection, partial reuse and failing provenance/race controls
    keeper-nomic-cutover.js Nomic cutover stage-only guards and all-owner reindex contract
    keeper-vector-fingerprint-audit.js Historical revision fingerprint audit uses revision number from the joined revision, counts only
    keeper-graph-rebuild.js Disabled staging-only graph rebuild worker contracts
    keeper-graph-sync.js    Keeper graph synchronization lifecycle controls
    frost-graph-activity.js Read-only activity signal and legacy Chat proxy controls
    keeper-image-compatibility.js Disposable database image compatibility
    keeper-inventory-sources.js Keeper inventory source controls
    keeper-inventory.js     Keeper inventory contracts
    keeper-knowledge-projection.js Native Knowledge capture, eligibility, exact graph proof and replay controls
    keeper-native-unifi-refresh-postgres.js Disposable native UniFi refresh
    keeper-native.js        Native Keeper integration
    keeper-native-package.js Isolated complete Keeper import and rejecting old-package dependency control
    keeper-turn-proposals.js Native turn proposal isolation and validation controls
    keeper-review-ui.js     Owner review controls and indexing retry
    keeper-source-boards.js Exact source-generated Keeper facts, immutable snapshots, authority and receipts
    keeper-ontology.js      Keeper ontology controls
    keeper-real-gateway-acceptance.js Isolated real Gateway Keeper integration
    keeper-structured-knowledge.js Structured Keeper knowledge
    native-composer.js      Native draft, attachment and media-input composer
    media-capture.js        Capture bounds, dictation and stale-callback controls
    media-model-policy.js   Native image metadata, eligible selection and rejecting controls
    native-execution-details.js Exact-run activity, bounded redaction and lazy silent UI
    native-conversations.js   Native session mapping, history, archive and selected-agent controls
    frost-experience-context.js Experience and bounded native work-context isolation
    frost-experiences.cjs     Forge board, native activity and request-envelope contracts
    frost-experiences-browser.cjs Disposable real-browser project editor and preview acceptance
    forge-board.js           Forge board mapping and health evidence
    forge-settings.js        Forge settings defaults and readiness evidence
    github-integration.js    Shared credential selection, conflicts, removal and Admin controls
    code-workspace.js        Native Quick project diff controls
    native-reply-media.js     Native media delivery, persistence, downloads and rejecting controls
    openclaw-runtime-patches.js Generic native patch and transactional preflight controls
    openclaw-tool-replay.cjs Native terminal argument decoding and wrapper controls
    openclaw-tool-parser-replay.py Offline installed parser qualification
    openclaw-browser-install.js       Pinned Browser installer checksum and refusal controls
    openclaw-conversation-recovery.js Native conversation recovery
    openclaw-conversation.js Native conversation transport
    voice-mind-split.js      Requester-bound voice handoff and resident service contracts
    openclaw-copilot-auth.js Paired provider authentication
    openclaw-keeper-native.js Native Keeper tool contracts
    openclaw-models.js      Native model catalogue
    openclaw-native-candidate.js Native runtime candidate controls
    openclaw-native-cli.cjs   Authoritative settings and fail-closed native operator transport
    pre-listener-lifecycle.js Voice pre-listener lifecycle
    pulse-source-boards.js   Exact paired PULSE publication, source clocks, native authority and no replay
    context-pressure-runtime.cjs Foreground context-pressure boundary and pinned runtime transformation controls
    stale-actions.js        Stale action controls
    static-html-cache.js   HTML cache policy
    transcription-language.js Transcription language controls
    admin-navigation.js      Grouped Admin navigation and Integration disclosure contracts
    admin-accounts.js        Disposable PostgreSQL bootstrap, account rotation, scoped Microsoft settings and inventory UI contracts
    account-security.js      Signed WebAuthn, encrypted TOTP, recovery replay and scoped HTTP/MCP persistence/revocation
    auth-session-consistency.js Shared authentication, stale-response fencing and expiry contracts
    auth-session-browser.cjs Isolated browser acceptance for Frost/site sessions and verification failures
    agent-board-context.js   Canonical agent detection, board isolation, bounds and OpenClaw injection
    agent-responsibility-projection.js Closed privacy projection, prompt denial and 50-run clean streak
    agent-responsibility-projection.mutations.js Must-fail controls for detection, schema and denial guards
    shared-knowledge.js      Knowledge manifests, trust isolation and retrieval wiring
    agent-execution-contracts.js Mandates, operation ownership, approvals and receipt validation
    echo-passive-monitor.js  Passive voice anomaly monitoring and asynchronous task routing
    approval-return-contract.js Action classes, immutable bindings, redaction and visible approval UI
    approval-return-contract.mutations.js Approval bypass, drift, leakage and generic-denial controls
    hearth-messaging-contract.js Signal refusal, preview and closed status projection regressions
    hearth-office-read.js    Exact entity opt-in, separate MCP route, read-only controls and projection
    communications-native.js Native message reads, approval and status-only readiness controls
    apple-integration.js     Personal account consent, existing registration reuse and Apple integration boundaries
    communication-calendar.js Shared Calendar revisions, bounded discovery and verified writes
    communication-contacts.js Reviewed contact transfers and durable recovery controls
    contacts-quality.js     Browser contact quality, duplicate grouping and Apple review controls
    communication-corpus.js Bounded synchronization, retention and historical retrieval
    communication-dashboards.js Provider-aware Calls, Messaging and shared To Do behavior
    communication-mail.js    Mail reads, attachments and one-use reviewed sending
    communication-messaging-supervisor.js Signal receiver supervision, private configuration and restart controls
    communication-module.js Module admission, personal-board retention and history retirement controls
    agent-task-recovery.js   SSE failure reconciliation, polling and exactly-once terminal delivery
    ai-provider-name.js       Configured provider display names and env fallback
    chat-model-selection.js   Stale models, provider mismatch and explicit availability failures
    browser-client-wiring.js  Explicit browser dispatch, floating controls and mobile layout
    browser-compose-isolation.js No host port, mounts or privileged integrations
    browser-policy.js         Private-network blocking and action approval classes
    browser-task-client.js    Worker authentication and per-user task ownership
    browser-task-followup.js  Existing-task correlation, ordered actions and truthful results
    browser-task-polling.js   Visibility cadence, single-flight requests and idle shutdown
    chat-history.js           Owner isolation, persistence, bounds and cross-mode resume
    session-archive-admin.js Admin archive review, one-use application and fail-closed native safety
    chat-history-intent.js    Async latest-intent navigation and create/write races
    client-abandonment.js     Normal HTTP completion versus genuine browser abandonment
    frost-widget-backend.js   Catalogue sanitising and honest metric aggregation
    frost-widget-catalog.js   Catalogue, Admin controls and widget rendering contracts
    frost-calls.js            Reviewed briefs, single dial admission, native outcomes and Calls widget
    frost-widget-persistence.js Account isolation, conflicts, recovery and save lifecycle
    widget-interactions.js    Docked dimensions, theme rotation and usage refresh deadlines
    widget-presentation-binding.js  Catalogue-wide presentation invocation lifecycle
    frost-agent-widgets.js    Per-agent metrics, freshness, lifecycle and Grid navigation
    control-widgets.js        Native control evidence, freshness, caching and unavailable-source contracts
    control-widgets-browser.cjs Disposable Frost dashboard, light/dark controls and Browser form acceptance
    infrastructure-devices.js NAS and UniFi device configuration, telemetry and update controls
    home-assistant-widget.js  Exact HA entities, unavailable counts and fresh-read regression
    home-automation-config.js Encrypted Companion configuration, origins and serialized persistence
    home-automation-backend.js Semantic projections, strict controls and module settings ownership
    home-automation-widgets.js Native lighting, signed energy and generic vehicle parity
    home-automation-ui.js     Personal editor, Security coverage and camera presentation
    markdown-workspace.js    Workspace Markdown boundaries, save conflicts and floating editor
    media-widgets.js         Native music validation, default targets and command contracts
    spotify-browser-playback.js Browser Spotify PKCE, private token custody and SDK controls
    native-browser.js        Native Browser ownership, HTTP, frames and UI controls
    writing-assistant.js      Local-only model, security, editor wiring and draft behavior
    unraid-metrics.js         GPU/pool parsing and private Compose wiring
    security-check.js         Asserts the Security Measures list above
    site-test.js              End-to-end site checks
    site-rag.js               RAG permissions, prompt framing, compatibility, sync, citations
    site-section-compare.js   Stored-section comparison and source inventory controls
    docker-build-context.js   COPY sources survive .dockerignore
    redis-defaults.js         Redis defaults & compose topology
    compose-db-endpoint.js    No hardcoded DB endpoint in compose environment:
    compose-bind-address.js   Bind address & Kometa host paths come from .env
    readme-layout.js          This structure tree matches the repo
    measure-first-three-chat-turns.js Content-free SSE terminal and measurement failure controls
    csp-external-origins.js   CSP permits every fetched external origin
    ws-origin.js              WebSocket origin allowlist
    websocket-session-store.js  HTTP and WebSocket auth share one session store
    social-ws-isolation.js    Canonical user targeting; no cross-account events
    social-auth-boundary.js   /social mount-level auth
    social-insights.js        Offline provider contracts, identity cache, visuals and reader events
    social-insights-admin.js  Provider-isolated Admin report settings, failure controls and field help
    social-insights-http.js   Isolated actual-router auth, credential storage and masking controls
    social-reader.js          Feed parsing, guarded fetch and per-user persistence controls
    social-reader-articles.js Rich article anchors, annotations, policies and saved URLs
    social-reader-articles-ui.js Article API fixture and optional headed Reader acceptance
    social-reader-host-ui.js  Reader host fixture and optional headed floating-controls acceptance
    reader-discovery.js       Feed discovery, public-network guard and preview controls
    reader-search.js          Indexed entry search, saved views and folder transactions
    reader-ai.js              Optional AI citations, ownership, grouping and worker controls
    reader-media.js           Feed settings, chapter/transcript validation, scoped media cache and TubeQR metadata controls
    reader-watch.js           Watch ownership, provider metadata, progress and isolated player controls
    reader-tv.js              Live TV settings, bounded HLS proxy, guide and playback controls
    reader-edition-schedule.js  Local-time edition schedule and timezone boundary controls
    reader-editions.js        Bound issue migration, scheduling, controls and ownership
    reader-today-controls.js  Today issue state, preference revisions and cancellation
    social-reader-epub-rich.js Rich EPUB metadata, navigation, sanitization and archive controls
    social-reader-books-ui.js Book API fixture and optional headed rich reader acceptance
    social-runtime-honesty.js Concurrent user creation and unavailable Social data stay explicit
    social-reconcile.js       Boot reconciler behaviour
    frost-markdown-dos.js     Markdown renderer DoS guards
    frost-synopsis.js         Synopsis generation
    tts-provider-health.js    XTTS liveness probe, Kokoro fallback, FROST_ENABLED
    tts-fallback-honesty.js   Probe timeout is ambiguous not fatal; degradation is shown and clears
    tts-single-flight-queue.js  Only one XTTS synthesis on the wire at a time; a failed one
                             does not poison the queue and an idle one costs nothing
    tts-retry-safety.js       Neither TTS call site may inherit retryOnTimeout: true, which
                             turns a queued wait into a second synthesis of the same text
    provider-stream-honesty.js Shared content, terminal, error, cancellation and backpressure contracts
    sse-compression.js       Real loopback HTTP delivers tiny SSE frames before stream end;
                             JSON/text compression and no-transform opt-out remain unchanged
    openclaw-agent-chat.js    Paired OpenClaw agent RPC and honest activity labels
    openclaw-capability-scope.js Inert applied-scope receipt, binding and deny-all controls
    home-assistant-openclaw.js HEARTH-only HA routing, receipts, ambiguity and verification contracts
    openclaw-copilot-runtime.js
                              Copilot harness routing, installer and contract checks
    openclaw-local-voice.js   Local XTTS adapter output and failure contract
    openclaw-barge-in.js      Sustained-speech interruption, microphone frame forwarding,
                             acquisition-versus-recorder error attribution and failed-start cleanup
    openclaw-realtime.js      Browser relay framing, resampling and explicit failures
    openclaw-board-publisher.js Stable *-life board payloads without Scout key changes
    openclaw-signal-channel.js Safe shared Signal REST/WebSocket setup, exact send approval and rollback
    openclaw-mcp-catalogue.js Secret-planted safe projection, schema and routing drift checks
    openclaw-mcp-catalogue.mutations.js launch/config/endpoint leak must-fail controls
    openclaw-grid-tools.js   Exact read-only Network/Protect grants from the safe catalogue
    openclaw-readonly-health.js Fixed health reads, schema drift, mutation denial and additive migration
    unifi-direct.js          Direct API projections, pinned TLS, GRID grants and read/write evidence boundaries
    unifi-camera-widget.js   Native camera privacy, exact revision and snapshot receipt controls
    whisper-clean-source.js Whisper runtime source integrity and executable-payload rejection
    grid-operational-prompts.js Fifty-prompt Network/Protect routing and receipt-grounding streak
    runtime-registry.js       Runtime sanitization, Scout aliases and capability bounds
    agent-fabric.js           Durable lifecycle, queue failure and adapter failure
    agent-fabric-wiring.js    Schema, API, UI, dashboard and compatibility wiring
    openclaw-talk-voice-pipeline.js
                             Gateway deltas reach sentence TTS before final, even when
                             SSE frames split, and terminal failures stay explicit
    openclaw-gateway-status.js OpenClaw and Hermes status integration, auth controls and non-leakage
    openclaw-searxng-plugin.js Official package identity, SecretRef config and duplicate-route guard
    gateway-settings-wiring.js data/settings.json alone configures the gateway AND Hermes
                              clients: the settings->env translation is applied on the
                              STARTUP path, not only inside the admin save handler, and an
                              absent enabled flag falls through to env instead of OFF
    trusted-ip.js             Proxy / trusted-IP handling
    proxy-identity-probe.js   Hairpin vs broken forwarding; the health warning
    client-js-parse.js        Browser JS under public/ actually parses
    static-asset-versioning.js  Changed assets bump their ?v= cache key
                              (committed diff AND uncommitted working tree).
                              Judged against the MERGE BASE, which is its correct
                              scope and also its blind spot: see
                              asset-version-collision.js below for the defect that
                              is byte-identical to a correct cascade at this scope
    homepage-font-payload.js  Google Fonts families requested by index.html are
                              a subset of what the page's CSS references, and
                              no font stack is left without a requested family
    app-deployment-readiness.js    App-only readiness and native-maintenance controls
    kometa-people.js          Kometa YAML engine, validation & route hardening
    kometa-log.js             Kometa log stats, against real NAS log excerpts
    platform-updates.js       Release trust, role/CSRF/UI, durable updates, failures and clean schema
    module-deployment.js      Selected dependency recipes and guarded module reconciliation
    operator-runtime.js       Bounded privileged operator lifecycle and worker contracts
    product-modules.js        Module state, activation, admission and persistence
    service-collectors.js     Collector configuration, bounded reads and unavailable states
    curator-services.js       Curator truth states, credentials, read-only boundaries & mobile UI
    curator-pulse.js          Media Pulse evidence, consolidation, history and action confirmation
    media-executive.js        Main Media evidence, exact-item controls and excluded-tab preservation
    executive-boards.js       Council evidence graphics, urgent-item ordering and local action feedback
    council-board-evidence.js Canonical identity, bounded real reads and cross-domain gap controls
    media-workbench.js        Offline inventory, coverage, bounded reads and renderer/controller controls
    media-processing.js       Fixed worker authority, retained originals, admission and no-idle-poll controls
    media-processor.py        Offline subtitle-stage and track-plan execution controls
    kometa-manager.js         TMDb/Radarr, manifest YAML and isolated runner contracts
    kometa-runner.js           Runner status against real log errors, exit codes and image wiring
    kometa-separators.js      PNG decode/hash/path/backup and mount boundaries
    kometa-sort.js            Sort A-Z: no false dirty flag, order is stable
    kometa-galaxy.js          Media Galaxy: per-collection names and events are
                              surfaced without changing the old count contract,
                              the layout is deterministic, the sky carries no
                              invented stars, sizes or demo data, and the
                              measured animation budget drops decoration only
    kometa-galaxy.mutations.js  Grades kometa-galaxy.js by writing 14 defects
                              into the parser, route, renderer and stylesheet
                              and restoring each by SHA-256 (npm run
                              test:galaxy-mutations; not in CI)
    turn-timing-aggregate.js  Privacy-safe percentile, timeout and redaction reporting
    suite-enrolment.js        Every tests/ file runs in CI or is allowlisted
    site-time.js              Shared site timezone, clock format and persisted settings
    l-site-ui.js              Root permissions, car terminology, responsive nav and camera UI
    api-404.js                Unknown /api/* paths 404 as JSON, never the SPA
    soft-404.js               Unmatched pages 404 with a small dedicated page, not
                             200 + the homepage; must-pass controls for the real
                             routes and static assets, must-find controls for the
                             implicit-200 sendFile that caused it. Root-level
                             parameterised routes are modelled as pass-throughs
                             mounted last rather than stubbed as concrete pages,
                             so the must-fail paths are exercised WITH the
                             short-link catch-all in the request path
    api-404.mutations.js  Proves both directions of the two suites above: five
                          comment mutations that must stay GREEN, each
                          re-measuring the retired char-ratio check to show it
                          would have gone red on that input, plus eight
                          mutations of the terminal /api 404 handler that must
                          go RED
    blog-post-order.js        Blog ordering lives in metadata, not a migration
    blog-reader-typography.js Reader title/body sizes, desktop and mobile
    theme-token-shadowing.js  No stylesheet loading after ui/styles/tokens.css may
                             declare a THEMED token from a selector that still
                             applies with the light theme active, at a specificity
                             that ties or beats the light block in tokens.css. That
                             is the precondition for #233, not a symptom of it: the
                             site stylesheet re-declared --bg on a bare :root, which
                             ties [data-theme="light"] at (0,1,0) and won on source
                             order, while --text -- never re-declared -- flipped as
                             intended. Light mode shipped rgb(26,26,46) text on
                             rgb(5,5,8), 1.09:1, site-wide. Asserting a colour would
                             have caught that one token and nothing else, so this
                             asserts the structure. The accepted fix narrows the
                             selector to :root:not([data-theme="light"]); raising
                             specificity in the token sheet is REFUSED by a named
                             control, because it only moves the tie up a notch for
                             the next override to re-win. Every claim is paired with
                             a control that must come out the other way, including a
                             reconstruction of the pre-fix block that must be
                             convicted, and the engine reports how many declarations
                             it examined so a clean verdict cannot mean "read
                             nothing"
    theme-surface-contrast.js Shared light surfaces, saved/auto theme authority,
                             and must-fail contrast controls for public and Admin
    canonical-host.js         Apex redirects to the canonical www host
    command-table-fit.js      Frost board tables fit; CSS reader is sound
    compose-icon-label.js     Compose carries the icon and label metadata
    compose-stop-grace.js     Both services declare an explicit stop_grace_period
                             that outlasts the shutdown watchdog
    linkedin-embed-url.js     Only real LinkedIn ids become embed iframes
    linkedin-url-shared.js    One LinkedIn URL rule; URN->URL->embed round trip
    blog-scheduler-alignment.js  LinkedIn URL write-back guard; shared blog title
    scheduled-blog-goes-live.js  A scheduled cross-post's blog row is published
                             when the worker publishes the social post; idempotent
                             across retries and never re-dates an existing post
    social-no-double-post.js  A platform that already published is never published
                             to again -- the guard is read back from publish_logs,
                             so it survives a worker crash and a Redis flush; a
                             'published' row for a named platform is the proof, with
                             or without a provider id, because LinkedIn can accept a
                             post and return none; one failing platform no longer
                             aborts the others
    social-no-double-post.mutations.js  Mutation harness for the above; 14 defects,
                             all caught. Records which checks die BY NAME and verifies
                             every restore by SHA-256. It earned its keep twice. First
                             run: M8 reported CRASH rather than KILLED, because a check
                             indexed into an array the mutation had emptied -- a
                             non-zero exit with no red set says nothing. Second: the
                             original guard required a provider-issued id to suppress
                             a re-send, and M3/M13/M14 showed that rule was THREE
                             mutually-masking layers deep, so no single mutation could
                             kill it behaviourally. That masking was hiding a real
                             duplicate, since LinkedIn issues no id when both header
                             candidates are absent. The rule is now one layer and each
                             of M3/M13/M14 kills on its own.
                             Run: npm run test:no-double-post-mutations
    blog-gallery.js           Inline gallery is site-only; LinkedIn output unchanged
    admin-gallery-editor.js   The post editor's four gallery controls -- add, caption,
                             reorder, remove -- driven through their real listeners in
                             a vm over a hand-written DOM, not by calling the functions
                             directly, because the event wiring is the part that breaks.
                             Every assertion gets its own fresh fixture so a failure
                             names one control rather than a cascade
    admin-gallery-editor.mutations.js  Mutation harness for the above; 19 defects, all
                             caught. Its first run earned its keep three times over: it
                             found ADD_CLEARS_INPUT asserting a value the shim never set
                             (green with the reset deleted), NO_INNERHTML scanning a
                             region regex that stopped before the code it was meant to
                             cover, and a caption mutant no gesture can reach -- every
                             mutation re-renders, so index-binding and item-binding are
                             behaviourally identical today. That last one is asserted in
                             the source and said to be structural rather than dressed up
                             as behavioural. Run it when the gallery editor changes:
                             npm run test:gallery-editor-mutations
    uploads-volume.js         Uploads outlive a rebuild; the mount is not optional
    uploads-durability.js     An absent mount refuses the write instead of losing it silently
    ai-chat-options.js        reasoning_effort is always sent; 'none' is not absent
    model-warmer.js           Warm-ups stay harmless when the model server is down
    llama-source.js           Endpoint and credential admission, migration maps, guarded apply/rollback and stock protocol controls
    graceful-shutdown.js      The SIGTERM listener really registers, and a hook that never settles still exits 143 rather than hanging into a SIGKILL
    frost-reasoning-wiring.js server.js still calls the fix; no LAN leak; 0.85 default
    scene-loader-gating.js    Loader waits for the fox instead of a 400ms guess
    scene-october-visual-baseline.js  October 1 fox, volumetric light, displaced background, and dark composition values
    frost-command-center-flag.js  Feature flag: default OFF, stored false wins
    frost-state.js            Frost voice state machine transitions
    frost-command-center-wiring.js  The flag stays wired; /api/version exists
    speech-chunker.js         Sentence splitting: decimals, abbreviations, streaming
    speech-pipeline.js        TTS ordering, overlap and interruption
    elevenlabs-speech.js      Speech API contracts, Azure backup deadlines, secrecy and preserved providers
    streaming-stt.js          Framing, PCM16, silence is sent, transcript replaces
    speech-emoji.js           Emoji are not spoken, but stay in the transcript
    frost-streaming-speech-wiring.js  Streaming speech stays wired in VoiceController
    wakeword-training-integrity.js  Training split, labels and loss stay correct
    audio-hub.js              One microphone, reference counted
    audio-hub-wiring.js       Every audio path goes through the hub
    wakeword-models-tracked.js  The ONNX graphs live in git, not just the NAS
    frost-modes.js            Mode is derived from the flag, never assigned
    frost-command-center-modes-wiring.js  The 5.0 surface stays wired and stays off
    release-as-hook.js        Release-As footers reach the version bump, not just the changelog
    voice-endpointing.js      End-of-utterance windows and a poller that survives a hidden tab
    voice-acceptance.js       Acceptance corpus, private session and evidence controls
    voice-acceptance-browser.cjs  Isolated fake-microphone transcript attribution
    deploy-rollback-scripts.js  Deploy and rollback guards, and the LF line-ending policy
    frost-visual-states.js    Every state is producible, styled and scoped
    frost-classic-script-scope.js  Classic scripts share one scope and must not collide
    frost-markdown-escaping.js  Chat markdown escapes HTML and allow-lists link schemes
    frost-error-honesty.js    A refusal is never reported as an outage; streamed OpenClaw
                              context overflow stays distinct from network, auth and timeout
    frost-activity-honesty.js  Rail durations are measured; the orb is never driven by random
    frost-telemetry-honesty.js  Site telemetry and voice activity rows show only measured values, never a fabricated fallback
    frost-weather.js          Weather settings, forecast route, and command-centre widget
    frost-clock.js            Timezone-aware live clock context and deterministic current-time answers
    frost-simple-commands.js  Local greeting, identity and clock replies preserve routing gates
    frost-lifecycle-projections.js  Default-off lifecycle normalization, dedupe, privacy and projection wiring
    frost-chat-mode-bar.js    Chat / Agent routing bridge, keyboard behavior and responsive styling
    mobile-compatibility.js   Mobile viewport, safe-area, overflow and touch-target contracts
    login-modal-accessibility.js Dialog semantics, focus trap, inert background and restoration
    frost-pulse-honesty.js    Stack Pulse renders measured vitals only; an idle queue and a dead feed never look the same
    frost-pulse-honesty.mutations.js  Breaks the pulse panel fifteen ways and requires the honesty suite to catch every one
    status-indicators.js      Shared truthful status semantics, configuration distinction and reduced motion
    architecture-status-honesty.js  Grid dots are live/down/unknown and never green by omission; Loki absence is never `down`; the MCP hub is identified by payload, not list position
    speech-evidence.js        Silence never becomes a user utterance; the gate is acoustic
    speech-evidence.mutations.js  Breaks the decoder-loop rule six ways and names the
                             checks that catch each one
    voice-conversation-bound.js  One wake word may not hold the microphone open forever
    voice-chat-retry-safety.js  A chat turn that times out is never dispatched twice; an
                             abandoned turn is cancelled at the gateway instead of
                             running on to completion unread
    voice-far-field-instrumentation.js  Distance is measured and reported, never used as a gate
    mic-constraints.js        Every recording path requests echo cancellation, noise suppression and AGC
    turn-acoustics.js        Every turn leaves a sanitised record; nothing gates on it
    turn-acoustics.mutations.js  Mutation harness for the above; 12 defects, all caught
    transcribe-source-census.js  Every caller of the transcribe route names itself in the log
    log-corpus-durability.js  The voice corpus survives log retention, the row cap and
                             the admin Clear All button; must-fail controls both ways
    log-preview.js            Log previews keep both chunk boundaries, escape control chars
    tts-reveal-timer.js       Runs the real reveal against a fake clip: no text is ever lost
    tts-single-flight.js      Only ONE TTS synthesis may be on the wire at a time (xtts-api-server
                             serves one caller another caller's audio when two overlap), AND
                             prefetch must survive: asserts maxInFlight===1 and overlaps>=1
                             together, so a "fix" that goes strictly sequential and reintroduces
                             dead air fails too
    xtts-concurrency-regression.js
                             NOT in test:unit -- needs a reachable disposable endpoint, and FAILS ON PURPOSE
                             against production until a serialising mutex ships in the adapter.
                             Fires two different texts concurrently and asserts both return 200
                             AND differ. Set XTTS_REGRESSION_URL to the disposable endpoint,
                             then run node tests/xtts-concurrency-regression.js.
    voice-turn-state-and-chunk-spacing.js
                             `transcribing` must not span the chat dispatch (it once
                             showed for 53.3 s against 779 ms of real STT), and the
                             separator between two spoken chunks must survive
                             reassembly ("sadness.It's also" was the owner's report)
    voice-turn-state-and-chunk-spacing.mutations.js
                             Mutation control for the suite above: 6/6 killed, covering
                             the shipped bug AND the over-correction. Enrolled in
                             test:unit rather than excluded, because unlike the other
                             mutation harnesses it writes only to a temp directory and
                             never mutates tracked source
    search-dispatch-once.js   doSearchThenChat dispatches the chat turn exactly once on
                             every path, doChat carries its own re-entrancy guard that
                             is deliberately NOT isStreaming (already true before the
                             search), and a rendering failure is not reported to the
                             user as a search failure
    search-dispatch-once.mutations.js
                             Mutation control for the suite above: 7/7 killed. It
                             found that restoring the ORIGINAL .then().catch() shape
                             survived every behavioural test, because the new guard
                             refuses the second dispatch on its own -- so the promise
                             shape is now asserted lexically too. Enrolled in
                             test:unit rather than excluded: it points the suite at a
                             mutated copy in os.tmpdir() via SEARCH_DISPATCH_SRC and
                             never writes to tracked source
    frost-search-deadline.js  A search that never answers must not cost the user their
                             question. The fetch to /api/ai/search had no deadline, and
                             the careful promise chain around it only ever handled a
                             promise that SETTLED -- a hang reached no handler at all,
                             so doChat() never ran and the composer stayed wedged until
                             a reload. Also guards the distinction between a timeout and
                             a failure (errors.js: a timeout is not evidence of failure)
                             and, through the slow-but-in-time arm, that the deadline
                             has not been tightened into a feature deletion
    frost-search-deadline.mutations.js
                             Mutation control for the suite above: 9/9 killed, including
                             "tighten the deadline to 1ms" -- the defect that bounds
                             every hang while cutting off every healthy search, with
                             nothing looking broken because the turn still answers. That
                             mutant was at first killed only by an assertion about the
                             CONSTANT, because the slow arm advanced the fake clock by
                             SEARCH_DEADLINE_MS - 1 and so could never observe the
                             deadline changing; the arm now uses an absolute
                             SLOW_RESPONSE_MS. A mutant killed for the wrong reason
                             looks exactly like one killed for the right reason.
                             Enrolled in test:unit: mutates a copy in os.tmpdir() via
                             SEARCH_DEADLINE_SRC, never tracked source
    frost-search-body-deadline.js
                             A deadline named for the whole request that only bounded
                             half of it. SEARCH_DEADLINE_MS bounded the fetch() promise
                             SETTLING -- which happens when the HEADERS arrive -- and the
                             timer was cleared there, leaving response.json() awaited with
                             nothing watching it. A SearXNG that answers 200 promptly and
                             then trickles the body was outside the guard entirely, and
                             that is the likelier hang, not the rarer one. The suite's
                             fake settles headers and body INDEPENDENTLY, because a fake
                             that resolves the whole response at once cannot tell this
                             defect apart from having no deadline at all, and would pass
                             against the unfixed code. The helper is lifted under EITHER
                             name (searchJsonWithDeadline or the older
                             searchFetchWithDeadline) so the suite RUNS against pre-fix
                             source and fails on behaviour rather than on a missing symbol
    frost-search-body-deadline.mutations.js
                             Mutation control for the suite above: 7/7 killed. Mutates a
                             copy in os.tmpdir() via SEARCH_BODY_DEADLINE_SRC, never
                             tracked source
    frost-search-context-bound.js
                             Search results are evidence, and evidence was being kept
                             forever. Each web-search turn pushed ~1.4-2.4KB into
                             chatHistory permanently, and the whole history is resent every
                             turn -- so the cost was never paid once, it was paid again on
                             every turn that followed, compounding for the life of the
                             conversation. This is the measured reason search is not on by
                             default. The suite drives real multi-turn conversations
                             through the shipped sendMessage() and asserts the total stays
                             under an absolute ceiling at ANY search density. Note the arm
                             comparing 12-turns/4-searches against 60-turns/30-searches was
                             WRONG and is gone: a denser conversation legitimately holds
                             more blocks inside a still-full recent window, which is a
                             different ceiling, not a rising one. Comparing densities
                             conflates "bounded" with "equal"
    frost-search-context-bound.mutations.js
                             Mutation control for the suite above: 10/10 killed. Mutates a
                             copy in os.tmpdir() via SEARCH_CONTEXT_SRC, never tracked
                             source
    searxng-request-deadline.js
                             The client deadline never bounded the SERVER. server.js called
                             SearXNG with a bare `await fetch(url)` -- no AbortController,
                             no timeout -- so a browser that gave up after 10s left the
                             socket, the upstream connection and the open Express response
                             held for as long as SearXNG felt like holding them. The suite
                             lifts the SHIPPED /api/ai/search handler and runs it against a
                             fake that can hang, trickle its body, refuse, or 500. The
                             bounded searxngSearch helper is require()d in a try/catch and
                             SUPPLIED
                             to the sandbox rather than imported at the top, so against
                             pre-fix source the handler runs its own inline fetch and the
                             suite fails on the outcome, not on a missing module
    searxng-request-deadline.mutations.js
                             Mutation control for the suite above: 10/10 killed across TWO
                             targets, which the other harnesses do not have. A perfect
                             helper that nothing calls, and a perfect call site in front of
                             a helper that bounds nothing, are both green if only one file
                             is ever mutated -- and both ship the hang. So one mutant
                             replaces the helper call in server.js with a bare fetch while
                             leaving the helper untouched. "Tighten the deadline to 1ms" is
                             killed LEXICALLY ONLY, because the sandbox overrides timeoutMs
                             with its own fake value; that is a weaker kill than the others
                             and is recorded as such. Mutates copies in os.tmpdir() via
                             SEARXNG_DEADLINE_LIB_SRC and SEARXNG_DEADLINE_SERVER_SRC,
                             never tracked source
    frost-search-toggle-state.js
                             The shipped aria-checked on the web-search switch cannot
                             silently disagree with the shipped isSearchEnabled: both
                             are parsed independently out of app.js and required to
                             match, so flipping either alone turns the suite red. Also
                             guards that all four cues (knob, colour, On/Off word,
                             aria-checked) are written from one place so they cannot
                             drift apart, and that .active is declared after :hover and
                             has its own hover rule -- without it a hovered-off toggle
                             outranked an unhovered-on one and the emphasis inverted
    frost-mcp-toggle-state.js
                             The MCP tools switch, and the one failure the search toggle
                             cannot have: the grant is PER PROVIDER, so switching the
                             picker to a provider without it must turn the FLAG off, not
                             just hide the button. Hiding alone leaves mcp:true on every
                             later turn with no visible control to correct it. Also pins
                             the shipped default OFF -- behind this switch are tools that
                             message people as him and act on his home -- and that the
                             renderer is the only thing that ever writes the element
    mcp-client-framing.js     The hub answers a POST with an SSE-framed body, so parsing
                             it as plain JSON always fails. Pins the three parsers that
                             look right and are not: splitting on "data: " breaks on tool
                             descriptions that contain it, parsing from the first "{"
                             breaks on multi-event bodies, and returning {} on garbage
                             turns a broken hub into a silently empty one
    mcp-settings-independence.js
                             The promise the admin screen makes in words: every provider
                             keeps its own configuration, and saving one never clears
                             another. Asserted key by key across every provider, plus the
                             provider list is parsed out of server.js so adding a sixth
                             CHAT_PROVIDER without deciding its MCP stance turns it red
    mcp-stream-tool-calls.js  Tool calls arrive differently on each backend: Llama emits
                             one whole call in a single delta, OpenAI fragments the
                             arguments across many. Both must accumulate to the same call.
                             Splits a recorded stream at every one of its byte offsets,
                             because a network chunk boundary falls wherever it likes
    mcp-telemetry-fail-closed.js
                             Live WhatsApp and Signal readiness requests never fall
                             through to untooled model generation when the catalogue is
                             unavailable, empty, timed out or cancelled; pins structured
                             visible terminal errors, null receipts, the read-only status
                             profile, available-tool control and optional augmentation
    mcp-telemetry-fail-closed.mutations.js
                             Must-fail controls that remove required classification,
                             pre-evidence prose suppression and failed-tool evidence
                             gating; every mutant must turn the regression suite red
    mcp-tool-loop.js          The loop terminates, and says so: the iteration cap is
                             reached visibly in-stream rather than silently, a hub that
                             dies mid-turn leaves the answer readable, a tool error is
                             rendered back to the model instead of thrown, and a tool the
                             model invented is refused by name. Post-tool and budget
                             synthesis preserve message.content, reject truncated streams
                             and propagate explicit errors without replaying tools.
                             Metadata-only round logs distinguish reasoning-only output
                             from empty, incomplete or failed output; not proof of health
    mcp-provider-gating.js    Tools attach only where BOTH gates agree -- the admin flag
                             for the ACTIVE provider and an explicit mcp:true for this
                             turn -- asserted out of server.js, because a missing
                             condition is invisible to a behavioural test on a correctly
                             configured machine. Plus: one dead hub never takes a working
                             one with it, and a duplicate tool name is dropped and
                             reported rather than silently routed to whichever came first
    direct-chat-tool-payload.js
                             Direct Chat sends every granted MCP tool by exact name, with
                             argument definitions disclosed on first use, shrinking the prompt;
                             the grant is never narrowed by
                             wording, language or history, and a deferred call is
                             disclosed unexecuted. Includes must-fail controls
    route-classifier-payload.js
                             The route classifier offers each selectable tool by exact name only
                             and maps the chosen name onto its capability profiles; unknown or
                             ungranted names route to the agent. Includes must-fail controls
    public-source-routing.js
                             Positive public research takes precedence over private routing;
                             current-user restrictions independently deny private MCP, HEARTH,
                             boards and RAG. Public-only without research grants no Search.
                             Includes quoted/supplied/negated controls, typed/spoken dispatch
                             and a fresh request path for each public search turn.
    research-source-gate.js
                             Research answers need a successful 2xx web_fetch and an exact final
                             Source line citing a fetched URL. Covers missing, malformed,
                             unfetched and success cases.
    routed-capability-evidence.js
                             Routed private reads restrict streamed answers until concrete
                             authorized read evidence arrives. Disclosure and documentation
                             do not count. Round diagnostics exclude prose, arguments and
                             ungranted model names; they distinguish discovery from execution.
                             Web grounding fails closed. The marker adds no grant
                             or hidden session state. A stale client dropping both route and
                             marker retains ordinary direct Chat behavior
                             UniFi index categories absent from returned metadata get one
                             bounded search retry, without an unfiltered catalogue dump
    mcp-request-lifecycle.js  Actual Chat MCP source carries the existing request deadline and
                             abandonment into MCP RPC; cancelled batches and rounds cannot replay.
                             Local fetch headers/body and downstream close/finish are correlated
                             with bounded metadata; privacy, failure, and abort controls.
                             Normal completion and Network/Protect namespace isolation controls
    mcp-web-grounding-isolation.js
                             Web-search context is tagged at the message boundary, kept
                             below system-policy priority and denied private MCP catalogue
                             discovery, HEARTH dispatch and tool-loop execution
    mcp-web-grounding-isolation.mutations.js
                             Must-fail controls: disable the server-owned web-search deny
                             branch and promote snippets to system role in temporary copies;
                             both regressions are detected
    shortlink-slug-safety.js  The short-link slug and destination-URL validators: the
                             reserved list is DERIVED from public/ plus the real root
                             route table (asserted non-vacuous before any membership
                             claim), the slug charset rejects rather than coerces so a
                             requested slug is never silently rewritten, and every
                             rejection section carries a must-accept control. Its
                             destination-URL section exists because the mutation
                             harness proved its absence: disabling the protocol check
                             left the suite green, since javascript: and data: parse
                             to an EMPTY hostname and were being caught by the
                             hostname check instead. The payloads that isolate the
                             protocol check all carry a real hostname
    shortlink-redirect-safety.js
                             Behavioural: stands up a real Express app, mounts the
                             REAL redirect handler over a synthetic store and drives
                             it over HTTP. A hit is 302 and never 301 (a 301 is cached
                             out of reach, which would make edit and delete silently
                             inert), every miss is a 404 and never a 200 -- the
                             soft-404 regression net -- reserved slugs fall through
                             without ever consulting the store, a store outage
                             degrades to 404 rather than 500, and a FAILING hit-count
                             write still redirects. Also asserts at source level that
                             the catch-all is mounted last in server.js, which no
                             amount of HTTP against a test app could reveal
    shortlink-store-honesty.js
                             Extracts the REAL admin.js formatters by brace-matching
                             and runs them. NULL last_used_at says "never used" in
                             words and emits no date-like text at all (new Date(null)
                             is the epoch and looks entirely plausible); a missing
                             hit_count says "not recorded" while a genuine 0 renders
                             as 0, and the schema is asserted to justify that
                             distinction. An unreachable store renders NO list, since
                             an empty one would claim the links do not exist
    shortlink-guard.mutations.js
                             Mutation control for the two suites above: 7/7 killed.
                             It found that the open-redirect guard had no coverage at
                             all. Enrolled in test:unit rather than excluded: it
                             mutates COPIES in os.tmpdir() via SHORTLINK_LIB_SRC and
                             SHORTLINK_SERVER_SRC, mirrors public/'s entry names so
                             the denylist derives for real, and verifies tracked
                             source is untouched by SHA-256 rather than by exit code.
                             An unapplied mutation is reported as a SURVIVOR, never a
                             pass
    voice-chat-provider-route.js
                             The SPOKEN chat turn routes through voiceChatProvider
                             instead of cloudProvider: absent key defaults to the fast
                             local model (and is asserted NOT to default to 'auto',
                             which would silently restore the 37.56 s openclaw path),
                             'auto' mirrors the text provider verbatim including
                             unknown values so a misconfiguration becomes a visible
                             424 rather than a substituted backend, and an explicit
                             per-request provider still wins because that branch is
                             tested first. Also pins that text chat is UNCHANGED, that
                             the option surfaces in the admin Integrations panel, that
                             X-SNFX-AI-Label stays distinct per arm, and that one
                             shared renderer (public/js/chat-failure.js) serves both
                             surfaces so a 401 stops being spoken as "Chat failed" and
                             OpenClaw context overflow is not mislabeled as no connection
    wake-profiles.js          Wake selection, model integrity, persistence and briefing boundaries
    wake-word-report.js       Keeps near-miss, consecutive-term and deaf-model failures separable
    voice-endpointing-window.js  The end-of-utterance wait is an admin setting with a
                             derived range, and is proven HONOURED by executing
                             VoiceController's real decision logic under two different
                             configured windows; also records why each turn ended
    wake-word-energy-corpus.js  Pairs RMS with the score for the same chunks, so "the model
                             cannot hear it" separates from "no signal reached it"; proves by
                             EXECUTION against a frozen copy of the pre-change decision logic
                             that the instrumentation changed no detection outcome
    voice-arm-at-load.js     The wake word could never hear anything because nothing armed
                            at page load; asserts the DECISION by executing the real arming,
                            mute and unmute regions against fakes -- acquired or not, panel
                            opened or not, track stopped or not -- with four control arms that
                            revert each part of the fix and require red
   voice-dismiss-teardown.js  Closing Frost ends the turn; the wake word survives it while
                            unmuted and is released only by mute (reverses #75, see the file)
   pre-listener-trigger.js  Guards the speech-then-confirm trigger that replaced the wake
                            word model: the ~600 ms pre-listener endpoint window is its OWN
                            constant and cannot collapse onto the 1500 ms conversation
                            window, out-of-range values are refused rather than clamped, the
                            pre-listener is suspended across BOTH speaking sites so Frost
                            never transcribes his own voice saying "Frost", Whisper is
                            forced to language 'en', name matching is asserted two-sided
                            with the known false-accept (vorst) and false-reject (frosty)
                            written down rather than hidden, exactly two paths still add the
                            panel's open class, and "nothing transcribed" never collapses
                            into "no match"
   pre-listener-trigger.mutations.js  Proves the above suite is not vacuous by applying 25
                            real regressions to the shipped sources -- collapsing the two
                            windows, dropping a pause site, removing language 'en', adding a
                            third panel-open path, saving under a key nothing reads -- and
                            requiring every one to go red; a pattern that fails to match
                            counts as a SURVIVOR, and the restore is asserted byte-for-byte
   frost-transcribing-pill.js  The "transcribing…" pill must clear. Drives the REAL shipped
                            VoiceController/PreListener/Frost modules rather than a
                            reimplementation, and asserts what the browser actually
                            observed: one snapshot per transition rather than one per field,
                            so no emission can report a state already left; that the result
                            is the last thing rendered for a cycle; that the pending pill is
                            painted on the transition, not on every matching snapshot; and
                            that a transcribe backend which never answers still ends the
                            cycle rather than hanging the listener silently
   frost-transcribing-pill.mutations.js  Proves the above suite is not vacuous by applying
                            seven real regressions to the shipped sources -- restoring the
                            per-field broadcast, reordering the two writes (the plausible
                            but wrong fix), making the pill render level-triggered again,
                            dropping the fetch deadline -- and requiring every one to go
                            red; the restore is asserted byte-for-byte
   voice-state-emission.js  The stale-snapshot CLASS behind the pill, not just the one
                            instance PR #210 fixed. `_setState` emits a full snapshot per
                            FIELD written, so any two consecutive writes emit twice and the
                            first emission carries the OLD value of the second field --
                            false, not merely redundant. Structural half: no two consecutive
                            `_setState` calls anywhere in VoiceController.js, which covers
                            the five sites no browserless driver can reach, plus a guard that
                            PreListener._setState keeps its equality early-return.
                            Behavioural half: drives the REAL shipped VoiceController through
                            four reachable transitions and asserts each emits exactly one
                            snapshot whose first emission already reports every field the
                            transition wrote. Deliberately does NOT require an equality guard
                            on _setState -- `wakeWord` is derived at emit time and Frost.js
                            repaints the Realtime meter from live WebSocket readyState, so a
                            key-level guard would suppress snapshots whose other fields changed
   voice-state-emission.mutations.js  Proves the above suite is not vacuous by reverting each
                            of the nine conversions in the shipped source and requiring every
                            one to go red, counting the run of four as three stale snapshots
                            rather than two. For the four sites the driver reaches it demands
                            a BEHAVIOURAL check fail by name, so the structural sweep cannot
                            mask a decorative driver; the per-field `_setStates` control fires
                            the behavioural half alone. Restore asserted by SHA-256
    voice-audio-scheduling.js  _playAudioQueue schedules with a real lead and counts
                             underruns instead of swallowing them; _stopAudioPlayback
                             stops every already-scheduled BufferSource on barge-in,
                             one throwing node cannot block the rest, and onended is
                             neutralised first so a stale handler cannot corrupt a
                             later generation. Behavioural, against a fake
                             AudioContext; must-fail controls for the stop loop, the
                             lead, and the underrun counter
    state-tiers-agree.js     CSS, STATES and stateFromFlags must reconcile; unreachable states are named
    state-tiers-agree.mutations.js  Mutation harness for the above; 13 defects, all caught
    mic-denied-surfaces.js   A denied microphone must be reported as denied, not idle
    wake-word-secure-context.js  _attachWorklet's non-HTTPS branch, executed: no worklet means
                             running stays false, so the flag cannot claim we are listening
    wake-word-secure-context.mutations.js  Mutation harness for the above; 7 defects, all caught
    worklet-error-attribution.js  A failed worklet script must not be reported as a broken
                             microphone; same AbortError, different origin, different answer
    worklet-error-attribution.mutations.js  Mutation harness for the above; 7 defects, all caught
    timeout-error-attribution.js  A backend deadline is not a broken microphone, and is not
                             the user's doing; four AbortError producers, one of them ours
    timeout-error-attribution.mutations.js  Mutation harness for the above; 12 defects, all caught
    wake-word-visibility.js  A dead wake word must not render identically to a healthy
                             one; the fix for a lying meter left it silent instead
    wake-word-visibility.mutations.js  Mutation harness for the above; 21 defects, all caught
    frost-empty-tabs.js       A registered tab with zero boards is a dead end;
                             suppressed by data, so it returns on first push
    frost-role-grouping.js    A split Council role is two agent rows sharing one
                             banner, so the overview rendered two pixel-identical
                             tiles; they collapse to one tile per role_key and the
                             role view splits WORK (Scout) from PRIVATE (OpenClaw).
                             Executes the real renderers: asserts 13 rows give 9
                             tiles, that the count and the status dot are read from
                             one list so they cannot disagree, that a twin with no
                             boards shows an explicit empty state while a role with
                             no twin shows no second section at all, that a '-life'
                             key resolves to its role instead of a blank pane, and
                             that no agent row is merged and no board repointed
    code-rain.js              GPU background lifecycle, adaptive density, motion and graphics failure controls
    athena-instance-defaults.js  Fresh-instance authentication, weather and GitHub isolation controls
    frost-orb-state.js        The orb shows Frost's state, not the microphone level;
                             level and state are different signals
    frost-staleness-and-boundaries.js  A board whose producer died must not look
                             identical to one with nothing to report; plus the
                             two boundaries the site owns, with must-fail controls
    frost-board-contract.js   What Scout may publish to POST /api/frost/boards and
                             what we promise to do with it; runs the real
                             normaliser and ingest loop lifted from server.js
    frost-board-actions.js    Owner-scoped Scout/OpenClaw queue, exact Do it now
                             authorization, stale-board refusal, receipt attribution,
                             LinkedIn scheduler drafts and separate UI decisions
    frost-executive-boards.js Structured executive schema, safe links, action lifecycle,
                             narration isolation, responsive layout and planted controls
    scout-board-action-consumer.js Scout LinkedIn draft and feedback claim/ack regression
    hub-action-team.js        Employee-safe evidence, tabs, prompt edits and durable Scout feedback
    hub-scout-vault.js        Safe source projection and actual on-demand worker offline regressions
    sentinel-linkedin-draft.js SENTINEL-to-ATLAS reversible draft routing, receipts,
                             marker preservation and 50-prompt clean streak
    frost-ai-behavior-regression.js  Direct/Agent routing, MCP controls and production
                             prompt regressions stay deterministic across 58 scenarios
    public-surface-guard.js   Every anonymous /api response is scrubbed of private
                             addresses, over real HTTP; asserts no unauthenticated
                             route exits by a path the guard cannot see
    public-surface-static.js  The same property for the surface res.json cannot
                             see: express.static and sendFile bypass the guard
                             entirely, so every served file is swept on disk and
                             the admin page re-checked over anonymous HTTP
    author-sees-public-scrub.js  The author is the one person the guard skips, so
                             he is the one person who never sees what it removed;
                             the save response names the fields the public will
                             get empty, without changing what the scrub does
    author-sees-public-scrub-posts.js  The same, for the blog editor, which is
                             where prose is actually written; also pins that
                             GET /api/posts sits below the guard mount, since
                             that ordering is the whole premise of the warning
    snfx-5.0-release-gates.js  The four 5.0 gates: flag off, flag on, rollback, security
    deploy-drift-rule.js      Whether the production gap can execute; the lockfile is
                             never inert, a version bump always is
    deploy-drift-rule.mutations.js  Mutation harness for the above; 51 defects, all caught.
                             Restores the target however the run ends -- on a
                             throw, and on cancellation, which it detects via
                             the graded child's death and then exits 130, so a
                             cancelled run reads as cancelled and never as a
                             pass. REFUSES TO START (exit 3) if the target is
                             already modified, staged or unverifiable, because
                             it takes its baseline by reading that file: a
                             mutant left by a killed run would otherwise be
                             adopted as the original, restored to, and
                             certified as a clean revert. Exit codes: 0 every
                             mutant caught, 1 a mutant survived, 2 the baseline
                             was not green before mutating, 3 refused because
                             the target was dirty, 130 cancelled and restored.
                             TWO LIMITS, both measured, both deliberate. The
                             refusal is scoped to this harness's own target, so
                             it is blind to damage anywhere else in the tree,
                             including the sibling harness's target; it guards
                             its baseline, not your worktree. And being
                             git-based it is blind by construction to anything
                             gitignored -- node_modules damage produces no
                             porcelain output at all (.gitignore:2). A guard
                             that looks general is worse than a narrow one that
                             says so. Slow, and dominated
                             by machine load: three
                             completed runs measured 1700s, 6236s and 7630s.
                             Prefer no timeout; if one is required make it
                             absurdly generous. Run it alone
                             -- it mutates a tracked file, so it is unsafe to
                             run in parallel against this tree
    deploy-corroborate.js     Corroborating declared exclusions against the box:
                             parses `docker diff`, scopes it to one declared
                             tree without letting public/models swallow
                             public/models-alternative, and renders a verdict
                             that distinguishes "compared and agreed" from
                             "had nothing to compare". Pure functions, so it
                             runs in CI, which has no docker daemon for the app
    release-workflow-guard.js  The release workflow is serialised: ref-keyed
                             concurrency, queueing rather than cancelling, so
                             two pushes to main cannot interleave and tag a
                             tree that never contained the change. Measured
                             window between runs: 66s to 347s, not an instant.
                             Also pins the coupling that makes ref-keying
                             adequate -- a ref-keyed group only serialises while
                             the trigger names exactly one branch
    release-workflow-guard.mutations.js  Mutation harness for the above; 13 defects,
                             all caught. Every anchor asserts it matches exactly
                             once first -- the draft that did not silently
                             mutated the workflow's own comment, which quotes
                             the push command verbatim, and then accused a
                             working guard
    release-tag-ancestry.js   The invariant the 2026-09-14 outage violated: the
                             newest v* tag is an ANCESTOR of main, and main's
                             version in package.json EQUALS it. Distinct from
                             release-version-monotonic.js, which compares two
                             numbers and never asks where the tag points -- on
                             2026-09-14 the numbers were 5.13.2 and 5.13.1 and
                             the real damage was that v5.13.2 sat on b5351c66,
                             a commit that never reached main, because a
                             non-atomic `git push --follow-tags` landed the tag
                             after the branch update was rejected. Equality
                             rather than ">=" is load-bearing: a main that has
                             run AHEAD of every tag is the same incident with
                             the two ref updates failing the other way round.
                             Pins the correct sibling behaviour too -- a
                             test-only change legitimately cuts NO release, and
                             that must stay a pass
    release-tag-ancestry.mutations.js  Mutation harness for the above; 11 defects,
                             all caught. The states this guard rejects are
                             corrupt REPOSITORY states -- an orphaned tag, an
                             empty tag list -- which cannot be manufactured for
                             real without pushing and deleting tags on a live
                             remote, so the rule is a pure function over explicit
                             facts and the mutations are applied to it. Two
                             mutants initially SURVIVED because the fixtures
                             asserted only ok===false while a later floor also
                             returned false: the guard reported the wrong CAUSE
                             and looked correct. Fixed by asserting the reason,
                             because "ancestry was never determined" must never
                             be reported as "the tag is not an ancestor"
    asset-version-collision.js  The ?v= collision engine. When two branches
                             independently pick the SAME number for the same
                             asset, git merges the reference line with NO
                             conflict -- the incoming hunk is already satisfied
                             -- the bump evaporates, and changed JS ships behind
                             a cache key that already exists. Observed three
                             times. In one rebase style.css survived at 25 while
                             app.js?v=49 evaporated: one commit, two outcomes,
                             one invisible. static-asset-versioning.js cannot see
                             this and that is NOT a flaw in it -- a reference
                             NEVER bumped and a reference whose bump EVAPORATED
                             are byte-identical against the merge base. The
                             distinguishing information lives at the tip. So the
                             catching clause is "no claimed value equals a
                             PUBLISHED value", never "my reference changed" --
                             the second is TRUE of a dropped bump, exactly when
                             it must be false. Five floors, all mandatory: the
                             guard THROWS if either side parses zero refs;
                             counts must match; exactly N differ; every
                             difference is forward; no claimed value is already
                             published
    asset-version-collision.mutations.js  Mutation harness for the above; 19
                             defects, all caught, including the headline mutant
                             that rewrites floor 5 into "my reference changed".
                             Two initially SURVIVED and both were real gaps: the
                             fixtures never exercised the PARSER, so a version
                             leaking into the reference key went unnoticed (a
                             bump would then look like one site removed and
                             another added, collapsing floors 3 and 4 to
                             measuring nothing while staying green); and every
                             collision fixture put the colliding asset FIRST, so
                             an engine looking up claimed[0] instead of the
                             actual target passed them all
    release-version-monotonic.js  package.json must never fall behind the newest
                             tag. release.yml reads the version from package.json,
                             bumps it and tags the result -- package.json IS the
                             pipeline's only memory of what shipped, so any merge
                             that lands an older version makes every later merge
                             die on "tag already exists". #136 did exactly that
                             and the next two releases failed; #141 repaired the
                             state and this is the part that stops it recurring.
                             The mechanism is NOT a stale base silently replaying
                             an old file: measured, #136's merge-base was
                             ef714f6d, the 5.8.4 release commit itself, and the
                             downward edit was explicit and on the pull request
                             diff. It was missed because it sat inside a ten-hunk
                             rewrite of unrelated prune machinery, not because it
                             was invisible -- the blast radius of a squash is
                             every path in the diff, not the path in the title.
                             To catch it before merging, git merge-tree
                             --write-tree origin/main <head> returns the merged
                             tree without touching anything; read the version out
                             of it and compare. Refuses to run on an
                             empty tag list rather than report the green a
                             shallow checkout would produce
    ci-audit-gate.js          The dependency-audit step, extracted from regression.yml and
                             run against stubbed npm output: an exit code of 0 with
                             no report behind it is an instrument failure, not a
                             clean audit
    ci-fast.js                Split-workflow contract and failing lint/syntax/offline/secret controls
    cross-spawn-backport.js    Patched Windows batch escaping and real MCP stdio compatibility
    deploy-script.mutations.js  Mutation harness for the deploy script's front-door,
                             backup-retention and wake-word checks; 39 defects,
                             all caught.
                             Restores the target however the run ends. Until
                             this change it had no try/finally at all, so even
                             a plain exception left a mutant on disk -- a worse
                             starting point than its sibling above. Cancelling
                             it now restores and exits 130, and it REFUSES TO
                             START (exit 3) on an already-dirty target for the
                             reason given above, and shares that entry's exit
                             codes and its two stated limits: the check is
                             scoped to this target only, and is blind to
                             gitignored paths such as node_modules. Slow: completed
                             runs measured 5519s and 6643s, so prefer no
                             timeout over a tuned one, and
                             run it alone.
                             Separate from the one
                             above because that mutates pure functions, where a
                             dead function and a dead call site look identical;
                             this one reaches the caller, which is where a real
                             bug shipped
    linkedin-post-shape.js    Post shape, cover image intent, excerpt derivation
    linkedin-status.js        OAuth badge reflects the stored token, not config
    linkedin-token-expiry.js  Expired tokens refuse, never fake a refresh; schedule risk
    metric-visuals.js         Shared chart, ring, and progress animation language
    microsoft-auth.js         Microsoft sign-in boundary
    microsoft-todo.js         Native To Do receipts, account setup and Graph checklist compatibility
    navigator.js              Journey revisions, provider/privacy failures, native authority and icon-first UI
    music-logged-in.js        Music panel state for a signed-in visitor
    oauth-token-error.js      Token-exchange failures name a cause, safely
    section-heading-binding.js  Headings stay bound to their sections
    section-title-fallback.js  An empty title reads as deliberate, not as a failed save
    git-hooks-install.js      Hooks really install, and pre-commit really blocks .env
    dockerfile-prepare-script.js  prepare's script is copied into the deps stage
    dead-asset-removal.js     Unreachable files stay deleted; loaded means used
    settings-defaults-drop.js Settings keys are never discarded silently
    social-link-saves-first.js  Link saves credentials before redirecting
    social-schedule-timezone.js  Scheduled posts keep their instant across the UTC boundary
    social-calendar-local-day.js  Calendar dots land on the author's local day, not the UTC one
    social-schedule-expiry-warning.js  Scheduling past the token expiry warns, and still saves
    social-oauth-callback.js  Callback state handling, scoped per provider
    link-url-safety.js        Link schemes are allow-listed, bypasses included
    social-icon-choice.js     Contact icons come from one closed, shared set
    content-section-save.js   One section saves without clobbering its siblings
    infra-link-migration.js   Systems links move stores without losing data
    escape-html-attributes.js  escapeHtml escapes quotes, not just & < and >
    vad-default.js            Voice-activity model has a stated default
    blog-image-webp-fields.js  imageWebp/imageWebpThumb cross the DB row -> API
                              object boundary; validated, absent when unset
    apps-page-routes.js       The /apps/ pages are reachable by their natural URL.
                              Because the static mount sets index:false, the URL
                              ending in a slash never resolved to its index.html
                              and 404d unless you typed the filename; pins the
                              explicit route, both URL forms, the file it really
                              sends (a soft 404 passes a status check but fails
                              this), that index:false is STILL false, and that
                              the page carries no auth guard -- which is what
                              production does, not an opinion about what it
                              should do
    fixtures/                 Byte-identical excerpts of real Kometa output
    helpers/                  Shared parsing scaffolding (string-aware CSS
                              comment stripper) and restoreFile.js, the
                              retrying, read-back-verified write that every
                              mutation harness restores its target through
    mutation-restore-helper.js  Proves helpers/restoreFile.js under injected
                              write failures: a transient failure still ends
                              with the original on disk, a permanent one exits
                              non-zero naming the `git checkout --` that
                              repairs the file, and a write that returns
                              cleanly without landing is caught by the
                              read-back. Every assertion is paired with a
                              control that must fail, because CI runs on Linux
                              where the OneDrive lock that caused issue #232
                              cannot reproduce

  wakeword/
    frost-collect.js          Data collection script
    frost-train.js            Training pipeline
    frost-export.js           Model export to public/
    package.json              Training dependencies
    training/                 Python scripts
    data/                     Training data (created by the pipeline)
    models/                   Trained models (created by the pipeline)


================================================================================
RUNNING LOCALLY
================================================================================

1. Install dependencies:
     npm install

2. Create .env with required variables (see Environment Variables above)

3. Start the server:
     node server.js

4. Access at http://localhost:3000
   Admin panel at http://localhost:3000/admin

5. (Optional) Start Redis for social scheduler:
     docker run -d -p 127.0.0.1:6379:6379 redis:7-alpine

   Bind to 127.0.0.1 explicitly. A bare '-p 6379:6379' listens on 0.0.0.0 and
   exposes an unauthenticated Redis to your whole network.
   For local dev set REDIS_HOST=localhost (the 'redis' alias in .env.example
   only resolves inside the compose network).

6. Configure PostgreSQL host, port, database and user in private deployment settings.

7. Database schema changes are applied by the managed install/upgrade lifecycle
   when required. See docs/athena-lifecycle.md.


================================================================================
