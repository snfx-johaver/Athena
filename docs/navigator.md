# Frost Navigator in Athena

Navigator is an opt-in contextual widget in the existing Frost command center.
It is not a site section, route, assistant or voice pipeline. Enable/use it in
the existing widget catalogue. It starts removed from the layout and can open
for a spatial request such as “Show me the route” or “When should I leave?”
Once enabled or opened, Navigator starts expanded and loads its configured map
automatically; collapse/minimize releases the widget's ownership and pauses its
visuals, while retaining the document's map and viewport for reuse. The existing Frost
composer and microphone remain in the existing conversation.

Navigator can be used before sending a chat message. Opening it reuses the
selected conversation or creates only its normal conversation/session metadata
through the existing APIs, preserving the selected Chat/Code/Agent context.
An owned legacy conversation with no native session is materialized using
stock `sessions.create` without starting a model run. Explicit removed native
bindings are never recreated. The widget loads a snapshot before sending
revision-dependent operations; no dummy prompt or shared journey is created.
The optional `frost_navigator` tool is directly visible when the native plugin
is enabled and Frost is authorized to use it. Authorized route-planning
guidance directs Frost to this conversation-scoped tool rather than unrelated
web directions. Presentation requests alone do not prove that a route was
calculated or shown.

Isolated Frost Chat and Talk tool calls use the owned conversation's pinned
native session for widget state, while retaining their separate turn sessions.
The binding requires the current authenticated task, invocation and both
physical sessions. Missing, retired or unbound conversation sessions fail
closed rather than using the isolated turn's state; legacy unbound
conversations need a current native conversation binding first.

The Home Automation car map separately reads only the Google browser map
configuration through an authenticated, CSRF-protected request and the native
plugin's `operator.read` map-configuration method. It needs no selected
conversation and receives no journey, saved-place or server-key data. It shows
the current vehicle position exposed by Companion; journey data remains in
Navigator. Home Automation must be enabled and the restricted browser key
configured. An older plugin without this method must be updated and activated
in the existing OpenClaw runtime separately from the Athena app update.

## Implemented surface

- Collapsed, expanded, focused and minimized journey states, plus close/clear.
- Driving, transit, walking and cycling routes through Google Routes; alternatives,
  mode comparison, explicit waypoints and supported road restrictions.
- Places search, exact selection IDs, retained ambiguous-place commands, route
  selection and pointer/focus observations in the current native conversation.
  Place choices include available provider addresses. Unchanged background
  snapshots and voice updates preserve clarification, request-draft and error
  messages; explicit refresh reports the current journey state.
- Inspectable leave-by calculation with explicit arrival, parking, walking,
  transfer, uncertainty and preparation buffers, supplied in seconds.
- Journey stages and day-path/transition analysis from supplied accepted,
  timezone-aware commitments. Private, cancelled, online, declined, tentative, all-day,
  missing-location and out-of-office commitments are excluded from routing.
- An authenticated, CSRF-protected native gateway bridge. The native plugin
  checks current invocation/operator authority and physical session identity.
- Destination/arrival-window forecasts through the existing Weather capability.
  Current conditions are **not** presented as an arrival forecast.
