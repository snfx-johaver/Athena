# Social reader

The Reader view under Social currently supports adding public RSS, Atom and JSON
feed URLs, reading the text supplied by those feeds, manually refreshing them,
organizing feeds into folders, importing or exporting OPML, and removing a
subscription. Opening an entry marks it read; saved-for-later state and explicit
reading progress synchronize between devices. Today binds up to 60 eligible,
unread article stories per issue, with a stable server-owned order, sections,
cover and seed. Search covers the full stored corpus, with bounded pages.
Subscriptions, entries and reading state
belong to the signed-in user and are stored in the existing Social PostgreSQL database.

Feed-provided story attribution is available as `author_name`, `author_url` and
`discussion_url` on entry and edition responses. Missing or invalid values are
empty strings. URLs are HTTP(S) metadata, not proof that a discussion exists;
Reader does not contact them. Attribution remains live rather than changing a
frozen edition card.

Reader follows Athena's palette by default. Today has a separate cover, section
pages and end page; its section map is weighted by the number of pages in each
section. The layout measures available width, height and headline fit, and preserves
its first story or section opener when resized. On older servers without edition metadata,
consecutive stories from the same feed folder form a section in snapshot order.
The date and bind time appear only when supplied by the server.

Opening a story marks it read; turning edition pages does not. **Back to
headlines** returns to the edition page. When the server supplies edition and
revision-safe batch-read support, the end page can mark remaining stories read
and undo that operation; conflicting changes are reported. The phone map is
noninteractive: use the modal section picker above it or the five view tabs below it.
On phones, search is available in Feeds and Read later rather than occupying
the Today reading stage.
Horizontal touch/pen gestures and trackpad input turn edition pages without
taking over vertical scrolling or text selection. Keyboard shortcuts work while
the Reader content has focus, rather than while a control is being edited.

The Today edition menu offers the previous 14 issues, a return to the current
issue, explicit arrival additions, reading-week and completion details, and
held stories. It also provides lead, hold and reversible feed-weight actions.
Evening and weekend editions and feed or folder exclusions use the shared
revision-checked Reader preferences. Edition page places are saved per device
and account. A newly bound issue is offered without replacing the open one;
manual binding is unavailable offline or while reading an earlier issue.

Stories and book chapters use a shared, measured column flow with page
controls, a scroll mode and reading settings. Story time estimates use available
text, which may be only a feed excerpt; book time estimates appear only after
enough reading activity to estimate a session pace. Preferences and
content-revision-checked paragraph positions are account-scoped. A new reading
position is not saved until a page is turned. Imported EPUB semantic formatting
and owned images use Reader typography, not arbitrary publisher styles.
Safe article formatting is displayed.

Artwork is discovered from RSS/Atom media metadata or embedded feed images and
JSON Feed image/banner fields when a feed is added or refreshed. Existing
subscriptions acquire artwork on their next refresh. Images are delivered through
an authenticated, account-scoped Athena route with the same public-network/DNS
and redirect checks as feeds, a 2 MiB limit, a deadline and concurrency limits.
Only PNG, JPEG, WebP and GIF are accepted; SVG and mismatched image data are
rejected. Missing/broken pictures leave the headline readable. No separate image
service is installed, and explicitly saved stories can retain their
account-owned image copies offline.

Stories expose selection-based highlights and notes, bookmarks, editing and
exact-position navigation. Commonplace filters and exports story annotations
and book notes; stale anchors are identified rather than relocated. A further
saved position from another session is offered, not applied automatically.
Save a story URL fetches the publisher text or reports extraction failure.

## Article API and renderer contract

`GET /social/api/reader/entries/:id`, `/entries`, and edition responses provide
`reading_content` and retain plain `content` and `full_content` for existing
search and AI. Rich feed content and fetched article bodies are separately
stored as sanitized markup. `reading_content.html`, when present, has only
allowlisted formatting. Its links have inert `data-reader-href` HTTP(S) metadata
rather than an `href`; the Reader validates and enables them as ordinary
new-tab links after rendering. Images have same-origin owner-checked `src` paths.
Do not expose the database's `content_rich` or `full_content_rich` values:
they include private publisher image-source mappings. Image fetches use the
existing public-resource checks and limits, and check ownership before contact.

For rich content, `reading_content.paragraphs` contains the single `rich:0`
root and its exact DOM `textContent`; `revision` fingerprints that markup and
text. Offsets are UTF-16 code units within that root. In particular, `<br>`
does not add a text character and HTML parsing handles initial `<pre>` newlines.
The renderer must insert the supplied markup unchanged and compute selections
against that root's actual `textContent`; it must not normalize whitespace or
insert text into it. Plain legacy rows retain their existing `p0`, `p1`, ...
paragraphs and revision algorithm. Changed content or a changed source policy
can make a stored position or annotation stale; it is never relocated.

