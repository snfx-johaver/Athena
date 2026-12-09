# Native Home Automation widget parity

Development reference: Mushroom Addition **v0.12.1**, commit
`c20d1d3be789731f97669b3fd9dde77a0ba9a29b`. This is not a runtime dependency.
Native rendering lives in `public/js/frost/homeAutomationWidgets.js`; styling
in `public/css/frost-home-automation-widgets.css`. Portable numeric, light-color,
unit conversion, freshness and signed energy-balance logic is reused with
semantic Companion capabilities instead of raw HA entity access. The full
upstream MIT notice is in `third-party/mushroom-addition.txt`.

The compact Car composition also adapts the inspected Vehicle Status Card
v1.26.1 indicator, range and detail-tile templates used by the reference card.
Its full MIT notice and source paths are in `third-party/vehicle-status-card.txt`.
The engine and its HA runtime are not bundled. Default presentation uses a small
indicator grid with expandable openings, one segmented battery/range pill, a
vehicle-name header, optional swipeable pictures and grouped compact detail
tiles. Shared vehicle prefixes are removed from source labels without changing
explicit custom labels. Security similarly uses opening-count
chips and alarm, lock, motion and camera-privacy tiles. Unmapped or incomplete
coverage stays unknown. Alarm/lock/privacy and vehicle command buttons execute
only individually exposed, supported Companion actions; unavailable commands
stay disabled. Smoke and water readings are recognized without requiring every
optional security category to be mapped.

| Reference source | Native equivalent | Deliberate boundary |
| --- | --- | --- |
| `src/light-area.ts`, `src/renderers.ts` light renderer, `src/editor-schema.ts` light controls | Area/group/member cards; direct member state; On/Off, percent brightness, hue and kelvin sliders; icon control selection retained during polling; light color; member density, expansion, ordering, labels, visibility; normal/full collapse; associated or explicitly selected scenes in coverflow or button layout | Companion performs raw-entity area/group scene discovery. Hue uses the existing bounded RGB action, preserving source saturation. Coverflow is native scroll-snap with mouse drag, touch, keyboard and previous/next navigation; browsing never activates a scene. Controls require explicit exposed actions and current source availability, not just inferred device type. |
| `src/energy-monitor/config.ts`, `data.ts`, renderer and editor | Graphics-first boundary-flow scene; signed grid and battery directions; solar, battery, EV, dedicated solar-to-EV/battery-to-EV readings; measured or verified calculated house power; absent equipment; W/kW/MW conversion; stale, bad-unit and balance warnings; width, units, threshold and animation options | No electrical roles inferred from names. Only explicit absence means zero. EV is not subtracted from house or used to infer source allocation. No history, billing, planning or device control. |
| `src/car-advanced/config.ts`, `card.ts`, `editor.ts`; engine inspected, not copied | Indicators, Vehicle range, Images, Map, Buttons in configurable order; compact/advanced presets; multiple generic vehicles; item labels/icons/state/badge/bar, selection, visibility and ordering; electric range, charge state and progress; ordered state-selected images; authenticated location details; bounded controls or information/status buttons | No HA Jinja, custom Lovelace cards, arbitrary service/action scripts, template subscriptions, engine bundle, HA media descriptor/upload resolver, tire-card engine or hold/double-tap execution. |
| Car `layout_config.section_order` | Native `sections:[{id,label,visible}]`; explicit omitted sections stay omitted; `[]` hides all | Shared Athena editor owns general density, appearance, layout, preview and persisted presentation. |
| Car `mini_map` | Explicit exposed tracker; checked coordinates; configurable height/zoom/interaction; automatic reuse of the existing Navigator Google map provider | The separate map-only configuration route requires no conversation. Generic vehicles have no history; the opt-in profile uses only separately exposed Companion history. No new map provider, geocoding or HA custom map cards. |
| Car `images` / `images_swipe` | Companion-configured vehicle pictures through authenticated opaque image capabilities; optional ordered same-origin overrides, carousel dots, mouse drag, touch scroll-snap, keyboard navigation, state predicates, height and contain/cover; selection retained across refreshes | Multiple views require multiple exposed pictures or configured same-origin images. No raw HA picture path or token reaches the browser; no remote image tracking. No coverflow, autoplay or HA image-entity/media resolution. |
| Car range and button layout | Range row/column arrangement, gauge maximum and target annotation; responsive button columns; safe native information views and site navigation | Generic charge targets are presentation only. The opt-in profile can edit a separately approved bounded target. Commands exist only when Companion supplies an explicit bounded control. |

## Integration contract

Load the script as a side-effect module or a script tag; it publishes
`window.FrostHomeAutomationWidgets` (also CommonJS-exported for pure tests).