- Explicit location consent, automatic map loading while expanded, bounded overview geometry,
  keyboard controls, reduced-motion styling and reviewed navigation handoff.
  Map construction waits up to ten seconds for an attached, visible viewport
  with non-zero dimensions, using resize/intersection notifications and a
  bounded cancellation poll. Cinematic initialization then follows Google's
  renderer lifecycle, not an off-screen graphics deadline. A confirmed raster
  fallback releases only the enhanced graphics, never the usable map.
  Routes, markers, zoom and driving-safe controls remain available in raster.
  Enhanced overlays require actual vector rendering, the SDK's WebGL overlay
  capability and the first vector `idle` before attachment. CPU meshes are ready
  before `setMap`, so route/quality/activity replay is safe even if Google defers
  `onAdd`; GPU setup uses only `onContextRestored`'s supplied context, drawing
  uses `onDraw` and `requestRedraw`, and every draw restores changed shared GL
  state, including failure paths. A bounded direct-GL renderer supports WebGL1
  with `OES_vertex_array_object` and WebGL2; Three remains CPU geometry/color
  data only, not a second GPU renderer. Ribbons, route crossfades, grouped flow
  particles and place rings share the supplied context without creating or
  resizing a canvas. Particle interpolation is bounded CPU work, with no float
  texture or vertex-texture requirement. Partial allocation/compile failures
  release only owned shaders, programs, buffers and vertex arrays.
  Layer failures detach the overlay, never replace or downgrade the map.
  Obsolete asynchronous mounts cannot create a new map.
  A document constructs at most one Navigator map and one Car map: refresh,
  configuration presentation changes, collapse, conversation switches and
  re-enabling a widget rehost the actual retained viewport/instance.
  An active waiter can take over a cancelled pre-construction owner without a
  second map load; SDK/constructor failures remain latched, not retried.
  **Recenter map** refits the existing map rather than requesting another load.
  The Car map explicitly requests raster rendering and waits until its widget
  is visible and in the viewport before reading configuration or constructing.
  Markers use `AdvancedMarkerElement` when available, including raster maps
  with a configured map ID, or projectable accessible buttons otherwise.
  Neither path uses the deprecated `google.maps.Marker`.
- Icon-first action and travel-mode controls with accessible names/tooltips,
  compact 20-pixel desktop buttons with 44-pixel touch targets on mobile/touch
  screens, compact route metrics and graphical journey stages.
  Provider provenance, errors and readiness warnings remain explicit text.
- Explicit native/voice-controlled driving-safe presentation: larger controls,
  suppressed planning/search/alternatives, disabled map gestures and camera
  fitting, Eco visuals and a reviewed navigation handoff. It does not infer
  that the user is driving or replace turn-by-turn navigation.
- Temporary conversation state and explicitly saved journey intent. A different
  conversation cannot reuse the prior selection or pointer context.
- Reviewed Frost request drafts for today's source-backed Day Path, a calendar
  travel-block proposal, Audi preparation and native journey monitoring.
  Journey-specific drafts bind the displayed conversation, session, journey,
  route and revision; they neither execute tools nor overwrite an existing
  composer draft. Pending synchronization, conversation changes and driving-safe
  presentation prevent stale button requests. Missing prerequisites are explicit.

These are source-level capabilities, not a claim of live deployment acceptance.
`npm run test:navigator` exercises production calculation, storage, provider and
widget code with isolated fixtures. It is enrolled in `test:unit` through
`test:native-entry`. Fixture routes never appear in production.

The temporary `mapdebug` switches and timed sampling have been removed.
`[Frost] map <Navigator|Car> <renderingType>` reports actual renderer changes,
without keys, map IDs, coordinates or conversation content. `VECTOR` is a
renderer report, not proof that tiles or enhanced graphics have been drawn.
Google's exact `OverQuotaMapError` console record is forwarded unchanged and
latches a document-wide stop: show **Map quota reached**, stop layer work and
do not construct another map. Thrown errors with the same code also stop
construction. No keys, map ID, project quota or operator configuration change.

Expanded Navigator stays in the normal widget flow, including stacked mobile
rails. Only focused layout reserves the existing conversation beside the journey
on desktop or above a bounded, scrollable Navigator on mobile.
Shared card controls, single-line inputs and dropdowns use the same compact
20-pixel desktop height and 44-pixel mobile/touch targets; multiline content
and driving-safe controls retain their larger layouts.
Header controls share their complete border, background and foreground styling
across native and standard cards. Compact sizing removes padding rather than
shrinking their existing text or action icons.
Leaving focus restores the other widgets without changing
their saved placement. Isolated browser checks cover expanded, focused and
minimized layouts from 320 to 1920 pixels wide, including both widget rails,
mixed card types and matching control heights. The pre-normalization v5.60.0
styles reproduced the mobile overlap as a rejecting control. These checks use no live map or voice
service and do not qualify actual device keyboard behavior.

## Native configuration and required APIs

Follow [full-stack setup](full-stack-setup.md) first. Reuse an existing authorized
Gateway; do not install another one for this feature. Fresh native source installs
bundle `snfx-navigator`, but do not enable it or authorize Google.

