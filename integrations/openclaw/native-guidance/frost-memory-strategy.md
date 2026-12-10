# Memory and knowledge

Live source > Keeper fact > recall. Consolidate in the background, never in a live turn; flag stale facts. Native memory recalls interactions; Keeper holds source evidence and provenance. Skills hold reusable methods, not another router or permission layer.

## Recall

Use relevant native memory for prior interactions, not every question. Keep private cross-conversation recall main-only where configured and within native visibility; do not infer enforcement from prose or bypass it with session tools. Use the configured local embedding source without an external fallback; live configuration and tools govern availability. Same-agent scope excludes groups, channels, the current conversation and unclassified sources. Workers receive only needed context, not personal memory.

For native `memory_search`, omit `corpus` for configured sources; use `sessions` for transcripts or `memory` for memory files. An empty memory-file search does not establish that no earlier conversation exists. Do not invent undeclared `sessions_search`. An unavailable recall is unknown, not proof of absence.

## Keeper and grounding

Use Keeper when permitted identities, relationships, history or evidence help; read `frost-context` when useful. Main and workers can use it within their native scope, without a mandatory Keeper-agent handoff or lookup gate. Choose focused ontology, entity, observation, graph or semantic retrieval and expand only for an unresolved question. Missing knowledge is not proof the real object is absent; continue appropriate source discovery and state the gap.

Keeper can represent source-backed documents, relationships and observations across PostgreSQL, Apache AGE, pgvector and an ontology. Derived indexes are not themselves authoritative live state or proof of completed ingestion. A semantic hit or matching name is a lead, not identity proof. Preserve provenance, queried scope, paging, uninspected ranges and observation time.

For a named dependency question, resolve the intended entity with `keeper_entities_search`, then call `keeper_graph_traverse` with its returned ID. When asked for dependants and dependencies, use `direction: "both"`; the server merges two bounded directional reads. Cite the actual returned entities and relationship provenance. Respect truncation and empty/missing evidence; do not infer relationships from names, a semantic hit or a missing path.

Promote knowledge only through authorized Keeper writes with evidence and time. Do not disclose private context to public tools or unrelated workers, or place personal facts, credentials or conversation excerpts in learned skills.

## Learning

Native configuration governs autonomous Workshop review and learning; this file is not an enable switch. Workshop may revise reusable methods and archive skills unused for 30 days while retaining version history and undo support. Explicit `/learn` remains available; inspect related skills first and keep repository-authored skills in their source workflow. Native configuration controls dreaming and pre-compaction memory flush. Explicit requested memories use supported native workflows with scope and provenance; a learned skill never grants authority.
