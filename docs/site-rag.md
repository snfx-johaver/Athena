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

Retrieval requires a site-knowledge request (for example, the site's blog,
Daily Brief, Frost boards or Grid tabs). A question mark, "latest", "status",
or a generic summary request alone no longer triggers private retrieval.
Exact-output turns and transformations of explicitly supplied text skip it.
Source badges are shown only for numbered references present in the final
answer, excluding code and Markdown link labels; original source numbers are
preserved. These markers indicate attribution, not verified semantic support.

All chat provider paths and durable OpenClaw tasks receive the shared response
policy in `lib/aiResponsePolicy.js`: minimize private data, honor literal drafts
and output limits, cite only used evidence, and do not equate search snippets
or plausible domains with official publisher ownership. Primary
publisher-controlled evidence and canonical links must be independently
inspected before making an authority claim; unavailable evidence must be
identified as such. The policy does not itself establish publisher ownership.
The Anthropic path includes all system context, not just its first block.

Durable tasks explicitly requiring official/canonical/authoritative sources
check cited URL origins against independently vetted server-owned publisher
metadata. Configure `SNFX_PUBLISHER_REGISTRY` as a JSON array of
`{"publisher":"Publisher name","origin":"https://publisher.example.org","subjects":["Subject name"]}`.
Operators must independently establish publisher identity and canonical origin
before enrolling an entry; search snippets and the model are not enrolment
authority. Subjects match the user's request, not model-supplied publisher
fields. Matching metadata reaches the task prompt and all returned source URLs
must match a vetted origin for that subject and an independently observed
source URL returned by a successful `web_fetch` or `web_search` tool result.
Search snippets do not establish ownership; registry evidence does.
Model arguments and citations alone are not observation evidence. The runtime
passes bounded `observedToolSources` from trusted run-correlated tool results;
absent observations fail unverified. Domain resemblance, suffix spoofing,
mixed unverified sources and model-supplied "verified" fields cannot pass.
Optional `verificationUrls` enroll exact independently vetted metadata URLs,
such as a publisher's repository API URL, without trusting an entire shared
hosting origin. They can accompany a primary source only when also observed.

Missing or mismatched metadata fails visibly with
`publisher_authority_unverified`, retaining found public URLs (without query
parameters) as authority-unverified sources, not a fulfilled official-source
answer. The registry defaults to empty; it does not disable search. Malformed
operator configuration fails explicitly. This proves origin identity only,
not semantic support or freshness of the page claim. Ordinary public-source
citations remain available without a registry entry.

For Compose deployments, place the vetted JSON in `SNFX_PUBLISHER_REGISTRY`
in the application checkout's `.env` (already consumed by `env_file`) and
recreate the `snfx-online` application service. The adapter loads this registry
at process startup; changing only an OpenClaw environment does not enroll it.
Read back the running application's `loadPublisherRegistry()` result to verify
the deployed value, then test both an observed canonical source and a lookalike
or missing-observation negative control. A successful configuration readback
proves enrollment only, not ownership vetting or a working live tool result.

Durable task output is checked before publishing unambiguous literal-output
and English sentence-count requests. Sentence counts use `Intl.Segmenter`;
this is a mechanical boundary, not proof of semantic completeness.
Uncontracted aggregate-only tasks require a closed JSON `counts` object with
nonnegative safe integers and a fixed metric vocabulary (`total`, `completed`,
`pending`, `overdue`, `active`, `blocked`, `failed`, `unknown`). Unsupported
shapes fail visibly rather than being silently rewritten or defaulted to zero.
Validated count objects are serialized from the closed projection, not echoed
from raw JSON bytes, so duplicate-key input cannot retain a discarded private
record. This is a structured data projection, not a rewrite of generated prose.
Contracted channel-readiness and memory-hygiene tasks retain their existing
closed projections. Other contracted aggregate requests fail explicitly when
a safe projection is unavailable rather than retaining private receipt fields.
Both visible text and the persisted receipt summary must satisfy recognized
literal-output and sentence-count boundaries. Count accuracy still depends on
source evidence.

Streaming chat cannot retract already-emitted text, and publisher identity,
arbitrary natural-language privacy exclusions and semantic citation support
remain model-adherence limitations. This change does not claim those are
deterministically enforced or that live model behavior has been verified.

## Model compatibility and lifecycle

Athena Keeper and site RAG can select a dedicated OpenAI-compatible embedding
server with `ATHENA_DEDICATED_EMBEDDING_ENABLED=true` and
`ATHENA_DEDICATED_EMBEDDING_URL` in the private application runtime environment.
The flag defaults off; the new URL is ignored while off. When enabled, the URL
is required and must differ from the configured chat URL. Local-inference
network admission still applies and chat credentials are never forwarded.
This only selects a provider: the existing embedding enablement and model
settings remain separate. It does not configure OpenClaw-managed memory.

For compatibility, the existing explicit `llamaEmbeddingUrl` setting or
`LLAMA_EMBEDDING_BASE_URL` environment variable continues to select its
legacy route even when the new flag is off; absent either, the prior chat
endpoint fallback remains. The flag therefore does not disable a grandfathered
route. The new flag and URL take precedence when enabled. Site RAG's social
admin path historically reads the legacy environment URL, not the stored
`llamaEmbeddingUrl`; the new environment-based opt-in applies to both paths.

### Migration and reindex plan

Changing the endpoint does not itself migrate data or prove vector compatibility.
Before any authorized cutover, inventory both stores and preserve a restorable
backup. In an isolated environment, verify the served model, dimensions and
representative old/new vector parity, and verify owner and visibility filtering.
If parity is established to the operator's acceptance criteria, retain existing
vectors; otherwise do not mix vectors under the same model/dimension identity.
Keeper's revision embeddings are immutable for that identity and reindexing
uses `ON CONFLICT DO NOTHING`. Site RAG's existing rebuild replaces source
chunks and may delete them on provider failure; it is not a parallel index.
For non-parity, design a versioned model/index identity and isolated staging
projection for each store, populate and validate it, and obtain approval for a
separate cutover and rollback plan. The current contracts do not provide a
non-destructive parallel site index or an independent Keeper index-version key,
so this change neither implements nor runs that migration or a production reindex.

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
