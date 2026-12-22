# Social reader

The Reader view under Social currently supports adding public RSS, Atom and JSON
feed URLs, reading the text supplied by those feeds, manually refreshing them,
organizing feeds into folders, importing or exporting OPML, and removing a
subscription. Opening an entry marks it read; saved-for-later state and explicit
reading progress synchronize between devices. The Today view snapshots up to
80 entries per UTC day and stays stable until explicitly refreshed. Search
covers the latest 200 matching stories. Subscriptions, entries and reading state
belong to the signed-in user and are stored in the existing Social PostgreSQL database.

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
The installed `snfx-media` extension must include the `queue` operation and its
existing `spogo` must support `queue show`; no new credentials are required.
Playback changes still require explicit user controls. Spotify RSS
discovery and Spotify offline downloads are not available. RSS, Atom and JSON
feed audio enclosures can be queued and played through Athena; audio requests
are bounded, checked against private-network destinations, and are not stored
for offline playback. Episode positions and queue entries are account-scoped.
Requests larger than 256 MiB are rejected.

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
