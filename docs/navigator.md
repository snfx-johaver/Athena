# Frost Navigator in Athena

Navigator is an opt-in contextual widget in the existing Frost command center.
It is not a site section, route, assistant or voice pipeline. Enable/use it in
the existing widget catalogue. It starts removed from the layout and can open
for a spatial request such as “Show me the route” or “When should I leave?”
The existing Frost composer and microphone remain in the existing conversation.

## Implemented surface

- Collapsed, expanded, focused and minimized journey states, plus close/clear.
- Driving, transit, walking and cycling routes through Google Routes; alternatives,
  mode comparison, explicit waypoints and supported road restrictions.
- Places search, exact selection IDs, retained ambiguous-place commands, route
  selection and pointer/focus observations in the current native conversation.
- Inspectable leave-by calculation with explicit arrival, parking, walking,
  transfer, uncertainty and preparation buffers, supplied in seconds.
- Journey stages and day-path/transition analysis from supplied accepted,
  timezone-aware commitments. Private, online, declined, tentative, all-day,
  missing-location and out-of-office commitments are excluded from routing.
- An authenticated, CSRF-protected native gateway bridge. The native plugin
  checks current invocation/operator authority and physical session identity.
- Existing Weather capability consumption for a matching configured destination.
  Current conditions are **not** presented as an arrival forecast.
- Explicit location consent, lazy map loading, bounded overview geometry,
  keyboard controls, reduced-motion styling and reviewed navigation handoff.
- Temporary conversation state and explicitly saved journey intent. A different
  conversation cannot reuse the prior selection or pointer context.

These are source-level capabilities, not a claim of live deployment acceptance.
`npm run test:navigator` exercises production calculation, storage, provider and
widget code with isolated fixtures. It is enrolled in `test:unit` through
`test:native-entry`. Fixture routes never appear in production.

Focused docked layout reserves the existing conversation beside the journey
on desktop; expanded/focused mobile layout keeps the composer above a bounded,
scrollable Navigator. Leaving focus restores the other widgets without changing
their saved placement. Isolated browser fixtures at 1440 × 900 and 390 × 844
confirmed composer reachability, non-overlap and reversible focus, including a
disabled-stylesheet rejecting control. These fixtures use no live map or voice
service and do not qualify floating layouts or actual device keyboard behavior.

## Native configuration and required APIs

Follow [full-stack setup](full-stack-setup.md) first. Reuse an existing authorized
Gateway; do not install another one for this feature. Fresh native source installs
bundle `snfx-navigator`, but do not enable it or authorize Google.

Install the folder `integrations/openclaw/snfx-navigator` in the private native
extension location, enable plugin `snfx-navigator`, and authorize optional tool
`frost_navigator` through the native tool policy. Add its load path using the same
native configuration mechanism as other selected plugins. Validate configuration
with the installed native CLI before restarting the Gateway.

Plugin configuration:

| Field | Meaning |
| --- | --- |
| `serverKeyFile` | Private regular UTF-8 file containing a server-restricted Google API key; never in source or images |
| `browserKey` | Separate Maps JavaScript key restricted to the exact authorized browser origins and Maps JavaScript API |
| `symbolicPlaces` | Optional private symbolic names such as `HOME`, each with `latitude` and `longitude`; no default home |

Required Google APIs: **Maps JavaScript API**, **Routes API** and **Places API
(New)**. Text Search supplies bounded place resolution. Enable billing, quotas,
API restrictions and server-origin/IP restrictions under the operator's account.
The browser key is intentionally returned only through authenticated Navigator
requests; the server key is never returned to Frost, the browser or diagnostics.
Google Maps owns base-map attribution. Route cards also identify Google Maps.
Review the provider's current licensing, regional rules and permitted caching
before enabling the integration.

Native gateway APIs: `sessions.describe` and `snfx.navigator.execute`.
The app requires native OpenClaw mode and an already established, owned
OpenClaw conversation. Disabled plugins, expired sessions and unavailable
credentials produce explicit errors rather than fixture or “ready” data.

Voice manipulation uses the **existing** native Frost turn and `frost_navigator`.
No browser speech recognition or new TTS is installed. The native tool exposes
structured operations, not a second user-facing answer. The app supplies only
bounded visible entity IDs/labels as untrusted turn context; snapshot/current
revision remains authoritative before updates.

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

This checkout has **no Audi widget or vehicle capability implementation**.
Navigator reports vehicle state unavailable; it does not fabricate readiness or
send vehicle commands. Its Audi launcher can only focus a future existing widget
when that widget is registered. Vehicle-preparation buttons draft a request in
Frost, preserving the existing approval/outcome workflow, not a command receipt.

Governed travel watchers, direct calendar-source retrieval/travel-block proposals,
destination-window weather qualification, cross-widget Awareness/Action Horizon
observations, driving-safe mode and full natural-command qualification remain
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