Feed create and `PATCH /feeds/:id` accept `fulltextPolicy`: `rss_only`,
`on_demand` (default), or `always`. `rss_only` projects feed content and rejects
publisher extraction without deleting previously fetched content. `on_demand`
allows `POST /entries/:id/full-text`. `always` also uses that same guarded
extractor during explicit feed refresh and the existing refresh worker;
per-entry `fulltext_error` and `fulltext_attempt_at` report failures. Existing
feed `autoRefresh` still determines whether the worker refreshes it. A refresh
attempts at most four pending articles within a 20-second budget, with a
six-second per-article deadline and at most two publisher extractions running
per process. Completed unchanged articles are reused. Failed extractions are
eligible for retry after one hour; unattempted entries remain pending for a
later refresh. Changing a publisher URL makes its article eligible again.

`POST /entries/save-url` accepts `{ "url": "https://..." }`. It deduplicates
per account and returns `{ state: "extracted" | "failed", entry }`; failure
retains an explicit error and does not invent an article. The account's
synthetic source uses the reserved `urn:athena:reader:saved` identifier and
`source_type = 'saved'`; it is not refreshed as a feed or included in Today.
Publisher-provided author and discussion metadata are stored only when present;
no discussion is inferred.

`POST /entries/:id/annotations` accepts a client UUID `id`, `kind`
(`bookmark`, `highlight`, or `note`), `body` (up to 5000 UTF-16 units),
`quote` (up to 10000), `color` (`yellow`, `green`, `blue`, `pink`, `purple`,
or `orange`), and `anchor` with `paragraph_id`, `start`, `end`, and
`content_revision`. Highlight and note quotes must exactly match a nonempty
anchored passage; a bookmark is a zero-length anchor with an empty quote.
Surrogate pairs cannot be split. A retry of the same create UUID and payload
returns the existing annotation, even after editing or content changes; a
different payload or a replay after deletion returns 409. GET on that path
lists up to 200 with `next_offset`; GET with `/:annotationId` reads one.
PATCH accepts a required `revision` and changed `body` and/or `color`; DELETE
requires `revision`. Both enforce ownership and reject revision conflicts.
`anchor_stale` reports mismatches while retaining the original anchor.

For offline retries, `POST /entries/:id/read`, `POST /entries/:id/state` and
annotation PATCH/DELETE accept an optional `X-Reader-Operation` UUID header.
The same account, operation ID, method, route and JSON payload return the
original committed status and body, including after a later deletion; reuse
for a different request returns 409. Failed mutations do not leave receipts.
Without the header, existing revision-guarded behavior is unchanged.

`GET /commonplace` searches story annotations and existing book notes with
`search`, `source` (`story` or `book`), `kind` (`bookmark`, `highlight`, or
`note`), `source_id` (owned story or book UUID), `limit` (1-100), and `offset`;
`next_offset` enables pagination. Export accepts the same filters.
Rows include source, title, source ID, chapter/title when applicable, anchor,
kind, body, quote, revision and stale state. It reads only each referenced book
chapter, not complete libraries. `GET /commonplace/export?format=json` or
`format=markdown` exports all matching rows rather than just one page; exports
over 2000 rows or 8 MiB fail explicitly with 413 and can be narrowed by search.

The first Today request binds an issue, including an empty one when there are no
eligible stories. The existing Reader worker checks every five minutes and
binds a morning issue at or after 06:00 in the Admin site timezone. Evening at
17:00 is optional and requires that day's morning issue and at least three new
eligible stories stored since that bind; the optional Saturday morning issue
is a weekend issue. An unset site timezone uses the existing UTC default;
invalid timezone settings are reported rather than silently replaced. Manual
refresh binds a new issue, while adding arrivals changes only the explicitly
identified issue. The current issue and 14 earlier issues are retained.
Historical issue requests do not silently switch to a newer issue. Old UTC
snapshots retain their stored ordering but have `bound_at: null`: their original
bind time and arrival count are unknown. New issues retain visual card metadata
as well as story IDs and ordering, while story bodies and reading state remain
live. Legacy snapshots cannot reconstruct their original cards. A card's image
source is fixed at bind time, although the publisher can change the bytes at
that URL. Removing a feed also removes its stories from retained issues.
New arrivals use a stored-entry sequence watermark, not publication time.
Feed ingestion and edition binding serialize on the account's Social user row;
any new entry-ingest path must use that same lock before inserting entries.

### Optional AI

Reader uses the existing writing and Social embedding services. The Reader
worker attempts one background AI item per tick: an editor's note for a
bound current issue, then story grouping. A note uses at most 16 stories,
with one representative per stored group;
each generated line must cite valid story IDs or the result is rejected.
Notes are stored with their issue, omitted when `preferences.ai.hidden`
contains `today`, and invalidated by issue curation. Existing stored notes
remain readable when the writing service is unavailable. The UI labels them
as AI-generated and links citations to the original stories. Manual generation
is also available through `POST /ai/edition-note` with `{issue_id}`.

`POST /ai/visit` records an account-scoped Reader visit and offers an away
window after at least three days. The offer persists until
`POST /ai/visit/dismiss`. `POST /ai/away-digest` accepts `{since}` as epoch
milliseconds, caps the interval at 14 days, and returns at most five cited
lines; fewer than three distinct stories yield no lines. It considers at most
60 recent arrivals and 16 distinct stories, selecting one report per stored
group and prioritizing multi-feed groups. Digests are cached per account and
window, but invalidated if their source stories change or disappear. This is
separate from the existing current-edition `/edition/digest`.

