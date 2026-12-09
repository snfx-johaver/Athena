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

**System Identity** also owns the required user display name and site-wide
greetings. Save Identity persists both in `system/identity`. Configure 1-20
phrases (200 characters each), each containing `{name}`; the shared
`FrostPersona.greeting(index)` helper inserts the complete configured display
name as plain text. Clock and Home Assistant widgets cycle phrases by minute;
empty chat greetings and sections marked `data-site-greeting` use the first
phrase. Existing blank names are upgraded once to the generic `Operator`;
set the intended display name in Admin. New defaults are `Operator` and
`Hello, {name}.`; empty display-name saves are rejected.

The Frost avatar keeps its core, shell and elliptical ring contours stationary;
angular highlights and decorative particles animate inside that fixed geometry.
While the microphone is available and no speech is being captured or processed,
the idle "Hey Frost..." prompt repeats a 2.4-second opacity cycle. Ambient
microphone level and a previous conversation do not suppress it. Actual speech,
responses and claimed status messages take precedence; reduced-motion mode
keeps the prompt steady.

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
components; theme assets use the existing model loader. GAIA Nature defaults
to the supplied `tree.glb` and the green `fox-nature.webp` matcap, with an
existing model fallback when an optional asset is unavailable. Frost continues
to use the current model and visual defaults.

Only GAIA with `tree.glb` uses the root journey: branch bounds anchor a larger
canopy at the hero centre; document scroll moves the camera down the model's
roots. Both the original primary branches and replacement model's natural
branches drive canopy positioning and particle paths. The Nature backdrop glow
is green in light and dark mode. A very subtle green surface glow pulses over
roughly nine seconds without moving or resizing the tree; reduced motion keeps
it steady. Green particles follow sampled branch, trunk and primary-root surfaces,
fading in at the branch tips and out at the root ends. Mobile uses fewer
particles, reduced motion freezes their animation while allowing scroll
navigation, and page teardown disposes the particle resources. Other themes
and custom models retain their existing composition and spine.

Space defaults to the supplied `space.glb` with a navy/indigo, violet, cyan
and warm-gold palette in both colour modes. Its authored stellar colours and
seven rotation layers are retained; the supplied file contains no animation
clips, so those layers rotate procedurally at different rates. Future embedded
clips use an AnimationMixer instead. Shared star geometry is instanced by
rotation layer, with additive stellar halos, a textured nebula instead of
Frost's spherical glow, and particles descending from the spiral arms through
the sampled vortex. Scrolling follows the core down to the bottom of the
galaxy. Portrait layouts fit the disk, mobile uses fewer flow particles,
reduced motion freezes animation but retains scroll navigation, and the
Admin preview uses the same renderer. Custom models keep their normal
composition; texture overrides and **None** remain authoritative.

`galaxy-nebula.png` is an original, deterministic 1024x1024 RGBA spiral-dust
texture, generated locally by `node scripts/generate-galaxy-texture.js`.
Use `--check` to verify the committed bytes. It supplies the nebula and
stellar surface detail without replacing the GLB's diverse emissive materials.

`fox-nature.webp` is a lossless green-balanced derivative of `fox.webp` at the
same 1024x1536 resolution; the original remains unchanged. The RGB transform
is `R*0.78`, `min(255,G*0.94+max(R,B)*0.14)`, `B*0.8`, preserving alpha.
Only a GAIA selection of the exact built-in `fox.webp` is presented as the
greener derivative, in both public settings and the Admin preview. No saved
database values are rewritten; other custom textures and **None** survive
unchanged. Both original and derived textures remain selectable.

Three byte-identical built-in assets share one stored copy. Compatibility
URLs and catalogue choices remain available:

| Saved filename / URL | Canonical asset |
| --- | --- |
| `/images/fox-head-3d-2.png` | `/images/fox3.png` |
| `/images/fox-head-3d-3.png` | `/images/fox.png` |
| `/models/fox-white.glb` | `/models/fox.glb` |

These aliases serve the original bytes without redirecting or changing saved
filenames, theme presets, orientation, scale or texture behavior. No automatic
settings migration is performed. An operator may separately canonicalize exact
matching `system/design` model/spine/texture overrides and `system/settings`
mainModel/spineModel/modelTexture values, including saved `themeProfiles`
design overrides. Preserve every unrelated value; URL-valued content references
use the full-path mapping above. Do not retire compatibility aliases until all
saved selections and content consumers have been checked and migrated.

In Admin, **Content & Layout > Pages & Order** owns page ordering and visibility.
The saved **Section Label** owns generated editor card names, desktop/mobile menu
label and section kicker, including built-in and self-rendering sections.
Template badges and module/product names identify the section type; they do
not override its saved display name or change its ID, route or content title.
**Save Section** publishes only that section; **Save All Content** also saves
the other sections and layout. Clearing a generated section's label input
retains its loaded name; About falls back to `About`. Enter a nonblank name
to rename a section.
**Layout & Theme** is a peer subsection alongside **Site Content**,
**Pages & Order** and **Blog Posts**, not a separate primary section.
Integrations uses the same top submenu bar as the other Admin sections for its
seven connection categories. Submenus scroll horizontally on narrow screens,
and their font family, weight and scaled size match the primary menu. Public
Boards, Architecture and Media menus use the same primary-menu typography.
**Content & Layout > Site Content** shows the social preview image beside its URL and
accepts PNG, JPEG, GIF or WebP uploads up to 5 MiB through the existing
authenticated, CSRF-protected durable media endpoint. Uploading fills the URL
and preview; **Save All Content** publishes the metadata change.