- `renderLights(snapshot, presentation)`, `renderEnergy(snapshot, presentation)`,
  `renderCar(snapshot, presentation)` return escaped native HTML.
- `bind(root, {onAction,onNavigate,onError})` installs delegated controls and image
  error presentation and returns a cleanup function. Rebind after replacing the
  root. `onAction` receives `{capabilityId,action,parameters,expectedRevision}`.
  The caller posts to the authenticated bounded action route and refreshes
  confirmed state. No optimistic state or retry of real actions is performed.
  Optional `getMapConfiguration()` returns only the map-only Navigator
  configuration; it is invoked automatically for valid exposed
  locations on binding, and after an explicit retry if loading fails.
  Optional `loadMapModule()` permits a test adapter; production dynamically reuses
  `navigatorMap.js` without importing any journey, route or saved-place data.
- `normalizeConfig(kind, presentation)` validates widget-specific options while
  retaining common editor settings. `audi`/`vehicles` alias `car`.
- `sectionsFor(kind)` exposes native section definitions.
  `fieldsFor(kind,snapshot)` exposes flat controls and capability-backed `items`
  fields with `options` and `itemFields` for the shared visual editor.

Snapshots use `{revision,capabilities,groups,stale}`; groups are opaque capability
ID lists. Raw provider identifiers never enter this renderer. Light attributes
use `memberIds`/`sceneIds`; Energy uses explicit `gridPositive`, `batteryPositive`,
`deriveHome`, `homeBoundary`, `absent`. Vehicle grouping uses `vehicleId`.
An envelope marked stale disables every control even if individual observations
have recent timestamps. Missing/unavailable values are never presented as zero,
unlocked, off, not charging or secure.
Light and scene observation times describe last changes/activations, not last
successful reads: unchanged lights and never-activated available scenes remain
controllable. Explicit source staleness and stale envelopes still disable them.
Scene position and the selected slider survive confirmed snapshot refreshes;
slider draft labels update locally, with one bounded action on commit.

The existing compact `audi` renderer remains the integration owner's compatibility
fallback for an unpaired Companion, preserving existing Q6 mapping and visuals.
Companion failures other than explicitly unpaired must not silently restore that
fallback. Widget-specific tests run with `node tests/home-automation-widgets.js`;
the integration owner enrolls this test in the repository unit suite.

## Opt-in vehicle card profile

The Companion can explicitly expose `vehicle_card_v1` with opaque vehicle and
slot identifiers. It selects the reference-style five indicators, expandable
openings, charge/range bar, two authenticated pictures, map and six inline
subcards. The dynamic first picture follows the configured HA image entity; the
second is an independently selected static image. Missing or ambiguous sources
remain unavailable. Ordinary non-profile vehicles retain their existing UI.
Indicator more-info is a native Athena dialog, not the HA dialog; it exposes
lock/unlock only when individually authorized. The six subcards replace the
main card until closed; opening one never sends a device action.
The separately selected climate entity is a read-only row, distinct from the
climate state sensor; it grants no thermostat controls.

Car range retains the explicitly selected Companion range source, never an
estimate from battery percentage or a substitute primary-engine range. Range
and charging readings are stale after 30 minutes without a vehicle measurement.
The same vehicle's exposed `last_updated` timestamp value takes precedence over
HA observation timestamps, so an unchanged range can remain current after a
confirmed vehicle update. Without that timestamp, freshness uses the source's
HA `last_updated` (`observedAt`), not the snapshot generation time. Missing or
invalid measurement times are not fresh.

Positive, available same-vehicle charging power in W/kW/MW or an explicit
read-only charging state can override `notReadyForCharging` for display.
Household grid power and a charger-enable switch never establish charging;
plug connection alone is shown as **Plugged in**, not active charging.
The original state, action identity and permissions remain unchanged.
Range/charging tooltips and indicator details expose the measured source, value
and measurement timestamp; a derived state also retains the reported enum.

Companion must explicitly approve every source, switch and bounded native action.
Number bounds and selection options are checked against the latest snapshot on
every action. Stop charging requires the configurable confirmation text.
Commands are accepted by Home Assistant, not proof of a physical effect;
rejections remain visible. Vehicle location history additionally requires its
own Companion opt-in. The authenticated endpoint returns at most 300 points for
the preceding twelve hours; missing history is reported rather than inferred
from the current position. One recorded point is accepted without drawing a
path. It never uses Navigator journey data. The map uses
the separate Navigator map-configuration endpoint and does not require a
conversation. Provider configuration and the Companion profile must be selected
and approved by the operator. Exact HA rendering and physical operation remain
unverified without access to the configured instance.