`POST /ai/clusters` refreshes persistent groups from at most 40 recent
stories with a 60-second deadline. Grouping requires different feeds, publication times within 48 hours,
and embedding similarity above each report's nearby baseline. It does not
replace existing groups if embeddings fail. `GET /entries/:id` exposes other
current group members in `also`; changed source text invalidates old membership.
The existing on-demand `/entries/:id/related` returns suggestions, not groups.
User preferences accept `ai: {hidden: [...]}`, with the kinds `summary`,
`today`, and `digest`, under the existing revision guard. Hiding Today prevents
background note generation; hiding digest prevents digest requests and display.

Feed `kind` is `article`, `podcast` or `youtube`, with `kind_source` of `auto`,
`manual` or `legacy`. Feed create/update accepts an explicit manual kind that
refresh does not overwrite. Detection uses YouTube provider URLs, structured
podcast metadata and audio enclosures. Existing subscriptions are backfilled
from stored YouTube and substantial audio evidence; other legacy subscriptions
default to `article` without asserting verified provider metadata. Individual
audio and video enclosures and YouTube entries are excluded from article issues
even in a mixed or manually mislabeled feed. Arbitrary malformed feeds cannot
always be classified automatically.

Reader ships inside the Athena app and uses Social's existing module lifecycle.
Its idempotent schema is applied during Social initialization as well as by the
normal application schema migration. No additional service or persistent volume
is provisioned; include the existing Social database in normal backups and
restores.

`POST /social/api/reader/discover` accepts `{url}` and previews accessible RSS,
Atom or JSON feeds as `{feeds: [{url, title, kind}]}`. Website alternate links
are resolved relative to the final page URL and verified as feeds. Discovery
also recognizes subreddit and YouTube channel URLs; handles depend on
publisher-advertised metadata, and playlists without an advertised feed are
unsupported. Preview never subscribes: submit a chosen URL to `POST /feeds`
to follow it. Discovery checks public addresses and redirects, reads at most
2 MiB per response, checks at most five alternate candidates, and has a
15-second overall deadline. An inaccessible or unsupported source returns an
error rather than an empty success.

Source settings use an optional display-name override and color; clearing the
name restores the latest publisher title. Up to 50 literal, case-insensitive
rules of at most 100 characters match the first 20,000 characters of story title
and content. Matching `keep` takes precedence over `block`, then `mute`.
Rules are applied on refresh: blocked stories are hidden from ordinary lists,
and blocked and muted stories are excluded from future editions; neither is
deleted. Blocked or muted podcast arrivals are excluded from New, automatic
queue additions, and latest-episode automatic downloads. Existing queue entries
are preserved, including for queue-based downloads.
Saved stories and explicitly requested entry IDs remain accessible; frozen
editions are unchanged. The source details display counts from the last
refresh, not a live count of all matching stories.

In Reader, discovery previews candidates before a separate subscription action;
already subscribed candidate URLs are labelled. The source rail can scope the
story list to a source or folder, and rename or ungroup folders without removing
their stories. Search runs against the indexed entries API rather than the
frozen Today issue. Its filters, total and next/previous result windows apply
to the server query; results can move between windows when stories change.
Saved searches retain the query text and applied filter controls. Selected stories can be marked read or unread together
and undone using the server receipt; these bulk actions require a connection.
For unquoted searches without filter tokens, Reader also previews up to five
matching source titles and book metadata matches. These use text matching, not
the story index; the Books library provides its own search and pagination.
Save-for-later and podcast-queue bulk operations also use revision-checked,
ten-minute undo receipts. Queue operations accept audio entries only and fail
atomically if the queue or story state changed; the Reader queue is separate
from Spotify. Undo refuses to overwrite subsequent changes.
List/card and beside/paged/full-reader choices are stored per built-in or saved
view in the account's existing revisioned Reader preferences. On mobile,
swiping a story right marks it read, swiping left saves it, and pulling down
from the top of a list refreshes sources. These actions require a connection.
In story lists, `/` focuses search, `j`/`k` open the next/previous story, and
`r`/`s` toggle read/saved state.

### Search and sources API

`GET /social/api/reader/entries` returns `{entries, total, limit, offset}`;
the existing entry, media-proxy and reading-position fields are unchanged.
`limit` defaults to 200 and is 1–200; `offset` defaults to 0 and is at most
1,000,000. Without search, results are ordered by publication date descending,
then creation date and ID descending, with missing publication dates last.
With lexical terms, PostgreSQL ranks matches first, then uses that same
deterministic order. Pagination is offset-based, so newly arriving or edited
stories can move results between requests.