Navigator is a separately installable plugin package, not an OpenClaw fork.
It imports public SDK subpaths and must be qualified against an unmodified
upstream runtime before deployment. Tool execution uses the host's version-2
invocation/session context; authenticated app RPC handlers alone use the
SDK's authenticated Gateway dispatch bridge. No patched module names or
synthetic operator credentials are required. OpenClaw plugin APIs are
experimental: qualify host upgrades rather than assuming future compatibility.
Disable/uninstall Navigator with the normal plugin CLI without removing
unrelated plugins, tools, sessions or account configuration.

An isolated unmodified upstream 2026.11.3 image qualified ordinary package
installation, an actual tool-calling turn against a synthetic local model,
authenticated journey/Admin RPCs, private key save/readback/clear, stale-save
denial and wrong-session denial. Normal disable/re-enable/uninstall also
preserved the Gateway PID, session keys, jobs and package-external private
configuration. The successful fixture used fresh tmpfs.
The same agent preparation on a NAS bind rejected staged hardlink publication,
so this proof does not qualify an existing installation's storage or upgrade.
No real model account, Google request or production state was used.

Package `integrations/openclaw/snfx-navigator` with `npm pack`, then install the
reviewed package using the installed OpenClaw plugin CLI and its explicit source
and capability-consent controls. Enable `snfx-navigator` and authorize only the
selected optional tool `frost_navigator` through native tool policy. Preserve
existing allowlists, unrelated tools and account configuration. Use normal plugin
inspect/reload/disable/uninstall commands, rather than copying into or patching
OpenClaw's core. Validate configuration and qualify the live runtime registration;
a cold plugin listing is not a successful tool invocation.

Plugin configuration:

| Field | Meaning |
| --- | --- |
| `serverKeyFile` | Private regular UTF-8 file containing a server-restricted Google API key; never in source or images |
| `browserKey` | Separate Maps JavaScript key restricted to the exact authorized browser origins and Maps JavaScript API |
| `vectorMapId` | Optional operator-created Google map ID with vector rendering enabled; required for the cinematic WebGL layer, not the standard map |
| `symbolicPlaces` | Optional private symbolic names such as `HOME`, each with `latitude` and `longitude`; no default home |

**Admin → Widgets → Navigator** provides separate icon-first setup controls for
the two Google keys and optional vector map ID. It loads existing native Maps
configuration if no Admin override exists, and saves an exact-readback-verified
override in OpenClaw's private local `credentials/snfx-navigator/google-maps.json`
using the native secret-file runtime. Status returns configured booleans, never
keys. Blank key fields preserve existing values; explicit removal disables both
keys without falling back to the old native config. Setup needs current native
`operator.admin` authority and an installed/enabled plugin; it does not install
the plugin, grant tools or authenticate Google billing. No Google search/model
credentials are automatically repurposed.

The same Admin form manages up to 20 **installation-wide saved locations**:
Home, Work and custom names, each with a complete address. Names are unique
(case-insensitive, up to 40 ASCII letters/digits/spaces/underscores/hyphens,
starting with a letter); addresses are limited to 250 characters. These are
shared operator settings, not private per-user profiles. They stay in private
native storage alongside Maps setup, never in reusable source. Existing
key-only settings migrate when saved. Blank API key fields preserve keys;
removing a saved location requires removing its row and saving.

With native plugin **1.0.5 or later**, save the server-restricted Maps key first,
then type an address in a saved-location row. A 400 ms debounce searches Google
Places after at least three characters; the search icon retries explicitly.
Choose an exact result, even if only one is returned, then save Navigator setup.
This stores the selected Google place ID, address and exact coordinates with
the alias. Lookup itself is read-only, needs current `operator.admin` authority,
and never creates a journey or saves settings. It uses the existing private
server key; neither that key nor a browser key is included in lookup receipts.
Provider errors, empty results and settings changes are explicit; late results
for edited/removed rows are ignored.

Pass an exact saved name as a route endpoint. A pinned location reuses its saved
coordinates without geocoding the address again. Editing the address invalidates
the pin and requires a fresh selection before saving. Changing only its alias
does not invalidate the coordinates. Existing address-only locations remain
readable and can be preserved unchanged; until explicitly pinned, they continue
through the normal provider resolution and ambiguity flow. Admin names take precedence
over same-named legacy `symbolicPlaces`; other legacy names remain available.
Frost sees available names, not an entire saved-address directory. Missing
Home/Work requires clarification, never a guess based on an earlier journey.
The styled **Widget settings** link at the top of the catalogue opens the
existing protected Admin Widgets panel.

