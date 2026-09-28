# Permission-aware site RAG

Frost can optionally retrieve blog content before the existing typed or voice
chat provider is invoked. The feature is disabled by default. When disabled,
chat makes no embedding or retrieval request and post writes remove any stale
vectors instead of maintaining an index that cannot be used.

## Authorization and prompt safety

Each indexed chunk stores its source type, source id, public/private visibility,
owner username, title, slug, source update time, embedding model, and vector
dimensions. Retrieval filters those fields in PostgreSQL before similarity
ranking. Public contexts can match only published posts. The current
authenticated SNFX accounts all have the administrator surface, so authenticated
chat can also match drafts; owner metadata is retained so a future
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

Both canonical admin post writes and social blog writes synchronize the index.
Updates replace all chunks in a transaction after generating the new vectors;
if generation fails, old chunks are deleted so stale or newly-private text
cannot remain retrievable. Deletes remove their chunks. The Admin Database &
Services panel reports disabled, indexing, ready, rebuild-required, or error,
including indexed/total post and chunk counts. Enabling embeddings or changing
an enabled model/dimension pair first runs a bounded real compatibility probe;
incompatible settings are rejected before persistence. A successful change
starts the capped 100-post rebuild asynchronously, with concurrent rebuilds
refused and failures retained in runtime status. The panel also exposes a
manual rebuild using the same managed job.
`npm run migrate:phase3` provides an id-ordered rebuild capped at 500 posts.

Only `blog_posts` are supported. Social scheduler posts, site sections,
infrastructure links, uploads, and other private application data are not
indexed and must not be described as RAG sources.
