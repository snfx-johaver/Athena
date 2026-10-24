# Instance identity, design, and music

Instance settings are stored in PostgreSQL by `lib/instanceSettingsRepository.js`
using `instance_settings(scope, setting_key, value, updated_at, updated_by)`.
The full existing Admin settings document is `system/settings`; presentation
configuration is stored separately as `system/identity`, `system/design`, and
`system/music`. Architecture configuration owns its separate
`system/architecture` key.

On an existing installation, `data/settings.json` is imported only if the
PostgreSQL `system/settings` value does not exist. `ATHENA_INSTANCE_MODE=clean`
suppresses that legacy import even if an installer placed a generic
`settings.json` in the data directory. PostgreSQL remains authoritative after
initialization; the source JSON file is not rewritten. Recognized integration
credentials are moved to the encrypted `secrets/integrations` value and are
reconstructed only in the server-side runtime settings view.

The presentation defaults are generic: ATHENA OS identity, the Frost theme,
dark mode, no model overrides, and music off. A legacy import maps the old
site name/tagline, assistant/user display names, theme, model selections, and
music defaults into the new rows. The values are seeded with insert-if-absent,
so later restarts do not overwrite Admin changes.

The authenticated Admin interface is served by `/api/instance/admin/config`
and the related `/api/instance/admin/{identity,design,music}` write routes.
Icon and music uploads use the `admin/icon` and `admin/music/uploads` routes,
require the existing session and CSRF checks, verify persistent upload storage,
and validate both MIME type and file signatures. Icons accept PNG, JPEG, and
WebP up to 5 MiB; music accepts MP3, WAV, OGG, WebM, M4A, and AAC up to 25 MiB.
Uploads are written under `public/uploads/identity` and `public/uploads/music`.

Public branding and theme configuration are available through
`GET /api/instance/presentation` and are also included in
`GET /api/settings/public`. Theme variants share the same layouts and
components; theme assets use the existing model loader, with a procedural
canopy for GAIA Nature and an existing model fallback when an optional asset
is unavailable. Frost continues to use the current model and visual defaults.