`search` is at most 200 characters and supports plain terms and
`feed:`, `folder:`, `kind:`, `is:`, `after:` and `before:` filters, for example
`rust feed:verge is:unread after:7d`. Quote values containing spaces:
`folder:"World News"`. Terms are ANDed across source title and stored entry
title, feed text and extracted plain text, using PostgreSQL's `simple`
tokenizer; quotes group a filter value but do not provide phrase search. No
stemming, prefix search, boolean/FTS syntax, or model is used. At most 20
terms are accepted. `feed:` is a feed ID or a case-insensitive title substring;
ambiguous titles return 400, so use `feed_id` for exact identity. `kind:` is
`article`, `podcast` or `youtube`; `is:` is `read`, `unread`, `saved` or
`unsaved`. Dates are `YYYY-MM-DD` in UTC or `Nd` relative to the request time;
`after` is inclusive and `before` exclusive. Dates filter publication time;
undated entries do not match a date filter. Unknown tokens, malformed values
and conflicting filters return 400.

Equivalent structured parameters are `feed_id` (UUID), `entry_ids` (a
comma-separated list of up to 500 UUIDs), `folder` (exact
name, including empty for ungrouped), `kind`, `read` and `saved` (`true` or
`false`), `after` and `before`. They can be combined with search tokens;
conflicting filters are rejected. A foreign feed ID matches no entries.
The entry and source-title search indexes are maintained automatically when
feed refresh, source renaming or publisher-text extraction changes stored data.
The reserved `source_type='saved'` is distinct from feed kind and is not
settable through subscription APIs. Saved-source entries are excluded from
normal lists but included when a request explicitly supplies `saved=true`,
`feed_id`, `entry_ids`, or a nonempty `search`. Results remain owner-scoped.
This does not change saved flags on ordinary feeds. Saved sources are also
excluded from feed, folder and OPML lists.

`GET /feeds` also accepts `folder` and `kind`. Its `last_attempt_at` and
`last_error` are the stored refresh evidence, not a live connectivity probe;
an empty error is not proof of a recent successful attempt. `GET /folders`
returns `{folders:[{folder, feeds, failing}]}` from the existing feed records.
`PATCH /folders` accepts `{from,to}`; a blank `to` ungroups. A nonempty
destination that already has feeds returns 409. This changes neither
subscriptions nor stories. It updates Today exclusions under the same account
lock as ingestion and preference updates, without changing frozen issue cards.
Renaming a folder moves its layout and saved-view folder selectors. Ungrouping
retains an existing ungrouped layout if present; saved selectors for the old
folder remain unavailable rather than silently widening to all ungrouped feeds.
Ungrouping an excluded folder retains the exclusions by feed ID; the request
returns 409 if that would exceed the 500-ID limit or if the destination's
existing exclusion would unexpectedly exclude previously included feeds.

`GET /views` returns `{views:[{id,name,query,filters,revision,created_at,updated_at}]}`
in creation order. `POST /views` accepts `{name,query,filters?,id?}` and returns the
view with 201. Filters store the applied `feed_id`, `folder` (`u:` for ungrouped
or `g:` followed by a folder name), `kind`, `read`, and `saved` selectors.
Supplying the same client UUID, name, raw query and filters again returns
the existing view with 200; an ID collision returns 409. `PATCH /views/:id`
requires `{revision,name?,query?,filters?}`, increments the revision and returns the
view; `DELETE /views/:id` requires `{revision}` and returns `{id}`. Stale
revisions return 409 and foreign or missing views 404. Names are 1–100
characters after trimming; raw queries are at most 200 characters and are stored,
not executed or rewritten. A view needs a nonempty query or at least one filter.
Existing views without filters retain their original behavior. Each account can store at most 100 views. Replaying
a successful patch or delete is not idempotent and must be reconciled by
reading the current list.

The Reader API provides account-scoped reading preferences through
`GET /social/api/reader/preferences` and revision-checked partial updates to
`PATCH /social/api/reader/preferences`. The `reading` namespace contains reader
appearance options; `today` holds `evening`, `weekend`, `excluded_feed_ids`,
`excluded_folders` and `feed_weights` (0 to 3, lower selects fewer stories).
Both namespaces share one revision, and unknown settings are rejected. Story lists and book chapters
also expose paragraph text and a content fingerprint. Optional anchored
positions use paragraph IDs and UTF-16 offsets, reject offsets inside surrogate
pairs, and require the current content fingerprint and state revision. A
legacy progress-only update clears its older anchor. These are plain-text
anchors, not EPUB CFI or original EPUB styling.
Story lists, editions and book details return `position: null` and
`position_stale: true` when the stored anchor does not match the current
content or its offsets are invalid; an absent anchor returns `null` and
`false`. Publisher text extraction returns its new `reading_content` and the
same position status, device, timestamp and state revision alongside `content`.

`POST /social/api/reader/entries/read-batch` atomically updates up to 200
owned stories by ID and revision. It returns an owner-bound, ten-minute undo
token; `/entries/read-batch/undo` consumes that token only when all changed
stories still have the expected revisions. A conflicting batch or undo returns
409 without partial changes. An expired, consumed, or foreign token returns
404. An optional `edition_id` requires every selected story to belong to that
owned issue, checked atomically with the story revisions.

