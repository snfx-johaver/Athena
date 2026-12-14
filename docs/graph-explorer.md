# Graph Explorer

Graph Explorer is a read-only knowledge landscape in the authenticated Grid
section and the Frost widget. The other Grid views and their shared renderer
are unchanged. Both Explorer entry points use the same persistent Canvas scene.

## Explore

The initial landscape contains server-counted type aggregates, not an arbitrary
entity sample. Select a domain to reveal its source subclusters, then a source
to reveal bounded, degree-ranked entities. Search can reveal an entity directly;
its connected neighbourhood loads progressively. Aggregate dot density is
bounded to 64 marks per aggregate and represents member count, not extra
independently identified entities.

Use the search icon or `/` while focused in Explorer. Type-ahead searches are
server-bounded and superseded requests are cancelled. Arrow keys select results;
Enter reveals one. Recent selections stay local to the mounted Explorer.
**Browse nodes** provides keyboard access to the loaded graph objects.

Ordinary Grid snapshot updates refresh graph data in the existing scene, keeping
its camera, perspective, selection, filters and navigation history. The Explorer
refresh control uses the same data refresh path. Switching Grid tabs, changing
the tab markup, reloading Grid or signing out disposes the mounted scene.

Drag to orbit, Shift-drag or right-drag to pan, and scroll or pinch to zoom.
Canvas arrow keys orbit; `+` and `-` zoom. The toolbar provides Back, Forward,
Landscape, Fit, zoom, pause, refresh and fullscreen. Escape dismisses details or
steps back. Reduced motion removes idle rotation, particles and long morphs.
Offscreen and background scenes stop requesting animation frames.
Controls, evidence text and Canvas labels respect the shared readable-text floor.
The projected viewport follows measured chrome bounds, including site density
and larger text, instead of reserving fixed pixel bands.

## Perspectives

The same entity IDs, selection and loaded context persist as positions, opacity,
size and camera interpolate with cubic easing over 1.45 seconds.

| Perspective | Geometry and controls |
|---|---|
| Universe | Deterministic, separated type domains and source subclusters; member density uses actual aggregate counts. |
| Neighbourhood | Selected entity at focus; inbound/outbound relationship sectors and one/two-hop layers; direction, predicate and source filters; bounded Show more. |
| Paths | Select source/destination through entity actions, visible nodes or search; swap/clear endpoints; choose direction and bounded alternative routes. Actual relationship IDs control ordered illumination and directional pulses. |
| Timeline | Curved type lanes with a distinct undated region; select a supported date kind and cutoff. Entity placement uses its own date or the earliest supporting relationship of that same kind. Dates and evidence remain available as progressive detail. |
| Provenance | Actual source-system references anchor supporting entities; source-coloured travel denotes lineage, not throughput. Missing provenance remains neutral. |
| Graph Health | Connected components, isolated entities and degree are measured in the loaded scope. Server findings retain their own bounds and unknown states. Stale projections and supported provenance gaps are distinct from unknown metadata. Duplicate candidates are not confirmed duplicates. |

The compact summary distinguishes total Explorer entities/relationship records
from canonical Keeper relationships. The scene caption separately reports loaded
entities and visual entity edges, or aggregate objects, represented entities and
bundled connections, as well as truncated results.
Loaded-scope diagnostics are not a whole-graph census. No-path results refer only
to the requested direction, depth and scope.
Creation and update dates, when available, use loaded entity metadata only.
They do not query or relabel relationship observation dates.

## Evidence and authority

The secondary inspector exposes classification, loaded relationships, provenance
and sync status. IDs and revisions stay behind technical details. Relationship
evidence can be opened individually. Geometry never grants authority or implies
causality, confidence, execution or live traffic.

Ask Frost uses the existing visible Frost composer. Existing drafts are left
unchanged. Context includes the selected entity, perspective, active route,
time cutoff and at most twenty loaded relationships. Submission is not reported
as confirmed delivery. Explorer adds no graph editing or autonomous reasoning.

Observed/stored records use circles, deterministic derivations use diamonds,
inferences use dashed diamonds, confirmed records use double rings, and unknown
classification uses an outline. Retractions use a strike; stale records dim.
Derived edges use long dashes, inferences short dashes, and unclassified edges
faint dots; relationship evidence remains available behind an explicit action.
New knowledge classes use the existing type/source grouping without a new view.

## Discovery controls

The existing Admin Architecture discovery area contains a compact Knowledge
discovery group. Saved settings govern enabled state, configuration, retained
communications and linked task outcomes; processing limits are progressive detail. Settings
save separately through the existing Architecture configuration endpoint and
are read back before confirmation. Source receipts show measured counts,
checkpoint coverage, pipeline version and semantic availability. Missing source
metadata stays unknown, not zero. Status refresh preserves unsaved controls.

See [Keeper structured knowledge](keeper-structured-knowledge.md) for server
authorization, projection and query contracts. Geometry regressions run with
`node tests/graph-explorer-ui.js` and are enrolled in `npm run test:keeper`.

The [isolated graph rebuild](graph-rebuild.md) does not change the live
Explorer graph. Its ontology and staging store are inactive until their
admission and migration gates have been established.