Opening Navigator automatically requests browser location permission over HTTPS
or localhost, once per conversation while the widget is active and expanded.
**Use my location** explicitly retries after a denial or failed observation.
After consent, the widget shares the observed position with native Navigator
in the current conversation and defaults an empty origin to `CURRENT_LOCATION`.
Without a journey, the map starts at that available position at zoom 13, otherwise
the configured pinned Home (or legacy `HOME` coordinates), then a resolved
selected place. The widget-only receipt carries Home coordinates without adding
them to model/tool receipts. An unpinned address still needs normal resolution.
It waits for a real location rather
than displaying the world at 0,0. No instance coordinates are built into source;
ordinary refreshes retain the viewport, and Recenter restores the location view.
Automatic sharing never overwrites an explicitly entered origin or existing
journey. With native plugin **1.0.6 or later**, a new destination without an
explicit from-to origin uses current location, not the previous journey's origin.
Route-only follow-ups keep the existing journey; a current-location origin is
resolved against the latest unexpired observation. Explicit from-to requests
always retain their supplied origin. Permission denial is not retried on polling.
While a position is missing or permission is pending/denied, route submission
asks the user to **Use my location** or enter an origin instead of sending a
current-location route without coordinates. A native `current-location-required`
rejection also returns that actionable message, not a generic provider failure.
Frost can use that token for 15 minutes; normal prompt context includes only
availability and observation time, never raw browser coordinates. Selection
does not calculate a route or change Home. Conversation switches, account
reset and widget stop invalidate pending browser callbacks; Clear removes
the current location. The separate current-position selection is not written
to saved journey files. An explicitly saved journey can still contain its
chosen endpoint coordinates as before. Denied permission, stale observations
and unavailable positioning report errors and allow manual origin entry.

Native mutations require the exact latest `state.revision` as
`expectedRevision`. Tool schema and guidance make that requirement explicit;
missing/stale revisions return a structured rejected result, not a successful
journey or provider retry. The recovery instruction is one fresh snapshot and
one deliberate retry, then stop and explain any continuing conflict.
It never substitutes another UUID or automatically repeats a mutation.

Required Google APIs: **Maps JavaScript API**, **Routes API** and **Places API
(New)**. Text Search supplies bounded place resolution. Enable billing, quotas,
API restrictions and server-origin/IP restrictions under the operator's account.
The browser key is intentionally returned only through authenticated Navigator
requests; the server key is never returned to Frost, the browser or diagnostics.
Google Maps owns base-map attribution. Route cards also identify Google Maps.
Review the provider's current licensing, regional rules and permitted caching
before enabling the integration.

Native gateway APIs: `sessions.describe`, `snfx.navigator.execute` and Admin-only
`snfx.navigator.settings.get` / `snfx.navigator.settings.update` /
`snfx.navigator.settings.lookup`.
The app requires native OpenClaw mode and an already established, owned
OpenClaw conversation. Disabled plugins, expired sessions and unavailable
credentials produce explicit errors rather than fixture or “ready” data.

Voice manipulation uses the **existing** native Frost turn and `frost_navigator`.
No browser speech recognition or new TTS is installed. The native tool exposes
structured operations, not a second user-facing answer. The app supplies only
bounded visible entity IDs/labels as untrusted turn context; snapshot/current
revision remains authoritative before updates.
Plugin 1.0.3 returns compact model-facing journey facts, exact selection IDs and
departure calculations, not route geometry, browser keys or a duplicate state
in `result`. The authenticated widget gateway retains complete rendering data.
Model-facing provider warning excerpts are bounded; counts and an explicit
truncation flag identify incomplete warning text.
The asynchronous Maps SDK loader waits for its readiness callback before
initializing the map and its vector overlay. Cinematic graphics still require
the operator's vector map ID and a supported WebGL browser.
Google may reject a software-only or performance-caveated WebGL context and
fall back to raster even with a valid vector map ID. Navigator reports that
actual rendering mode, releases its vector overlay and retains standard routes;
a configured ID or an ordinary WebGL context alone is not proof of vector support.

