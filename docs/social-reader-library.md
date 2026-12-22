# Social Reader book library API

The endpoints below are relative to `/social/api/reader` and use the existing
authenticated, same-origin Reader session and CSRF policy.

Book progress and annotation mutations accept an optional
`X-Reader-Operation` UUID. The server stores the successful response in the
same transaction as the mutation, scoped to the authenticated account.
Retrying the same method, URL, and JSON payload with that UUID returns the
original status and response; reusing it for a different request returns 409.
Failed operations do not create receipts. Callers without the header retain
the normal revision-guarded behavior.

## Library and import

- `GET /books` accepts `search` (up to 200 characters), `status` (`unread`,
  `in_progress`, or `completed`), `sort` (`updated`, `created`, `title`,
  `progress`, or `author`),   `collection_id`, `limit` (1-200, default 100), and
  `offset` (0–100000, default 0). It returns lightweight book metadata, cover
  URLs, current-chapter progress, derived whole-book progress, status, and
  `next_offset` when another page is available. It never includes asset bytes
  or the potentially large TOC.
- `POST /books` accepts the existing `{ "epub": "<base64>" }` shape. The
  archive remains limited to 3 MiB; the application-wide Express JSON parser
  is limited to 5 MiB. Oversized JSON is rejected by that parser with HTTP 413;
  no route-specific parser or larger upload limit is installed.
- Optional `books.catalog_url` and `books.dictionary_url` Reader preferences
  default to empty strings. `POST /books/provider/catalog` opens the configured
  OPDS catalog, or a same-origin page supplied as `{ "url": "..." }`.
  `POST /books/provider/catalog/import` accepts that page URL and an
  `acquisition_url`; it refetches the page and imports only an advertised
  open-access EPUB through the same parser and transaction as direct uploads.
  `POST /books/provider/dictionary` accepts `{ "word": "..." }` for a single
  English word. Its configured URL template contains `{word}` and the provider
  must return Free Dictionary API-compatible English definitions. Provider URLs
  cannot embed credentials. Public-network, redirect, response-size and timeout
  controls apply; paid, authenticated and encrypted books are unsupported.
- Import stores parser metadata and TOC in `reader_books.metadata`, chapters in
  `reader_books.chapters`, and validated raster assets in account/book-scoped
  PostgreSQL rows. The metadata JSON does not contain base64 asset data.
- `GET /books/:id` returns metadata, top-level `toc`, safe chapter records,
  position state, annotations, collection memberships, and asset descriptors.
  Every returned asset URL is a root-relative `/social/api/reader/books/...`
  path that can be used directly, without prefixing the Reader API base again.
  Rich chapter HTML is inert: it contains no `src` or `href`. Resolve an image
  by matching `data-epub-asset` to an entry in `assets` and using that entry's
  same-origin `url`. Internal links use `data-epub-chapter` and optional
  `data-epub-fragment`; external links remain inert in `data-epub-external`.
  The client must not fetch publisher resources or turn untrusted content into
  arbitrary HTML resource URLs.
- `GET /books/:id/assets/:asset_id` serves only a validated PNG, JPEG, GIF, or
  WebP belonging to that owned book. The asset hash is an identifier, not an
  authorization token; authorization always includes the owning book and
  account. Responses are private, content-addressed, byte-bounded, and set
  `X-Content-Type-Options: nosniff`.

## Content positions and progress

`chapters[].reading_content` is the canonical anchor adapter for both GET and
progress writes:

```json
{
  "revision": "sha256...",
  "paragraphs": [
    { "id": "epub:5", "text": "DOM textContent" }
  ]
}
```

For rich EPUB chapters, `paragraph_id: "epub:<n>"` maps exactly to the chapter
HTML element's `data-epub-paragraph="<n>"`. The adapter retains nested records,
including the whole-chapter record `epub:0`; their text intentionally overlaps
because each value is the corresponding element's DOM `textContent`. Offsets
are JavaScript UTF-16 code-unit offsets and may not split a surrogate pair.
The SHA-256 revision fingerprints the sanitized rich HTML and ordered paragraph
IDs/text, so changed markup, paragraph identity, or text invalidates old
positions. Image-only chapters remain present and have empty-text anchors.

Legacy plain chapters keep the existing `p0`, `p1`, ... IDs and
`readingContent(chapter.text)` revision. `POST /books/:id/progress` keeps
`progress` as a fraction within the current chapter; `whole_progress` in book
responses is derived across chapters. A pristine initial `(chapter=0,
progress=0)` save without a position is a no-op. Completion is recorded once,
using the database timestamp, only when progress first reaches 99.5% or more in
the final chapter. Existing completed-looking rows do not receive invented
completion dates.

## Metadata, collections, search, and statistics

- `PATCH /books/:id` accepts `revision` plus any of `title`, `creators`,
  `authors`, and `series`. It is owner-scoped and optimistic; `authors` remain
  exactly what the parser or editor supplied and are never inferred from
  `creators`.
- `GET /books/:id/search?q=...&limit=...` returns bounded text matches with
  chapter index, the canonical paragraph ID, exact UTF-16 start/end offsets,
  content revision, and a text preview. Rich EPUB search scans the canonical
  whole-chapter `epub:0` text once, so loose and nested DOM text each retain
  their actual DOM textContent offsets; plain books retain their existing
  paragraph search IDs.
- `GET|POST /books/collections`, `GET|PATCH|DELETE
  /books/collections/:collectionId`, `POST
  /books/collections/:collectionId/books` (body: `book_id`), and `DELETE
  /books/collections/:collectionId/books/:bookId` manage owned collections and
  membership. Book listing can filter by `collection_id`. Collection
  rename/delete uses its `revision`; membership insertion is idempotent.
- `GET /books/stats?year=YYYY` returns totals, completion counts, annual
  completions, and `annual_goal`. The goal is read from the shared
  `reader_preferences.preferences.books.annual_goal` value (default 0,
  disabled); callers change it through the shared `/preferences` revision
  contract, not a second library preference store. Annual completion counts
  include only rows with a real `completed_at` timestamp.

## Annotations

`GET|POST /books/:id/notes`, `GET|PATCH|DELETE
/books/:id/notes/:noteId` provide bookmarks, highlights, and notes using the
existing `reader_book_notes` table. Creation accepts an optional stable UUID
`id` for idempotent retries, `kind`, `body`, `quote`, `chapter`, `progress`, and
an optional rich anchor:

```json
{
  "paragraph_id": "epub:5",
  "start": 6,
  "end": 8,
  "content_revision": "sha256..."
}
```

The range must match the canonical rich paragraph text; its quote is checked
against that text rather than the lossy legacy plain chapter extraction.
Anchor-free legacy annotations retain quote-membership validation against the
stored chapter text. An omitted `kind` infers a bookmark for an empty quote,
and a highlight when quote text or an anchor is supplied; explicit kinds remain
unchanged. Updates and deletes require the annotation's current
`revision` (the revision is in the JSON body for PATCH and DELETE); stale
content or edits return conflict responses. Reads expose
`anchor_stale` instead of silently relocating invalid anchors.
