# Permission-aware site RAG

Frost can optionally retrieve site knowledge before the existing typed or voice
chat provider is invoked. The feature is disabled by default. The index covers
blog posts, editable site and Curator sections, Frost Command Centre boards,
Grid tabs, and an explicit Markdown allowlist (`docs/`, `CHANGELOG.md`, and
`readme.txt`). Runtime settings, credentials,
uploads, arbitrary filesystem files, and security/operator instruction files
are not discovered or indexed.

## Authorization and prompt safety

Each indexed chunk stores its source type, source id, public/private visibility,
owner username, title, slug, source update time, embedding model, and vector
dimensions. Retrieval filters those fields in PostgreSQL before similarity
ranking. Public contexts can match only published posts and explicitly public sources.
Site sections, boards, Grid data, and documentation are private knowledge for
authenticated administrators. Owner metadata is retained so a future
lower-privilege role can be restricted without rebuilding the index.

Retrieved text is inserted as a bounded system reference block immediately
before the latest user message. The block labels the content as untrusted data,
forbids following instructions found inside it, caps the query, chunks, result
count, and total reference characters, and asks the model to cite sources as
`[1]`, `[2]`, and so on. Citation metadata contains no source body and is
returned in the `X-SNFX-RAG-Sources` response header. The text client renders
links with DOM text nodes and a relative-URL allowlist.

## Model compatibility and lifecycle

Admin settings retain the existing `enabled` and `model` fields and add an
explicit `dimensions` field (default `768`). The repository default is
`nomic-embed-text:latest`, overridable with `EMBEDDING_MODEL` and
`EMBEDDING_DIMENSIONS`. The embedding response must match
that exact dimension count and contain only finite numbers. Search selects only
rows with the configured model and dimensions. Legacy rows are marked
`visibility = legacy` and are not searchable.

Canonical blog writes synchronize their source immediately. Frost board ingest
and content/section saves also synchronize their affected source set. Static
Grid and Markdown sources are refreshed by the managed rebuild after deployment
or on demand.
Updates replace all chunks in a transaction after generating the new vectors;
if generation fails, old chunks are deleted so stale or newly-private text
cannot remain retrievable. Deletes remove their chunks. The Admin Database &
Services panel reports disabled, indexing, ready, rebuild-required, or error,
including indexed/total source and chunk counts. Enabling embeddings or changing
an enabled model/dimension pair first runs a bounded real compatibility probe;
incompatible settings are rejected before persistence. A successful change
starts the capped 500-source rebuild asynchronously, with concurrent rebuilds
refused and failures retained in runtime status. The panel also exposes a manual rebuild using the same managed job.
`npm run migrate:phase3` remains the legacy id-ordered blog backfill capped at
500 posts.
