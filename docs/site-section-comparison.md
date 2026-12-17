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
