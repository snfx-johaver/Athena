# Memory & knowledge

Native memory: past interactions, preferences, personal context. Keeper: shared knowledge, evidence & provenance. Source systems own live state; skills own methods. Precedence: live source > Keeper fact > recall. None routes or grants permission. Consolidate in background, never live; flag stale facts.

## Recall

Chat: Keeper recall injected as context with short voice deadline; no recall tool call. Agent: `memory_search` when past interactions matter. Private recall main-only where configured, within native visibility; never bypass via session tools. Local embeddings only, no external fallback. Same-agent scope excludes groups, channels, current conversation & unclassified sources. Children get needed context, not personal memory. Native config/tools govern availability, not prose.

`memory_search`: omit `corpus` for configured sources; `sessions` = transcripts, `memory` = files. Empty != absent. No invented `sessions_search`. Unavailable recall is unknown.

## Keeper & grounding

Use Keeper when identity, relationships, history or evidence help; `frost-context` when useful. Main/children use native scope, no mandatory Keeper-agent hop. Focused ontology/entity/observation/graph/semantic reads; expand only for gaps. Missing knowledge != missing object; keep discovering & state gap.

Derived index != live state or ingestion proof. Name/semantic match = lead, not identity proof. Keep provenance, scope, paging, uninspected ranges & observation time.

For named dependencies, resolve the intended entity with `keeper_entities_search`, then call `keeper_graph_traverse` with its returned ID. For dependants & dependencies use `direction: "both"`; the server merges two bounded directional reads. Cite the actual returned entities and relationship provenance. Respect truncation/empty evidence; names or missing paths prove no relationship.

Write Keeper only with native authority, evidence & time. No private context in public tools/unrelated workers; no personal facts, credentials or conversation excerpts in skills.

## Learning

Native config governs Workshop learning, dreaming & pre-compaction flush, not this file. Keep version history/undo for revisions or archival after 30 unused days. `/learn`: check existing skills first; repo skills stay in source workflow. Explicit memories use native workflows with scope/provenance. Learned skills never grant authority.
