# Selected site-section comparison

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

## Known source dependencies

The following are source-backed starting points, not a complete surface map:

| Surface or component | Data source | Evidence and limits |
| --- | --- | --- |
| Stored section configuration | `content.json`, `sections` keyed by `id` | `lib/contentSections.js`; self-rendering sections use additional sources. |
| Blog posts | `blog_posts`, keyed by `id` or unique `slug` | `/api/posts` in `server.js`, `migrate/dal.js` and `migrate/schema.sql`. |
| Frost boards | `frost_boards`, keyed by `id` or unique `slug` | `/api/frost/boards` in `server.js`; board settings and agents also contribute. |
| Social posts and connections | `social_posts` and `social_accounts`, keyed by `id` | `social/router.js` and `social/db.js`; account tokens and communication account values must not be read or exported. |
| Instance settings | `instance_settings`, keyed by `(scope, setting_key)` | `lib/instanceSettingsRepository.js`; the `secrets` scope must not be read or exported. |

These are not a list of the requested 16 surfaces. Membership, all dependent
tables, files and external sources, and the precise owner-field exceptions must
be established before building an authoritative comparison. The app groups
communication subsections at rendering time (`public/js/communication/config.js`),
so the number of stored records alone does not establish the surface count.
The release regression runs this comparator's isolated contract tests; those
tests do not compare a deployment or establish G7 acceptance.

## Private stored-section source inventory

Run `node scripts/map-site-section-sources.js CONTENT.json OUTPUT.json` against
a privately obtained content document to inventory every stored section ID and
template alongside known source references. The command writes no content,
labels, account values or credentials, but IDs and templates remain private.
It refuses to overwrite output and deliberately exits nonzero even after writing
an inventory: **every row and the report remain incomplete**, and an unknown
template is explicitly marked `unrecognized-section-renderer`. It does not
export source values, decide G7 membership or authorize exceptions.

The inventory follows Admin's editor classification: known self-rendering
templates take precedence, followed by built-in IDs, then editable templates.
Admin groups communication subsections when displaying Pages & Order; the
inventory intentionally preserves the individual stored records. Rendering
also depends on module enablement and authentication, so neither the inventory
row count nor a template-card count identifies the 16 requested surfaces.

| Admin type | Known data references; additional sources remain unverified |
| --- | --- |
| About, Shop, Contact, editable pages | `content.json:sections[id]`; referenced uploads may supply assets. |
| Blog | `content.json:sections[id]`, `blog_posts` (`id`, `slug`), `/api/posts`. |
| Systems | `content.json:sections[id].links`, `/api/infra`. |
| Social | `social_posts` (`id`), `social_accounts` (`id`, metadata only); provider state is external. |
| TinyTubeQR | `short_links` (`slug`); downloads and external services are not covered. |
| Boards and Forge | `frost_boards` (`id`, `slug`), `frost_agents` (`key`), `athena_board_settings`, `/api/frost/boards`. |
| Media | `/api/kometa/*` and external media providers. |
| Home | `/api/frost/widgets/home-assistant` and external Home Assistant. |
| Architecture | `lib/architecture/`, `/api/architecture/topology`, `/api/architecture/status` and live sources. |
| Communication and subsections | Communication APIs, external providers and the communication corpus tables. Account and message contents must not be read for this inventory. |

All rows also depend on `instance_settings` key `(modules, selection)` through
the server's module filter. This is a dependency inventory, not evidence that
the listed data was captured or compared; assets, hero/SEO and owner exceptions
remain unsupported. Checkpoint archive verification does not make the inventory
an atomic database-and-files snapshot.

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