## Privacy, retention and actions

Route requests contain coordinates and routing options, not meeting subjects,
customer names or calendar descriptions. Place searches explicitly send the
entered address/query. Do not put confidential meeting text into a place query.
Provider errors and app diagnostics log bounded error codes, not coordinates,
queries, keys or raw upstream payloads.

Temporary contexts are bounded to 128 native sessions and expire after 24 hours.
Route estimates/geometry become unavailable after five minutes; recalculate.
Calendar-transition route/slack estimates expire with their provider receipt.
Explicit saves use private native state under `navigator/`, keyed by a hash of
agent/session identity. Only journey intent is saved: provider route geometry,
departure estimates, search results and calendar/day-path data are excluded.
Saved intent expires on access after 24 hours; it is not a permanent history
store. Native-state backups can still retain older intent and require the
operator's normal private-state retention policy.

Clearing a journey removes its saved intent. Closing/minimizing does not erase
an active journey. Switching conversations resets the rendered selection and
location consent context. Navigation handoff first presents a link warning that
coordinates will be shared with Google Maps; it never opens or publishes a live
location URL automatically.
Reviewed handoff links are removed on journey updates and conversation changes;
reviewing a link does not change the journey revision.

## Remaining acceptance work

### Cinematic layer

The map layer uses Google's `WebGLOverlayView` and the **map's existing WebGL
context**, with the existing Three.js import. It creates no second map canvas,
global animation loop, voice renderer or post-processing pipeline. Both standard
and vector maps use Google's built-in dark color scheme. An explicit viewport
height lets the SDK's percentage-height content render.
The SDK owns drawing; one cancellable redraw timer requests bounded active/idle frames.
On context loss, scene resources release their Three.js disposal listeners before
the renderer is disposed. Restoration reuses the CPU-side route buffers with a
new renderer on the same map-owned context; teardown never forces context loss.
Route projection uses the SDK's exact latitude/longitude transformation rather
than guessed local Cartesian coordinates. GPU ribbons and arclength-following
particles use pooled buffers with the existing 1,500-point limit. Destination
energy nodes replace conventional pin imagery. These indicate places in a
**plan**, never observed vehicle movement or verified readiness.

Fresh route receipts reveal route energy over 1,000 ms; replaced-route energy
fades over 700 ms. Manual map manipulation suppresses automatic route fitting
until six seconds of quiet. Eco, Balanced and Cinematic icon controls bound
particles at 0, 128 and 256; Balanced requests 26 idle frames per second and
60 during activity. Cinematic is the default on desktop and mobile, requesting
30 idle frames per second and 60 during activity. Theme & Visuals owns the selected
quality. Only a full three-second window with overlay CPU p95 above 33 ms can
temporarily reduce Cinematic to Balanced; automatic reduction never selects Eco,
including from Balanced. Scheduling delays caused by other canvases do not count
as overlay CPU load. Ten seconds of stable overlay frames restore Cinematic;
hiding, context loss and callback gaps reset the observation window rather than
counting suspended time as stable rendering. The label retains the selected theme,
showing **Cinematic (reduced)** while degraded. Explicit Eco remains available,
and driving-safe presentation still uses Eco.
These are requested budgets, **not measured live Google-map performance**.
Reduced motion removes particle flow and redraw scheduling while idle;
document hiding cancels redraws, and minimizing/closing releases the overlay.
The compact orb uses lightweight SVG orbits and a plan core, not a new renderer.
Its route/stale/checking states describe route data, not verified vehicle readiness.
The title stays first in the card heading; the orb toggles the actual expanded
and collapsed presentation and can reopen a minimized card. Display, travel-mode
and quality controls visibly mark the selected state, including automatic quality
adaptation.