`GET /social/api/reader/edition` returns `{entries, edition, new_count,
new_edition, completion, reading_week, held_for_tomorrow}`; `?issue=<id>` reads
an owned earlier issue, and `/editions` lists the 14 earlier issues. Edition metadata includes
`id`, `date`, `bound_at`, `timezone`, `kind`, `seed`, `cover_entry_id`,
`sections` with ordered `entry_ids`, and `revision`. `/edition/refresh` binds a
new issue explicitly. Each entry's `card` provides the bound `title`,
`feed_id`, `feed_title`, `folder`, `feed_url`, `excerpt`, `image_url` (an account-scoped
proxy, or null), `minutes`, `published_at` and `url`. Use `card` for issue
layout; `content`, `full_content` and `reading_content` are live.
`/edition/add` takes `{edition_id, revision}`;
`/edition/lead`, `/edition/hold` and `/edition/unhold` additionally take
`entry_id`. These operations return the edition response and reject stale
revisions. Holding releases the story on the next local date. Reading-week
counts include currently read stories whose read timestamps are known; older
reads without timestamps are not invented.
`PUT /edition/weights` accepts `{feed_id, revision, bump: true}` to lower a
feed's weight, or `{feed_id, revision, weight}` to set or undo it; it returns
the previous weight and updated preferences. `DELETE /edition/weights` accepts
the preferences revision and resets all weights.

Feed fetches do not access private network destinations. Automatic refresh is
opt-in per feed and uses a bounded worker and queue on the existing Redis
service, separate from publishing. Refresh errors are shown beside the feed.
Some feeds contain only a short excerpt; the original article link opens the
publisher's page. **Fetch publisher text** can extract a public page's article
or main text on demand, subject to the same public-network checks and size
limit as feeds. Pages without readable article markup cannot be extracted;
login and paywall bypass are not supported.

On-demand summaries, translation and daily digests use the same local-only
writing service and exact model selection configured in Admin. Select the
intended 27B model there; the server verifies its exact served ID, but does not
infer parameter count from an alias. AI output is labelled and bounded inputs
are marked when shortened. These actions send the chosen feed text to that
configured service only when requested.

Related-story suggestions are generated on demand with Social's existing
embedding configuration. They rank up to ten recent stories from the same
account and may be unrelated; no new embedding service or index is provisioned.
If the configured embedding service cannot generate vectors, the action
reports an error instead of substituting another model.

Listen reuses the music widget's existing Spotify, Sonos LAN and configured Cast
device selection, now-playing display, transport, volume, mute and transfer controls.
It opens with episode search selected, while retaining podcast/music search and
the existing personal music library. **Refresh listening** reloads the Reader feed
queue, playback, devices and Spotify's account-wide **Up next** queue; music state
also refreshes while Listen is open. Spotify's queue is separate from the Reader
feed episode queue and from a Sonos speaker's own queue. Transferring the current
item to Sonos does not transfer Spotify's queue or playback position.
Queue failures are shown explicitly rather than displayed as an empty queue.
An absent/null Spotify queue is also unavailable, not proof that saved episodes
or another device's queue are empty.
When spogo returns a null queue, Listen checks Spotify playback read-only.
If Spotify reports no active playback session, Listen explains that the queue
is unavailable with an unknown count instead of showing an empty list or a
generic authorization error. Refresh after Spotify exposes an active session
on the device holding the queue; Athena never starts playback to obtain it.
An explicit queue array, including an empty one, remains a valid queue reading.
The installed `snfx-media` extension must include the `queue` operation and its
existing `spogo` must support `queue show`; no new credentials are required.
Playback changes still require explicit user controls. Spotify RSS
discovery and Spotify offline downloads are not available. RSS, Atom and JSON
feed audio enclosures can be queued and played through Athena; audio requests
are bounded and checked against private-network destinations. Explicitly downloaded
episodes can be played offline. Episode positions and queue entries are account-scoped.
Requests larger than 256 MiB are rejected.

**This device - Spotify browser player** plays through the current browser's
audio output in both Listen and the Spotify music widget. Choose **Connect
Spotify on this device** to authorize your own Spotify Premium account and
initialize the official Web Playback SDK. After returning from authorization,
press Connect again, then choose music or press Play; authorization alone never
starts playback. A user gesture, HTTPS and a browser with protected-audio support
are required. Use physical volume controls on iOS.

An administrator first configures the public Spotify application client ID in
**Integrations > Media** and registers the canonical site's exact
`/api/frost/media/spotify/browser/callback` HTTPS URL in that Spotify application's
redirect list. Enable the Web Playback SDK for the application; development-mode
applications must also allow the intended Spotify users. No client secret is
needed. Playback authorization uses PKCE, is tied to the signed-in Athena session
and is encrypted server-side; only its own short-lived SDK token reaches the
browser. Native Sonos/Cast/spogo authorization is never exported.

The widget and Reader share one browser player per page. When This device is
selected, playlists, saved albums, search and Up next all use that browser
authorization, not the native account. Sonos, Cast and remote Connect devices
retain their existing controls and native authorization. Cross-account/remote
queue transfer is not supported. Disconnect removes this session's browser
authorization; signing out clears the player and destroys the session.
Provider, Premium, autoplay and DRM failures remain visible. A playback request
is not displayed as Playing until the SDK reports playback. Spotify can reject
individual content or podcast playback; Athena does not substitute previews.