**Layout & Theme** owns the selected theme's main model,
spine model, image matcap and glowing-eyes setting, with one preview and
**Save Design** action. Selecting another theme loads that theme's saved
profile, not the currently active theme's values. Saving applies the selected
theme atomically with its profile. Empty selections mean theme default
(procedural spine for the spine selector); unavailable saved filenames remain
visible and are not silently erased. Identity, music, microphone and integration
settings are independent. **None (hide spine)** explicitly disables both the
spine model and procedural spine, including its flow particles. This choice is
saved per theme; **Procedural spine** retains the existing default.
**Color mode** is the sole theme-mode selector; Visual Feature Defaults edits
effects only and preserves the saved color mode.

Admin action buttons use the existing icon, color and focus tokens, retaining
accessible names and hover/focus labels when asynchronous operations update
them. Setup copy and portal links live behind keyboard/touch-accessible **(i)**
help. Live status, warnings and destructive confirmations remain outside help.

**Identity > Branding** is the sole editor for the site name and tagline
(system name and subtitle); Settings no longer duplicates those fields.
**Sound & Music** contains the single playback editor and music catalogue,
plus independently saved microphone defaults. Playback uses the canonical
`system/music` settings and retains compatibility projections for existing
players. Microphone saves change only `frostMicEnabled`, preserving current
playback and visual defaults. Existing `#music` links remain valid.
**Save follow-up listening** independently saves the follow-up toggle and
window, then verifies their saved values. **Save wake experience** keeps
ownership of the trigger, pre-listener endpoint and phrase cards. Neither
save changes unrelated integrations.

**Settings > Site Settings** owns the site-wide IANA timezone and 24-hour or
12-hour (AM/PM) clock format. `siteTimeZone` and `siteTimeFormat` are persisted
in PostgreSQL `system/settings` and exposed through `/api/settings/public`;
unset installations default to UTC and 24-hour time. The shared
`public/utils/siteTime.js` formatter applies them to timestamps, the digital
and analogue Clock widget, and scheduling inputs. Stored instants remain UTC.
In 12-hour mode, social scheduling, task due times and media policy window
fields accept explicit AM/PM values; media policies retain their own declared
service timezone. Date and time display retains the browser's date locale.
Date-only values and external service reporting periods retain their calendar
meaning. A scheduled wall time that does not exist or occurs twice during a
timezone transition is rejected explicitly; choose an unambiguous time.

The same panel accepts custom self-contained GLB 2.0 models (50 MiB maximum)
and PNG/JPEG/WebP textures (5 MiB maximum). Uploading only adds a choice; select
it and **Save Design** to apply it. Model uploads reject external resource
references, so no companion files or remote geometry/textures are required.
Authenticated, CSRF-protected `admin/models/uploads` and
`admin/textures/uploads` routes reuse the durable upload mount check and
exclusive, synced writes. Generated filenames live in `public/uploads/models`
and `public/uploads/textures`, not the replaceable image. `/api/models` and
`/api/textures` include those files after restarts, with `/models/` and `/images/`
aliases for the existing site and preview loaders.

The supplied `digital_tree_3d.glb`, `tree_of_life_deep_roots.glb` and improved
`tree_of_life_golden_roots_textured.glb` retain their original bytes. Both site
loaders and the Admin preview rotate these known Z-up exports into the scene's
Y-up coordinate system before computing their fit, with the canopy above and
roots below. Other models keep their original orientation.

The improved GLB has vertex colours and authored walnut-bark, emerald-foliage
and emissive amber-root materials; it does not require a separate texture
image. Select **None (use model materials)** for Texture to preserve those
materials instead of replacing them with the theme's matcap. This choice is
saved per theme. The supplied trees do not receive the facial eye-glow
fallback. The supplied full-tree PNG is a visual reference, not a UV atlas;
stretching that illustration over these meshes would not recreate the image.
The original reference is preserved in
[`assets/celestial-tree-of-life-reference.png`](assets/celestial-tree-of-life-reference.png).

Space reuses the tracked `robot2.glb`; Technology reuses `scifi_drone2.glb`.
GAIA's original procedural model is generated by
`public/js/theme-model-assets.js`: a broad asymmetric triangulated emerald
canopy, curved tapered branches, white vertex lights and flat concentric base
rings. The site and Admin preview share this factory and texture application.
This is an original implementation of the requested visual direction, not
the reference stock image or its underlying mesh.

The three `public/images/theme-*-matcap.png` files are original mathematical
256x256 sphere-lighting textures (orbital blue, emerald, digital cyan), generated
by `node scripts/generate-theme-textures.js`. They and the original GAIA
geometry are contributed under the repository's ISC license, with no third-party
images, meshes or downloads. `--check` verifies byte-for-byte reproducibility.
GAIA applies its matcap only to translucent canopy facets, retaining its
wireframe, luminous nodes, trunk and base rings. Other models use the same
matcap application as the site, excluding eye meshes. Frost's existing image
override and separate video presentation asset remain unchanged.
Unlit GLBs without normals acquire computed normals before matcap shading
(the bundled Space robot needs this). Preview uses the site's existing
estimated eye-glow fallback when a model has no named eye meshes.

`node tests/instance-presentation.js` covers selected-theme Admin saves and
previews, unavailable saved choices, profile round trips, independent runtime
defaults, asset decoding/reproducibility, missing normals and explicit preview
load failures. GPU appearance still needs a browser preview; a successful
filename lookup alone is not evidence of texture application.