On supported browsers a 780 ms coordinated transition folds the actual projected
route into the compact orb and unfolds it back into map space. The destination
moves with the route, the map resolves underneath and controls resolve last.
The existing map renderer supplies screen geometry; the transition preserves
every projected route vertex and creates no separate WebGL context, JavaScript
animation loop or source request. Closing retains the map until the fold ends,
then releases it. Selection, day preview and journey identity remain in Frost.
Map input, route replacement, conversation changes, hiding and reduced-motion
changes cancel animations and release their timers. Reduced motion, an off-screen
orb/route, absent projection or unsupported SVG path interpolation uses immediate
presentation instead; it does not fabricate geometry or claim a cinematic pass.
Coordinate-free visual metrics include local morph state, point count and the
requested duration. Real Google-map alignment and device performance still need
live supported-browser/mobile qualification. An isolated browser fixture checked
actual SVG path interpolation, destination alignment and interruption cleanup in
634- and 360-pixel panels. The embedded browser requested reduced motion, which
the normal control honored; interpolation was tested with an explicit
fixture-only motion preference. This is not a live Maps or mobile-device pass.

Day-path calculations retain resolved locations for accepted, non-private
commitments (plugin 1.0.1 or later). Older plugin receipts remain usable as
text-only day paths. The map draws only provider-returned transition geometry, with
distinct impossible/tight/feasible colors and muted expired estimates. Selecting
a stage or using the keyboard-accessible time slider previews that part of the
plan; it does not track a person, fetch calendar records, recalculate routes or
activate monitoring. A travel gap previews the next commitment. Return to journey
restores the current journey, and driving-safe mode or a conversation switch
clears the preview. Skipped/private events never acquire spatial markers.
Frost receives bounded event IDs, location labels, status and preview time, not
map coordinates, as untrusted display context.

`visualMetrics()` on the widget exposes local, coordinate-free development
measurements: callback/frame timing, overlay CPU p95 (null until a complete
three-second observation window), selected/effective quality, draw calls, triangles, particles and
renderer resource counts. Native base-map cost is explicitly unavailable;
overlay CPU time is not represented as GPU/base-map cost. Metrics are neither
normal user-facing copy nor sent to a server.

An absent vector ID, unavailable context or shader failure explicitly reports
the cinematic layer unavailable and keeps the standard map and controls usable.
Raster or unavailable overlays select the standard/Eco presentation.
Balanced/Cinematic remain clickable and rebuild the map to retry the requested
quality; a failed retry still reports standard rendering, never active cinematic
graphics. Missing vector-map configuration disables advanced choices until setup.
Reload map also rebuilds the map and retries the overlay.
A runtime switch back to vector rendering restores the overlay with
the current route, selected quality and driving-safe state; obsolete asynchronous
callbacks cannot restore a discarded overlay. Both the operator's JavaScript
vector map ID in Google Cloud and browser hardware acceleration are prerequisites.
On Edge, inspect `edge://gpu` in the actual viewing browser when
fallback persists: the preference toggle alone does not establish hardware WebGL.
A powerful GPU alone does not prove either prerequisite is satisfied.
The application CSP permits `mapsresources-pa.googleapis.com` for connections
and images, and permits connections to `https://www.gstatic.com/maps/` and
`data:` for Google's vector styles and shared-label worker. Reverse-proxy CSP
overrides must also permit these resources. Hardware WebGL availability does
not bypass a blocked network request.
Cloud map styling belongs to the operator's vector-map configuration; no demo
map ID, key or instance style is supplied. A configured vector map explicitly
requests Google's stock vector rendering type; unsupported browsers still need
real runtime qualification. Audi readings do not establish a current vehicle
location, so no vehicle position or movement is fabricated.

Destination weather reuses the existing enabled Weather service and its fixed
Open-Meteo provider, without changing its configured widget location. Destination
requests use UTC and include the current hourly interval. A fresh route and a
forecast interval containing its arrival time are required; missing, expired,
local-wall-time-only or out-of-window forecasts remain unavailable/partial.
The next five intervals bound this view; it is not an unlimited future forecast.
Available forecasts expose the condition, temperature, rain probability, actual
observation time and interval. Only the matching current journey destination
gets that forecast in its marker label, never a different day-path commitment.
Rain probability alone is not an all-weather safety assessment.
The shared in-memory Weather cache retains at most 16 location configurations;
destination reads do not evict the configured widget after every fetch.
Turning Weather off prevents both new destination requests and cached reads.

