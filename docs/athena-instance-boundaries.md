# ATHENA OS: instance boundaries and legacy identifier audit

ATHENA OS is the platform; a deployed installation owns its identity, content,
integrations and customization. Productization is incremental, not a global
replacement of the string `SNFX`.

## Classification register

This register distinguishes executable defaults from historical comments,
fixtures and persistent data. A matching string alone is not evidence of an
active connection or exposed credential.

| Surface | Classification | Treatment |
| --- | --- | --- |
| Product name and version | PLATFORM DEFAULT | ATHENA OS product metadata; the package version remains authoritative. Do not reset an existing release sequence to an example version. |
| System name, subtitle, icon and theme | INSTANCE CONFIGURATION | Administrator-owned values, independent of one another. Existing appearance is retained; theme selection must not rename the installation. |
| Shared theme schema, renderers and built-in assets | PLATFORM DEFAULT | One implementation, with variant definitions and explicit missing-asset fallbacks. Built-in fox/model paths are theme assets, not infrastructure endpoints. |
| Uploaded icons, music, images and custom themes | USER CONTENT | Instance storage, excluded from replacement by a platform release. An image rebuild is not an asset backup. |
| Existing `data/settings.json` | INSTANCE CONFIGURATION | Legacy import source, never an installation template or deploy payload. Preserve unknown keys during migration. |
| Existing `data/content.json`, reports and media | USER CONTENT | Keep on the current installation. A clean installation must not copy the repository's historical personal content. |
| `data/settings.json`, `data/social-settings.json`, `data/content.json` in Git | INSTANCE CONFIGURATION / USER CONTENT | Untracked and ignored, not fresh-install seeds. Removing tracking must preserve installed file bytes and database state. Earlier commits still contain their historical versions. |
| Speech, local writing/search and Architecture probe endpoints | INSTANCE CONFIGURATION | No built-in personal hosts, including legacy Architecture migration. Configure endpoints in Admin or supported environment variables. Unconfigured services report unavailable without requests. Existing persisted endpoint values remain authoritative. |
| Former Admin VAD model selector | LEGACY IDENTIFIER | Saved `localaiVadModel` values and the legacy API field remain compatible, but the active browser does not consume them. Admin no longer offers this ineffective control. Browser endpointing uses audio levels and Turn-Taking; transcription-service VAD is configured on that service. |
| Microsoft client ID and allowed email (`lib/microsoftAuth.js`) | INSTANCE CONFIGURATION | Fresh defaults are empty. Only explicitly configured accounts authorize sign-in; empty identities do not match each other. |
| Microsoft/LinkedIn issuer and API host names | SAFE TO REMAIN | Protocol/service identifiers, not the administrator's infrastructure. Public application IDs are not client secrets, but still are not universal instance defaults. |
| GitHub widget repository (`lib/widgetData.js`, widget routes) | INSTANCE CONFIGURATION | No inherited personal repository. A configured token without a repository must not cause queries against someone else's project. |
| Weather location, coordinates and timezone (`lib/weather.js`) | INSTANCE CONFIGURATION | Weather is unconfigured/off for a fresh installation. Existing effective values must be materialized before upgrading from historical implicit defaults. |
| PostgreSQL host, port and login (`config.js`, `migrate/platform.js`) | INSTANCE CONFIGURATION / SECRET | Deployment environment, with loopback/standard-port defaults. Schema migration requires an explicit user and never falls back to the original NAS address or login. Passwords remain secret. |
| LocalAI endpoint for migration embeddings | INSTANCE CONFIGURATION | Explicit `LOCALAI_BASE_URL`; without it, indexing reports that it was skipped rather than contacting the original NAS. |
| `snfx` database name, service names, cookie/storage keys, module/API names | LEGACY IDENTIFIER | Retained compatibility identifiers. Renaming these blindly can orphan data, preferences and existing publishers. They do not require an instance to use the original branding. |
| Public SEO, photo, roles and company | INSTANCE CONFIGURATION / USER CONTENT | Site Content owns metadata and the About presentation. Empty metadata uses Layout & Theme identity; an empty About presentation stays hidden. Saved personal content remains local and is never a fresh-install default. |
| `lib/canonicalHost.js` redirect mapping | INSTANCE CONFIGURATION | Disabled by default. Local `CANONICAL_ORIGIN` is an exact HTTP(S) origin without trailing slash; `CANONICAL_REDIRECT_HOSTS` is a comma-separated list of exact alias hostnames. Invalid configuration fails startup. No request-controlled destination. Operators may instead enforce their mapping at the reverse proxy. |
| Keeper ontology IRIs (`lib/keeperOntology.js`) | LEGACY IDENTIFIER | Stable semantic identifiers in existing knowledge, not live discovery endpoints. Changing an IRI is a knowledge migration, not a branding edit. |
| Council roles, board titles, avatar/color choices and reports | INSTANCE CONFIGURATION / USER CONTENT | Preserve current records without deleting/recreating them. Fresh platform schema must not resurrect personal seed reports. |
| Authorized publisher credentials and source tokens | SECRET | Keep separate from presentation settings and public responses. A role/persona is not an authentication principal or evidence that a runtime exists. |
| Assistant owner/name and voice framing | INSTANCE CONFIGURATION | Preserve the current installation's configured assistant behavior, while new installations use generic identity rather than a named owner. |
| Home Assistant entity IDs (`lib/homeAssistantWidget.js`) | INSTANCE CONFIGURATION | Admin Widgets stores the explicit entity mapping in `frostWidgets.homeAssistantMapping`. An empty mapping reports not configured without MCP calls; it never guesses shopping lists, sensors or HA user identities. Configured unit checks, condition dependencies and alert signals are retained. |
| Historical incident comments with NAS paths, IPs or names | SAFE TO REMAIN | Dated operational evidence, not executable defaults. Do not convert a comment search hit into a claimed live dependency. |
| Existing deployment and rollback scripts with NAS paths | LEGACY IDENTIFIER | Existing-operator tools, not the generic installer. The old pre-5.0 rollback default is not a pre-ATHENA checkpoint. |
| `.env`, tokens, API keys, encrypted credential material, database dumps | SECRET | Never ship in source, images, release archives or public diagnostics. Preserve private backups with restricted permissions. |
| Regression fixtures and dated release documents | SAFE TO REMAIN | Test data/historical record, not fresh-instance configuration. Never execute a fixture against its example live endpoint. |

