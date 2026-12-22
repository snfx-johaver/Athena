# Social reader

The Reader view under Social currently supports adding public RSS, Atom and JSON
feed URLs, reading the text supplied by those feeds, manually refreshing them,
organizing feeds into folders, importing or exporting OPML, and removing a
subscription. Opening an entry marks it read; saved-for-later state and explicit
reading progress synchronize between devices. The Today view snapshots up to
80 entries per UTC day and stays stable until explicitly refreshed. Search
covers the latest 200 matching stories. Subscriptions, entries and reading state
belong to the signed-in user and are stored in the existing Social PostgreSQL database.

Reader follows Athena's light/dark palette and typography. Stories are arranged
in pages of up to three headlines (one on phones), with a large opening cover
and feed-provided artwork.
The labelled, segmented strip at the bottom shows the current page, story or
book chapter; select a segment or use its Previous/Next buttons to move.
Horizontal touch/pen swipes navigate those same positions, without taking over
vertical scrolling, text selection or playback/progress controls. Opening a
headline shows the story; **Back to headlines** returns to its page.
The position strip stays outside the scrolling reading area. On phones,
**Reader menu & feeds** opens the navigation and feed tools without crowding the
page; choosing a view closes it again.

Artwork is discovered from RSS/Atom media metadata or embedded feed images and
JSON Feed image/banner fields when a feed is added or refreshed. Existing
subscriptions acquire artwork on their next refresh. Images are delivered through
an authenticated, account-scoped Athena route with the same public-network/DNS
and redirect checks as feeds, a 2 MiB limit, a deadline and concurrency limits.
Only PNG, JPEG, WebP and GIF are accepted; SVG and mismatched image data are
rejected. Missing/broken pictures leave the headline readable. No separate image
service is installed, publisher HTML is not rendered, and image copies are not
stored for offline reading.

Reader ships inside the Athena app and uses Social's existing module lifecycle.
Its idempotent schema is applied during Social initialization as well as by the
normal application schema migration. No additional service or persistent volume
is provisioned; include the existing Social database in normal backups and
restores.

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
are bounded, checked against private-network destinations, and are not stored
for offline playback. Episode positions and queue entries are account-scoped.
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

Watch accepts YouTube channel IDs and reads the public channel feed. A video
player is loaded from YouTube only when explicitly selected; video downloads
are not supported. Save videos for watch later and filter the Watch view to see
them. The progress control is manual; playback does not update it or resume
automatically.

Books accepts unencrypted EPUB uploads up to 3 MiB. It extracts sanitized
chapter text rather than rendering active EPUB content; original styling,
embedded media and DRM are not supported. Reading progress uses a revision
check so an older device cannot silently overwrite a newer update; bookmarks
and selected-text highlights are stored per user.

The EPUB parser also produces an additive rich-import format for future
integration; the current API does not persist its book-level fields or render
the rich chapter fields. `parseEpub` still returns `title` and spine-ordered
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
empty legacy text; the current text-only reader cannot display their image.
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
accepted. This is signature checking, not a complete image decode. HTML images
carry `data-epub-asset`, never archive paths or `src`. A future integration must
persist assets per account and book, verify membership on every request, send
the validated type with `X-Content-Type-Options: nosniff`, and substitute only
an authenticated same-origin asset route derived from that ID. It must not
render EPUB URLs, scripts, styles or arbitrary HTML attributes. Cover, metadata,
TOC, assets and rich rendering need schema, API and UI work before they appear.
The existing 3 MiB archive, 2 MiB per extracted file, 12 MiB total extracted
and 1,000-entry limits remain and now apply to every ZIP file entry. The
200-chapter limit, 12,582,912 UTF-16-code-unit combined rich HTML limit,
10,000 TOC-entry limit and 64-level TOC depth limit also apply. Raising a parser
constant alone would not raise the route/body limits.

Read aloud sends story or chapter text to Athena's configured speech provider,
using the existing speech route and queue. Playback can be stopped; speech
requests are not automatically retried after a timeout.

Offline reading is opt-in in Reader. Enable it while connected, then save
individual stories or books and open `/reader-offline/index.html` once while
online. Copies and pending changes live in this browser profile, not an
encrypted vault: anyone using the profile can access them. Signing out or
switching accounts locks the offline view, but does not erase the stored data.
Remove individual copies or all copies in the offline reader when needed.
Story saved state and progress, book progress, and new bookmarks or highlights
can be changed offline. Reconnect and use **Sync offline changes** in Reader;
conflicting edits remain on the device rather than overwriting newer server
state. To discard a conflict, remove that offline copy and save the current
server copy again. Offline note deletion, feed updates, AI, Spotify and
YouTube playback are not supported.

This is the reader foundation, not full Lighthouse parity.