This is the first cinematic map layer, **not completion of the cinematic
addendum**. Spatial plan/time preview and a projected-route orb morph are
implemented in source, but live spatial continuity, Audi acknowledgements, richer qualified weather/Audi
visuals, camera timing and live/mobile performance acceptance remain outstanding.

**Navigator live acceptance (2026-12-09):** VECTOR, tilt and rotate are
user-confirmed and done. Sustained-load quality/recovery and the no-journey
shared-location/Home zoom-13 start are follow-ups awaiting the signed app-only
patch and live recheck; source controls alone do not establish deployment.

**Audi is sourced from the existing Home Assistant integration.** No separate
vehicle service or duplicate Audi visualization is introduced. Navigator reuses
the existing Audi control widget's configured Home Assistant snapshot for
driving journeys, honors its administrator availability and rejects stale or
unknown readings. Only bounded range/battery observations are projected; entity
IDs and raw attributes remain at the source. Range adequacy is never a vehicle
readiness or preparation acknowledgement. Navigator opens the existing Audi or
Home Assistant widget, and its preparation control drafts a request in
Frost to resolve current Audi entities/capabilities, preserve native approval
policy and verify the requested effect with fresh Home Assistant readings.
That draft is not execution or a vehicle-readiness receipt. Journey-bound Audi
observation/acknowledgement integration still needs qualification.

**Calendar is sourced from the existing authorized OpenClaw M365 integration.**
Native Frost must retrieve accepted commitments through that integration before
passing their bounded times/locations to Navigator; no separate calendar
service, Graph account or direct browser calendar access is introduced.
The existing M365 account/resource policy and exact calendar-write approvals
remain authoritative. Direct-source retrieval and travel-block proposal
integration still need qualification against its actual native tool contracts.
Plugin 1.0.2 accepts source event IDs up to the calendar capability's 512-character
limit and validates boolean privacy/status flags before any routing; malformed
flags fail the whole calculation rather than exposing a private location.
Cancelled events remain non-spatial. The new calendar controls draft requests
through Frost; no browser-side Graph client or calendar write is introduced.

Stock native automation discovery advertises caller-scoped creation even where
management visibility is restricted. Such a restriction is not evidence that
creation is unavailable, nor permission to recreate a hidden known job.
Navigator guidance now routes requested monitoring to that discovered native
contract, requiring finite expiry, bounded headless read-only checks, visible
journey/condition/check/response details and native pause/delete controls.
It requires the actual native creation receipt before claiming activation and
otherwise reports monitoring blocked. This is orchestration guidance and a
reviewed request draft, **not an implemented or qualified travel watcher**.

Governed travel watcher integration, direct calendar-source retrieval/travel-block proposals,
cross-widget Awareness/Action Horizon
observations and full natural-command qualification remain
unimplemented. No perpetual timer is presented as an OpenClaw watcher. The
widget's visible refresh only synchronizes native state; it does not poll traffic.
The provider abstraction reports unsupported reverse-geocoding, place-detail,
travel-time-area and whole-city avoidance operations explicitly.

Live Google map rendering, actual pinned Gateway SDK loading/tool invocation,
voice/barge-in acceptance, active-map performance and visual regression captures
must still be qualified on an authorized instance. Offline tests or a syntax
build do not establish those outcomes.

## Migration, deployment and rollback

No database migration, home default, account onboarding or new service topology
is introduced. Generic app builds include the Navigator modules; native fresh
installation packaging includes the opt-in plugin.

For an existing deployment, first confirm its host, driver, selected services and
private configuration. Use its reviewed app build/deploy lifecycle from
[Athena lifecycle](athena-lifecycle.md), not the fresh installer. Update/install
the native plugin separately at its existing owner. Do not publish an image or
deploy to an inferred historical host. Run `npm run ci:fast` and the relevant
full regression suites before promotion; this is JavaScript with no bundler or
TypeScript build.

Rollback: disable `snfx-navigator` and its optional native tool, close the
Navigator widget, and restore the preceding app image through the deployment's
reviewed rollback procedure. Existing Weather and conversation/voice services
are not replaced. Preserve private journey state for review or remove only the
exact native `navigator` directory through the operator's private-state process.