Source: https://developer.spotify.com/personal/documentation/web-playback-sdk/tutorials/getting-started

Watch follows public YouTube channel and supported playlist feeds. New, Watch
later and History use per-account state; playback position is revision-checked.
The embedded `youtube-nocookie.com` player is loaded only when selected.
Its cross-origin requests identify the Athena origin without sending the page
path; YouTube playback errors are shown in the player.
Watch checks YouTube's public video page and Shorts redirect before enabling
normal playback. Live and upcoming videos are held, Shorts are excluded unless
enabled for their channel, and unverified videos require explicit manual review.
YouTube can block or change this metadata, so classification may be unavailable.
Each library view is paged in batches of 20 and checks every displayed video.
Search uses the existing configured SearXNG service, returns at most five web
results and keeps only valid YouTube video links; it is unavailable when that
service is not configured. Opening or saving a search result stores an
account-owned Watch item, reusing an existing matching item when possible;
this does not subscribe to the video's channel.
SponsorBlock segment requests are optional and selected categories are sent to
that service. TinyTubeQR can fetch descriptions and chapters, and can dispatch
downloads when enabled and ready; a completed job is offered as a browser file,
not as an offline Reader download. The existing video provider exposes no
comments API; comments are unavailable in Reader.
The optional calm-title action uses Reader AI and labels generated text; it does
not replace the stored original.

Live TV is off by default. In Watch, an account can opt in with its own public
extended M3U lineup URL and, optionally, an uncompressed XMLTV guide URL.
Reader does not supply or verify a channel catalog. Guide entries are matched
using `tvg-id`; missing guide information is shown as unavailable. Only HLS
playlists supported by the browser and the existing HLS player can play. DRM,
low-latency HLS extensions and provider-required custom headers are unsupported;
provider, codec and network failures are displayed. Watch and TV are unavailable
in e-ink mode.

The authenticated TV proxy fetches the configured public resources with the
same DNS, private-address, redirect and deadline checks as feed fetching. It
rewrites supported nested HLS resources to account-bound, expiring same-origin
URLs; it does not accept a client-supplied proxy destination. Lineups, guides,
manifests, media resources, nesting, active requests and session counts are
bounded. Disabling TV or changing its lineup invalidates prior stream access.
Playback stops on leaving Watch, closing TV or signing out. Live TV is not
stored for offline playback.

Books accepts unencrypted EPUB uploads up to 3 MiB. The library offers search,
status and collection filters, sorting, metadata editing, collections, and an
annual goal. The reader provides contents, in-book search, bookmarks, notes,
highlights, chapter and book progress, lights-out, and page or scroll layouts.
Reading progress and edits use revision checks; stale positions are reported.
The offline reader is a separate saved copy and does not provide all online
editing features.

Optional OPDS catalogs and English dictionaries are disabled until configured
under **Optional book providers** in Books. Configure a public, credential-free
OPDS 1 Atom or OPDS 2 JSON catalog URL, and/or a public dictionary JSON URL
template containing exactly one `{word}`. The dictionary must return an array
with `meanings[].partOfSpeech` and `meanings[].definitions[].definition`
(optionally `example`). A lookup sends the selected or entered word to that
provider; opening a book does not. Catalog browsing contacts the catalog only
when requested. Catalog pages must remain on the configured origin; acquisitions
may use other public origins. Only explicitly open-access EPUB acquisitions are
offered, and the existing 3 MiB unencrypted EPUB parser validates each import.
Paid, DRM, authenticated, and non-EPUB acquisitions are unavailable. Network,
provider and parsing failures are reported rather than treated as empty results.
These operations require a connection; no provider data is saved for offline use.

The EPUB parser returns `title` and spine-ordered
`chapters` with `title` and legacy `text`. It additionally returns `creators`,
`authors` and `identifiers` arrays, nullable `language`, nullable `series` (`name` and
nullable `position`), nullable `cover` asset ID, `assets`, and `toc`. Missing
optional values are empty arrays or null, not inferred. `creators` contains
all named Dublin Core creators; `authors` includes only creators explicitly
marked with the `aut` or `author` role. Metadata and TOC labels
come from the EPUB; chapter titles retain the existing numbered fallback.

Each chapter has sanitized `html` and `paragraphs` (`id`, `text`). HTML contains
only passive structural and inline markup; scripts, styles, live image sources
and live links are removed. Image-only spine chapters remain in the output with
empty legacy text and render their owned images online.
A block's `data-epub-paragraph` matches its
paragraph ID; its text is that element's DOM `textContent`, with offsets in
UTF-16 code units. ID 0 is an encompassing chapter wrapper, so even text outside
ordinary paragraph elements has an anchor. Nested blocks may overlap. These are independent paragraph
anchors, not EPUB CFIs. Fragment targets are `data-epub-id` attributes; internal
links carry `data-epub-chapter` (zero-based spine index) and optionally
`data-epub-fragment`. External HTTP(S) links are inert `data-epub-external`
values and require a separate user action and URL policy before opening.
`toc` entries carry `label`, `chapter`, nullable `fragment`, and zero-based
`depth`; a non-link group label has a null chapter. Navigation to non-spine
documents is currently rejected rather than silently discarded.

