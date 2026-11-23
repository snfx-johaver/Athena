# Optional private release publisher

This recovers the deployed bounded HTTPS feed into source. It serves only
`GET /stable.json`, caps the manifest at 64 KiB and reports missing/invalid
content as HTTP 503. Athena's existing signed-release verifier remains the
authority; this server neither signs nor deploys anything.

Build with `docker build -t <private-feed-image> apps/release-feed`.
Mount the publisher's manifest directory read-only at `/manifests` and its
private certificate directory read-only at `/tls`. The latter contains
`server.pem` and `server-private.pem`, readable by the image's `node` user.
Keep certificates, signing keys, manifests and registry storage out of source
and image contexts. Select host/network publication explicitly.

The separate registry is stock Docker Registry software, not another Athena
worker. Existing image sources and immutable recovery images must remain
available while installed releases refer to them. Neither publisher is part
of the default app installer or a product module.

The feed's independently recoverable release-source lifecycle justifies its
separation from the app/operator. The tiny HTTP wrapper retains the existing
fixed-path, bounded-manifest/TLS contract without introducing a general file
server or a new publishing framework. It can be replaced by a configured
stock server once that exact contract is qualified.
