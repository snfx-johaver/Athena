# Deployment identity alignment

## What changes

New instances default to **Athena** as the system name and **Frost** as the
assistant display name. Administration > Identity remains the source of truth
in PostgreSQL. Initialization only fills absent settings: an existing SNFX/Frost
deployment, or another saved identity, is not renamed by this update.

The public brand, browser titles, standalone assistant page, Admin labels,
widget catalog, chat controls, accessible labels, authored status/error messages
and affected widget interfaces use the saved display identity. Explicit DOM
bindings use text/attribute setters; HTML rendering escapes the name. Labels
created later read the current persona rather than capturing its startup default.
Updating Identity refreshes explicitly bound labels in the current document;
already-mounted widget content and other open tabs can require a reload.

Transcript-name detection follows the configured assistant name, including
multiword names. Frost retains its existing narrow phonetic aliases; other names
do not inherit those aliases. This is text matching, not a claim that the speech
recognizer reliably hears every name or language. Its existing transcription
language configuration is unchanged. Widget commands accept the configured
assistant's Awareness/Activity labels and the configured system's status label,
while retaining canonical compatibility aliases.

Generic source defaults, the migration CLI banner, release product metadata and
the bundled generated social-preview image use Athena. No credentials,
deployment-specific hostnames or private instance guidance are added.

## Deliberately separate content

Site Content owns the hero, About text, SEO, links and public URL. Existing saved
copy is not rewritten when Identity changes: doing so would overwrite authored
content. Set its branding separately if desired. The bundled social-preview
poster is a generic Athena product asset, not a generated per-instance logo.
Uploaded images and user-authored content remain untouched.

Chat transcripts, native agent names, tool output, saved conversation titles and
external data are not globally searched/replaced. They must retain their actual
authorship and execution attribution. Historical release reports/changelogs,
examples describing old contracts and relevant test fixtures remain historical.
The self-contained error page retains a static Athena product fallback without
adding network dependencies.

## Deferred changes and decisions

| Area and examples | Why retained | What a later change requires |
| --- | --- | --- |
| Browser contracts: `SNFX*` globals, `snfx:*` events, CSS classes and data keys | Shared across scripts and persisted preferences; these are not visible branding | An inventoried compatibility layer and staged consumer migration, not a global replacement |
| Cookie/storage/database identifiers: `__snfx_sid`, existing local-storage keys, legacy database/role defaults | Renaming can log users out, lose preferences or disconnect existing state | Explicit data migration and recovery/backward-compatibility policy; fresh managed installations already use Athena-scoped names |
| Deployment contracts: package name `snfx-online`, existing Compose/container names, environment keys and paths | External launchers, private host configuration and signed app-only updates depend on them | Separately reviewed deployment migration; never implicitly replace PostgreSQL, Redis or OpenClaw |
| Native contracts: `snfx-*` plugins, RPC/tool IDs, `frost_*` tools, `/frost` routes, session prefixes, receipt/guidance markers and `FROST.md` | Native configuration, authorization, receipts and saved sessions bind exact identifiers | Coordinated native/client/schema migration with compatibility and authority checks |
| Trained wake model `frost.onnx` | The model recognizes its trained phrase, not an arbitrary Admin display name | A separately trained/qualified model and explicit operator selection; the UI still says Frost in model mode rather than falsely promising a renamed wake word |
| Voice IDs/assets such as `frost`, `frost_clean` and `frost.png` | Provider/model/asset identifiers, not display labels | Install and qualify replacement voices/assets separately; do not rename a provider identifier as branding |
| Telephone-call identity: `integrations/openclaw/snfx-calls/request.cjs`, `config/frost-calls.patch.json` and Calls companion | The native policy/opening-line validator explicitly requires identifying Frost; display settings must not bypass that safety requirement | A designed native identity configuration and disclosure-validation change, with call-safety qualification. The review editor explicitly labels the fixed native identity |
| Native workspace identity and independently installed guidance | Admin presentation is not authority to rewrite native-owned files or historical names | A separate supported native configuration/guidance update and readback; existing files are not changed here |
| Architecture graph/component names in `lib/architecture/system.js` and `topology.js` | These describe installed components, services and the native Frost core; graph IDs and service evidence must remain stable | Decide whether to add a distinct instance-display projection while preserving component identifiers and truthful native attribution |
| HTTP/SSE metadata such as `X-SNFX-*`, routing labels and native source fields | Client/protocol and execution-attribution contracts; arbitrary Unicode display names are not safe raw HTTP header values | Versioned metadata/display separation with explicit encoding and consumer compatibility |

These are retained intentionally, not claims that all remaining literal matches
are deployment branding. Renaming any category above should be a separate,
reviewed change with its own migration/rollback plan rather than part of a
cosmetic identity update.

## Relevant implementation

- `lib/instancePresentation.js`: fresh defaults, normalization and non-destructive initialization.
- `public/js/frost/persona.js`, `identity.js`: shared identity and authored-copy projection.
- `public/js/instance-presentation.js`, `instance-admin.js`: browser application and save readback.
- `public/js/frost/frostNameMatch.js`, `PreListener.js`: configured transcript-name matching.
- `public/js/app.js`, `Frost.js`, `hologram.js`: display bindings and model-aware wake invitations.
- `lib/widgetCatalog.js`, `public/js/frost/widgetContext.js`: labels and compatible widget commands.
- `scripts/generate-og-image.js`: reproducible generic product preview asset.

No persisted/protocol identifier is renamed, no native plugin is replaced and no
live call or service action is needed to apply this app-only update.