Each asset has a content-derived opaque `id`, declared `type` and base64 `data`.
Only PNG, JPEG, GIF and WebP manifest images with matching file signatures are
accepted. This is signature checking, not a complete image decode. Stored HTML
images carry `data-epub-asset`, never archive paths or `src`. The reader uses
only the matching authenticated, book-owned asset route and validates DOM text
against canonical anchors before enabling reading. Publisher resources, scripts,
styles and arbitrary HTML attributes are not activated.
The existing 3 MiB archive, 2 MiB per extracted file, 12 MiB total extracted
and 1,000-entry limits remain and now apply to every ZIP file entry. The
200-chapter limit, 12,582,912 UTF-16-code-unit combined rich HTML limit,
10,000 TOC-entry limit and 64-level TOC depth limit also apply. Raising a parser
constant alone would not raise the route/body limits.

Read aloud sends story or chapter text to Athena's configured speech provider,
using the existing speech route and queue. Playback can be stopped; speech
requests are not automatically retried after a timeout.

Offline reading is opt-in in Reader. Enable it while connected to save the
current bound edition, then save individual stories or books as needed and open
`/reader-offline/index.html` once while online. An edition save that encounters
an error reports it without replacing the previous saved edition. Copies and
pending changes live in this browser profile, not an
encrypted vault: anyone using the profile can access them. Signing out or
switching accounts locks the offline view, but does not erase the stored data.
Remove individual copies or all copies in the offline reader when needed.
Story read state, saved state and progress, book progress, and story and book
annotations can be changed offline. Saved books, rich stories and the bound
edition include their account-owned raster assets; unavailable images are
identified in the offline reader. Edition changes, arrivals and history require
a connection.
Downloaded audio and available narration can be played from the offline page.
Podcast positions are saved locally and queued for replay; older downloads without
revision metadata must be downloaded again to sync. Narration position is not synced.
Reconnect and use **Sync offline changes** in Reader;
conflicting edits remain on the device rather than overwriting newer server
state. Dependent story, book, podcast and annotation changes stay queued if an earlier change
conflicts, and their sync errors remain visible after reload.
To discard a conflict, remove that offline copy or download and its unsynced changes,
then save the current server copy again. Offline feed updates, AI, Spotify and YouTube playback are not supported.

This is the reader foundation, not full Lighthouse parity.

## Additive media integration contract

The media slice adds `social/readerMedia.js`, whose
`createReaderMediaRouter({ getPool, getUser, resourceOpener, getTubeQrReadiness })`
factory is intended to mount at `/social/api/reader/media` inside Social's
existing authenticated router. Core registration supplies the existing
PostgreSQL pool, canonical social-user resolver and the same public-resource
opener used by Reader feeds and audio. TubeQR readiness is checked only after
the module lifecycle reports it enabled; Reader does not enable TubeQR.

Mounted under `/social/api/reader/media`, the router exposes per-show rule reads and partial updates at
`/shows/:id/settings`, episode metadata availability at
`/episodes/:id/metadata`, checked chapter and transcript reads at
`/episodes/:id/chapters` and `/episodes/:id/transcript`, and an explicit
TubeQR video-download availability check at `/watch/download-readiness`.
`GET /download-candidates` returns up to three owned audio episodes selected
from show download rules, using stable IDs and never publisher audio URLs.
Chapter and transcript resources are fetched through the public-resource
opener with redirect/DNS checks and strict byte limits; private, oversized or
unreadable responses remain errors rather than empty metadata. When TubeQR is
enabled, its existing YouTube info response exposes the description and
validated chapters yt-dlp actually returned. The existing oEmbed fallback
reports description and chapters unavailable rather than inferring them.
Show rules use the feed-keyed `reader_show_media_settings` table. Empty
`trim_silence` and `voice_boost` inherit the global listen preference; `on`
and `off` override it. The shared revision-checked `GET/PATCH
/social/api/reader/preferences` includes `listen` defaults `trim_silence:false`,
`voice_boost:false`, `auto_downloads_enabled:false`, `auto_download_limit:3`
(integer 1–3), and `continue_new:false`; `books.annual_goal` defaults to 0
(integer 0–10000); `books.catalog_url` and `books.dictionary_url` default to
empty strings. Partial updates preserve all other namespaces and use the
same revision as reading and Today settings. No watch preference is implied.
Watch uses each channel's existing `allow_shorts` setting rather than a second
preference. Its `/watch/videos` lists owned video entries, `/watch/videos/:id/state`
updates saved status and playback position with a revision, and the classification
and segments endpoints perform bounded public requests only for owned videos.

Podcast endpoints are relative to `/social/api/reader`:

- `GET /podcasts/queue` returns `{episodes, revision}` in Up next order.
  `POST /podcasts/queue` with `{id}` appends an owned episode and moves it
  out of New; `DELETE /podcasts/queue/:id` removes it to the library. `PUT /podcasts/queue` with `{revision, ids}`
  atomically replaces the complete order; stale revisions or an incomplete,
  foreign or duplicate order are rejected. The queue is capped at 100.