## Preserving implicit settings during an upgrade

Integration saving requires both runtime-selection evidence and a successful
saved-settings load. An unauthorized, failed or malformed load disables Save
and reports the failure visibly; refreshing runtime evidence alone must not
enable an empty form. Reload the settings successfully before saving again.

Older versions supplied some settings in code rather than in the instance store.
Removing those defaults without first preserving their *effective* values can
break an existing Microsoft login, change weather or silently disconnect a
repository widget.

Public SEO/photo/role labels, canonical aliases and Home widget entity mappings
also used to be implicit in source. Preserve the desired values in private
content/settings/environment before upgrading; the new version deliberately
does not reconstruct the previous owner's profile or entity IDs. Existing
saved metadata, section presentation fields, encrypted integration credentials
and unrelated settings survive saves by clients which omit the new fields.

Site Content's **Save All Content** saves SEO metadata. **Save Section** saves
the About photo, alternate text, role labels and company alongside its body.
Set the public site URL for canonical metadata, sitemap and robots output;
unconfigured sitemap requests return a not-configured response rather than
deriving an origin from request headers. The redirect target is a separate
host-local setting because changing a web page must not redirect the
administrator away from the installation.

The Home mapping accepts up to 30 badges plus optional `temperatureEntity`,
`shoppingListEntity`, `trashTodayEntity`, `trashTomorrowEntity` and
`securityEntity`. Each badge names an exact entity and may define a label,
MDI icon/fallback, color, relative dashboard path, state/time fields, numeric
unit allowlist, `is`/`not` condition with optional `conditionEntity`, `hideName`
and `alert`. Unknown fields, duplicate entities and unsafe paths are rejected.
There is no HA-user-ID access override. Only explicit dependencies are read;
an unavailable source clears prior readings instead of preserving stale values.
Aggregate telemetry additionally uses optional `energyEntity`, `downloadsEntity`,
`infrastructureUptimeEntity` and `infrastructureQuery` from the same mapping.
The query is an explicit read-only discovery search (maximum 100 results), not
a default NAS name; configured numeric entity results must match their exact
IDs and reported units. Generic light/person/media/window domain summaries
remain available once the mapping is configured.

Initial database credentials remain host-local. The DAL's loopback role
fallback is `snfx`; the initial username is `admin` only when there are no
users, and startup still refuses to seed an account without an explicit
`INITIAL_ADMIN_PASSWORD`. Installer-provided values override these defaults;
an existing account is never reseeded.

Before replacing such an installation:

1. Capture the current image, database, settings, assets and secret storage in a
   named private checkpoint.
2. Resolve the old installation's effective settings with the old version's
   helpers, and explicitly save them into its instance settings. Do not copy
   those values into new platform defaults.
3. Import the existing settings into the persistent settings repository without
   overwriting existing administrator choices.
4. Verify the effective settings after restart. Test an empty installation
   separately: it must not inherit the original installation's account,
   repository, coordinates or reports.

## Rollback is not synonymous with loading an old image

Distinguish a **code-only rollback** whose schema is compatible with the current
data from an explicit **point-in-time restore** of code, database and instance
files. The latter discards changes made after the checkpoint; never present it
as a lossless code downgrade.

Historical images can also run unconditional seed SQL at startup. In particular,
an old image can recreate intentionally removed personal boards and overwrite
role presentation. Do not declare a historical image safe merely because its
health endpoint returns 200. Validate its schema behavior and compare retained
board identities and contents, or apply a bounded, verified legacy-seed recovery
procedure.

A usable checkpoint includes the actual image (not just a mutable tag), a
restorable database dump, instance files/assets/secrets and checksums. Qualify
archive extraction and database restoration in an isolated disposable target
before relying on it. Never test restoration by replacing the live database.
