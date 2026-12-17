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