- `GET /podcasts/new` lists New episodes at most 14 days since ingestion.
  `PUT /podcasts/episodes/:id/state` with `{state:"library"}` dismisses one;
  `"played"`, `"skipped"` and `"new"` are also explicit transitions. Played
  marks the entry read, and every explicit state change removes it from Up next.
  The existing Reader worker sweeps older New entries to the library in batches
  of at most 200 per user and preserves the most recent owner-bound receipt.
  `POST /podcasts/new/sweep` runs the same sweep and returns `{swept, swept_at,
  undo:{token,expires_at}}` when it changes entries, or `{swept:0}` otherwise.
  `GET /podcasts/new/sweep` returns `{last_sweep}` with that summary and a
  nullable undo. `POST /podcasts/new/sweep/undo` with `{token}` restores the
  batch once, only while the seven-day receipt is unexpired and none of its
  episodes has changed or been queued. Restored episodes remain in New for 14
  more days without changing their ingestion dates; explicitly moving an episode
  to New also grants a fresh 14-day window. A later sweep replaces the
  previous receipt; no episode content is deleted.
- Queue and New entries carry `feed_id`, publication and ingestion dates,
  content, artwork availability and `audio_position`/`audio_revision`, without publisher
  audio or image URLs. `/entries` exposes the account-scoped audio proxy.
- `GET /entries/:id/audio-progress` returns owned episode title and position/revision
  for offline download. `POST` to the same route accepts `{position, revision}`;
  optional `X-Reader-Operation` UUID receipts allow safe retry of a committed request.

Only newly inserted audio episodes receive their show's arrival rule. On a
show's first nonempty fetch with the default New rule, only the newest audio
episode enters New; older backlog remains in the library. For
`up_next`, each newly ingested batch is appended in the show's newest/oldest
publication order (ingestion time when undated). A full queue rejects the
feed transaction rather than silently dropping arrivals. Refresh leaves
existing episode state, queue order and progress unchanged. Merely loading or
refreshing never starts playback.

The Listen view uses `window.SNFXReaderMedia` with its existing audio player.
Show settings are available from subscribed shows even with an empty queue.
Chapters, timed transcripts and timestamp links in notes require the mounted media
router and queue feed IDs. Global defaults require the listen preferences
namespace; older servers report these capabilities unavailable. Play and
downloads are explicit. Downloaded audio can be played from the queue while
Reader is open, including after its audio network route is unavailable.
Offline storage lists actual byte usage and allows individual media deletion.
Automatic downloads check show latest-two and queue rules on entering Listen,
refresh, preference changes and queue changes. All existing audio downloads count
toward the global limit, and are never deleted automatically. New episodes can be queued,
dismissed, marked played or skipped; queue ordering uses the server revision.
If enabled, continuing new episodes starts only after the current queue ends.

The browser helper detects Wi-Fi only
when the browser positively reports it, applies the fourteen-day New window,
streams podcast downloads through the existing account-scoped audio route,
and saves Reader artwork only through its account-scoped image route. Both
return actual IndexedDB byte receipts. Automatic downloads require
the caller's explicit opt-in, an unmetered known Wi-Fi connection and a
remaining slot; unavailable connection information disables automation.
Automatic and manual downloads are serialized across Reader tabs with browser
locks; automatic downloads are unavailable if those locks are unavailable.
`SNFXReaderOffline` adds account-scoped media Blob storage, quota/usage
receipts, removal and offline Blob URLs. Its default media quota is 512 MiB
per account scope, adjustable from 0 to 2 GiB; exceeding it preserves existing
copies. Data remains in the browser profile and is not encrypted. The helper
does not replace the shared music player, download Spotify/YouTube DRM media,
or claim Watch metadata that the configured tools do not return.

The browser helper is additive, not self-loading: the UI integrator must load
`/reader-offline/storage.js` before `/js/reader-media.js` and update their
versioned asset references. Core mounts the media router and owns the shared
listening preferences.

`configureAudio` reuses one Web Audio source per element. Reconfiguration
replaces its previous controls, and `destroy()` resets any gain boost while
retaining the connected graph for later reuse.

Keep the handle returned by `setMediaSession(...)` for each Reader player
claim. Call that handle's `clear()` on item replacement or teardown; it clears
metadata and action handlers only while that same claim and metadata remain
current. A new Reader claim explicitly clears omitted action slots. Media
Session does not expose handler ownership, so other players must replace
metadata when claiming the session for this check to distinguish them.

For an episode sleep timer, keep the cancellation function returned by
`createSleepTimer(player, 'episode')` and call its `consumeEpisodeEnd()`
synchronously inside the existing podcast `ended` handler, before any `await`.
Store the returned boolean for that finished episode. Still save its position
and remove it from the queue normally, but skip the final automatic
`playPodcast(episodes[0])` when the boolean is true. The hook consumes the
timer once; calling the cancellation function before the episode ends disarms
it. Pausing an ended element alone does not stop the queue's separate
auto-advance handler.
