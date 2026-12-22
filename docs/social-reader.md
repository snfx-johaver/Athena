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

## Additive media integration contract

The media slice adds `social/readerMedia.js`, whose
`createReaderMediaRouter({ getPool, getUser, resourceOpener, getTubeQrReadiness })`
factory is intended to mount at `/social/api/reader/media` inside Social's
existing authenticated router. Core registration supplies the existing
PostgreSQL pool, canonical social-user resolver and the same public-resource
opener used by Reader feeds and audio; it must also supply TubeQR readiness
from the module lifecycle. This module does not enable TubeQR or own global
listen/watch preferences.

When mounted, the router exposes per-show rule reads and partial updates at
`/shows/:id/settings`, episode metadata availability at
`/episodes/:id/metadata`, checked chapter and transcript reads at
`/episodes/:id/chapters` and `/episodes/:id/transcript`, and an explicit
TubeQR video-download availability check at `/watch/download-readiness`.
Chapter and transcript resources are fetched through the public-resource
opener with redirect/DNS checks and strict byte limits; private, oversized or
unreadable responses remain errors rather than empty metadata. When TubeQR is
enabled, its existing YouTube info response exposes the description and
validated chapters yt-dlp actually returned. The existing oEmbed fallback
reports description and chapters unavailable rather than inferring them.
Show rules use the feed-keyed `reader_show_media_settings` table, not a second
account-wide preferences store. Shared defaults belong to the revision-checked
`GET/PATCH /social/api/reader/preferences`; its validated listen/watch
namespaces are still a core integration dependency.

The additive browser API is `window.SNFXReaderMedia`. It detects Wi-Fi only
when the browser positively reports it, applies the fourteen-day New window,
streams podcast downloads through the existing account-scoped audio route,
and saves Reader artwork only through its account-scoped image route. Both
return actual IndexedDB byte receipts. Automatic downloads require
the caller's explicit opt-in, an unmetered known Wi-Fi connection and a
remaining slot; unavailable connection information disables automation.
`SNFXReaderOffline` adds account-scoped media Blob storage, quota/usage
receipts, removal and offline Blob URLs. Its default media quota is 512 MiB
per account scope, adjustable from 0 to 2 GiB; exceeding it preserves existing
copies. Data remains in the browser profile and is not encrypted. The helper
does not replace the shared music player, download Spotify/YouTube DRM media,
or claim Watch metadata that the configured tools do not return.

The browser helper is additive, not self-loading: the UI integrator must load
`/reader-offline/storage.js` before `/js/reader-media.js` and update their
versioned asset references. Core still owns mounting the API router and adding
the listen/watch preference namespaces; visible controls remain a UI
integration task.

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
