# Site preservation comparison

## Surface map and dependent-source export

`scripts/map-site-section-sources.js CONTENT OUTPUT` now calls the same
Communication grouping helper as the renderer and Admin Page Manager, after
applying their section order. It retains every saved member (including hidden
children), records module ownership, visibility/authentication flags, and lists
all seven Communication child views, including views supplied by the renderer
without a saved record. It does not invent surface IDs.

The supplied production inventory has **19 saved records, 13 Page Manager
groups, and six saved Communication children grouped under their parent**.
Hero and SEO are separate document components, not Page Manager pages.
Other top-level document keys are preserved as a third document projection.
Neither adding these components to a page count nor counting template cards
establishes the owner's requested 16 surface identities.

### Sixteen-label reference map

The [sample-site screenshot](https://github.com/snfx-johaver/Athena/issues/624#issuecomment-7721364699)
shows these 16 navigation labels. It is not a production identity manifest:
each label-to-current-instance association below remains unverified. Candidate
keys describe source contracts, not proof that the label identifies that key.
Where a label refers to a saved page, its shared dependencies include
`content.json:sections[id]`, module selection and presentation/assets. A
captured shared projection is not a per-label or complete preservation pass.

| Sample label | Candidate source or identity | Coverage gap |
| --- | --- | --- |
| ADMIN | `/admin`; `public/admin/index.html`, `public/js/admin.js`; `admin_users.id` | Label-to-route or section unknown; account/security and mixed-secret settings excluded |
| FROST AI | `/frost`; `public/js/frost/Frost.js`; `frost_widget_layouts.owner_id` | Label-to-route or section unknown; layouts, chat and native runtime not compared |
| ABOUT | Built-in `sections[id=about]`, about photo | Label mapping unknown; media can be unavailable |
| BLOG | Built-in `sections[id=blog]`; `blog_posts.id` and selected image metadata | Label mapping unknown; opaque metadata and external media excluded |
| SYSTEMS | Built-in `sections[id=infra].links` | Label mapping unknown; live infrastructure external |
| GALLERY | Editable `template=gallery` and referenced uploads | Label/template mapping unknown; asset bytes can be unavailable |
| CONTACT | Built-in `sections[id=contact]` and links | Label mapping unknown; separate from Communication contacts |
| TINYTUBEQR | Built-in `sections[id=tubeqr]`; `short_links.slug` | Label mapping unknown; downloads root and external providers may be unavailable |
| SECURITY | Candidate `public/js/account-security.js`; `admin_account_security.user_id`, `admin_passkeys.credential_id` | Independent identity unresolved; credentials and security tables never read |
| HOME | Candidate `template=heart`, Home Assistant / UniFi | Label/template mapping unknown; devices external and widget settings mixed-secret |
| BUILD | Candidate saved section; `template=forge`, `public/js/frost/forgeBoard.js` | Label/template mapping unresolved; native runtime and opaque board payloads excluded |
| COMMUNICATION | Communication parent and grouped children; `communication_sources.id`, `communication_messages.id` and related composite keys | Label mapping unknown; provider/native state, account envelopes, journal and opaque payloads excluded |
| SOCIAL | Built-in `sections[id=social]`; `social_posts.id`, `social_accounts.id`, `publish_logs.id` | Label mapping unknown; tokens, opaque metadata and providers excluded |
| BOARDS | Candidate `template=command`; `frost_agents.key`, `frost_boards.id`, `athena_board_publications.id` | Label mapping unknown; board payloads and native runtime excluded |
| MEDIA | Candidate `template=kometa` and separator-poster files | Label mapping unknown; mixed-secret Kometa config, jobs and providers excluded |
| GRID | Candidate `template=architecture`; `instance_settings(system,architecture)` selected leaves | Label mapping unknown; live topology, telemetry and endpoint values excluded |

`lib/siteSurfaceSources.js` is the explicit projection contract: each source
names its storage identity, exact allowed columns/JSON leaves, and source
file. Its map is private because saved IDs are instance data. A mapped row
means its known storage dependencies are named, **not** that every dependency
was captured. Unknown renderers are individually marked; unavailable/excluded
sources have specific reasons rather than a blanket unsupported row.

| Page/component | Storage and identity | Additional dependencies |
| --- | --- | --- |
| Every page | `content.json:sections[id]`, every stored field, including unrecognized fields | `(modules,selection)`; rendering files; referenced local assets; identity/design/music |
| Hero; SEO; other document keys | `content.json:hero`, `seo`, remaining top-level keys; missing differs from null | Rendering files and referenced local assets |
| About, Shop, Contact, editable templates | Saved section fields, including photo, navigation image, rich text and links | `public/utils/navigationImages.js` supplies fallback navigation images |
| Blog | `blog_posts.id`; explicit text/publication fields; `metadata.image`, `imageWebp`, `imageWebpThumb`, `gallery`, `position` | Image bytes; remaining unstructured metadata explicitly excluded |
| Systems | Saved `sections[id].links` | Live infrastructure status external |
| Social | `social_posts.id`, `social_accounts.id`, `publish_logs.id` | Account identity/display metadata only; no tokens, opaque metadata or provider errors; providers external |
| TinyTubeQR | `short_links.slug`; all listed link/counter fields | Optional media-only `bin/downloads` directory; temporary downloader/provider state not preserved by a DB export |
| Boards, Forge, Communication boards | `frost_agents.key`, `frost_boards.id`, `athena_board_settings.key`, `athena_board_publications.id`, `frost_board_actions.id` | Presentation fields included; publication body snapshots, board metadata and action payloads/receipts excluded; native runtime external |
| Communication corpus | `communication_sources.id`, `communication_conversations.id`, `communication_messages.id` | Explicit non-credential fields, including retained text; provider-authoritative data external |
| Corpus related rows | `communication_participants(owner,message_id,role,identity)`, `communication_attachments(owner,message_id,external_id)`, `communication_sync_state(owner,source_id,scope)`, `communication_identity_links(owner,identity)` | Config, opaque metadata/provenance, attachment retrieval references and sync checkpoint payloads excluded |
| Calendar, To Do, Contacts, Email | Communication group and corpus dependencies above | Authoritative provider records external; Contacts write journal not captured |
| Calls, Messaging | Communication group and corpus dependencies above | Native OpenClaw/channel/call histories and upstream provider state external |
| Media | Optional media-only separator-poster directory | Mixed-credential Kometa config and unstructured job/history files excluded; media providers external |
| Home | Saved section and shared presentation sources | Home Assistant, UniFi and device telemetry external; mixed-secret widget settings excluded |
| Architecture | `instance_settings(system,architecture)`: version/instance/discovery/knowledgeDiscovery leaves | Endpoint values not read; live discovery, graph and telemetry external |
| Global presentation | `instance_settings(system,identity)`, `(system,design)`, `(system,music)` | Referenced assets; mixed-secret `(system,settings)` never read |

`scripts/compare-site-surfaces.js` exports HMAC-authenticated private snapshots
of these projections. It uses stock `pg` environment configuration, never
boots the app, and runs its database SELECTs in one repeatable-read **read-only**
transaction with a 30-second per-statement limit. There are no migrations or
write queries. Missing relations/settings are explicit unavailable sources;
other query failures abort and roll back. A database export is a positive
column/JSON-leaf projection, not a whole-table export. The `secrets` scope,
Communication account envelope, social tokens, legacy settings file and
mixed-secret system settings are never read.

Run with Node 26.15.1 or later and private, consistent input copies:

```sh
node scripts/compare-site-surfaces.js snapshot CONTENT PUBLIC_ROOT KEY BEFORE
node scripts/compare-site-surfaces.js snapshot CONTENT_AFTER PUBLIC_ROOT_AFTER KEY AFTER FILE_ROOTS
node scripts/compare-site-surfaces.js compare BEFORE AFTER KEY REPORT
```

`FILE_ROOTS` is an optional private JSON object containing only `mediaPosters`
and/or `downloads`, each pointing to that copy's corresponding directory.
Absent roots are unavailable, not empty. Directories fingerprint media files
only; non-media entries are counted as excluded without reading their values.
Referenced local media URLs, HTML `src`/`poster`/`srcset`, CSS `url(...)`, and
navigation defaults are resolved under `PUBLIC_ROOT`. Missing/external assets
are explicit; traversal, symlinks, hardlinks, non-media paths and files changing
during a read fail capture. Built-in aliases resolve to their actual served
target bytes using the application's `builtInAssetAliases.js`; the input copy's
alias contract must match the comparison tool or capture fails explicitly.
Embedded data URLs are fingerprinted offline. Remote URLs are never fetched:
matching URL references show only reference equality, not remote-byte equality.

`PUBLIC_ROOT` and the script's repository must belong to the same input copy.
The exporter fingerprints the actual rendering/storage source files in that
repository, not just the comparison tool's sources. It also binds the tool
implementation; comparisons made with different capture tools are rejected.
Source file drift is an explicit difference. This is not a browser screenshot
or a guarantee of visual equivalence; dynamic/unstructured dependencies remain
listed when they cannot be safely projected.

The comparison report contains source names, counts, ordinal page groups and
added/removed/changed-field differences; it contains no account names, row IDs,
saved page IDs, URLs, paths, raw text or keyed fingerprints. Unknown content
field names are redacted. A changed dependent source is attributed to each
page group that depends on it. Snapshot authentication and differing
source inventories prevent omitted inputs being mistaken for equality.

Snapshot export exits zero only after writing its private artifact; that is
not acceptance. Map and comparison CLIs exit **nonzero** even when captured
data matches: `g7Accepted` remains false while the 16 identities, excluded
dependencies and non-atomic file/DB observations remain unresolved. Differences
are still reported when other sources are unavailable. No owner-field
exceptions are silently applied. The comparison never restores, restarts or
deploys anything.

Checkpoint preparation is separate custody: verify the trusted manifest pin
and every schema4 artifact hash using the existing checkpoint verifier.
Restore PostgreSQL only into an independently owned disposable container with
network `none`, no published ports, no production-mounted write path and
logging disabled. Read live inputs only after the deployment coordinator's
healthy handoff. Never invoke a canonical restore or obtain deployment locks
for this comparison. Keep raw copies, credentials, snapshots and keys private;
publish only the sanitized map/count/difference report. Files and a running
database are not atomic merely because their checkpoint archives were verified.

## Legacy selected-section projection

`scripts/compare-site-sections.js` fingerprints an explicit projection of
records in a `content.json` snapshot. It does **not** establish G7 acceptance:
the 16 production surface identities and their complete data sources are not
verified. Hero, SEO, unselected sections and fields, database records, uploads,
and external services are not compared. A match means only that the selected
fields match, not that a complete surface is unchanged.

Prepare a private manifest using verified IDs and explicit field selections:

```json
{
  "expectedSections": 2,
  "expectedSourceSections": 3,
  "sections": [
    { "id": "example-one", "fields": ["title", "body"] },
    { "id": "example-two", "fields": ["visible", "sortOrder"] }
  ]
}
```

The allowed fields are `label`, `visible`, `authOnly`, `sortOrder`, `template`,
`title`, `body`, `email`, `socials`, `links`, `photo`, `photoAlt`, `roles`,
`company`, and `navImage`. IDs, field lists and source counts are recorded in
the output; treat both manifest and output as private. Nested data in a selected
field is included in its fingerprint, while missing and null differ. All source
IDs must be unique; selected IDs must exist. Both the selected and total source
counts must match the manifest. Other records may exist but are not compared.

For complete coverage of the stored section records, set `"complete": true`,
select every source section and include every allowed field in each field list.
This mode rejects unknown section fields, missing IDs and count mismatches
instead of silently omitting them. Missing fields are still distinguished from
fields explicitly set to null. The default selected-projection mode remains
available when complete coverage is not intended.

Complete coverage means only the section records in `content.json`: hero,
SEO, files and independently stored or external data are still excluded. No
owner-field exceptions are defined; a changed selected field fails comparison.
This mode is not a 16-surface G7 acceptance gate.

## Private key handling

Generate a fresh random 32-byte key in private storage, protect it with
appropriate filesystem permissions or ACLs, and keep the same key for the
pair. Never commit or publish the key, manifest, source content or snapshots.
On Windows, file mode bits do not enforce a private ACL. Treat even keyed
fingerprints as sensitive, as they disclose equality. Losing the key prevents
comparison. Do not reuse a low-entropy password or share the key with snapshots.
For example, after creating a private directory and applying its ACL, generate
the key once (this command refuses to overwrite an existing file):

```sh
node -e "require('node:fs').writeFileSync('KEY.bin', require('node:crypto').randomBytes(32), {flag: 'wx', mode: 0o600})"
```

```sh
node scripts/compare-site-sections.js snapshot CONTENT.json MANIFEST.json KEY.bin BEFORE.json
node scripts/compare-site-sections.js snapshot CONTENT_AFTER.json MANIFEST.json KEY.bin AFTER.json
node scripts/compare-site-sections.js compare BEFORE.json AFTER.json KEY.bin
```

Use consistent, privately obtained point-in-time input copies; this command
does not make the file and database atomic. Snapshot refuses to overwrite a
file. Comparison authenticates both snapshots with the key, rejects different
manifests and exits nonzero on any changed selected projection or invalid
input. Only section IDs and keyed fingerprints are exported, not raw values.
