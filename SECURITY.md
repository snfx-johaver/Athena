# Security testing — snfx.nl

The security *contract* lives in `readme.txt` under **SECURITY MEASURES**. That
section is the list of promises this site makes. This file is how you check the
promises are still true.

A documented control that is not actually enforced is itself a defect. If a
check here fails, either fix the code or correct `readme.txt` — never leave the
two disagreeing.

---

## 1. Automated contract audit

`tests/security-check.js` asserts the `readme.txt` claims against a running
server. Each assertion names the contract line it defends, so a failure tells
you which promise broke.

### Against production (read-only, safe)

```powershell
$env:SNFX_BASE = "https://www.snfx.nl"
node tests/security-check.js
```

Anonymous checks only. Nothing is written. Safe to run any time.

### Full run (includes authenticated and ingest probes)

```powershell
$env:SNFX_BASE          = "https://www.snfx.nl"
$env:ADMIN_USER         = "<admin user>"
$env:ADMIN_PASS         = "<admin pass>"
$env:FROST_INGEST_TOKEN = "<ingest token>"
node tests/security-check.js
```

The full run creates two throwaway boards prefixed `sec-audit-` and deletes
them again. If the run is interrupted, remove any leftovers from the admin
panel — they are created `private`, so they are never publicly visible.

Exit code is `0` when every check passes, `1` otherwise, so it drops into CI
unchanged.

> **The rate-limit check is skipped against a remote host by default, and you
> should think before overriding that.** It burns the login limiter — 10
> attempts per 15 minutes. Because the proxy collapses every remote caller onto
> one address (§6), that bucket is *shared by the entire internet*, so running
> this check takes the login form down site-wide for the rest of the window.
> Not just for you. Set `AUDIT_RATE_LIMIT=1` to run it anyway; it is ordered
> last so everything else has already completed.
>
> Restarting the container clears the counters, since the limiter store is
> in-process.

### What it covers

| Area | Checks |
|---|---|
| Network & transport | `X-Powered-By` absent, CSP `frame-ancestors 'none'`, `default-src`/`script-src` whitelists, `X-Content-Type-Options` |
| Sessions | cookie named `__snfx_sid`, `HttpOnly`, `SameSite`, `Secure` over HTTPS, regeneration on login |
| Error hygiene | login failures leak no password, hash or stack trace |
| CSRF | missing token rejected, forged token rejected, non-JSON content-type rejected |
| Private data | `/api/content` strips `authOnly` sections anonymously and still serves them when logged in; `/sitemap.xml` omits them |
| Frost | read endpoint requires a session, ingest requires the bearer token, admin stats not anonymous |
| Ingest hardening | default-deny visibility, `<script>` stripped, `javascript:` URLs stripped, inline handlers stripped, legitimate images survive |
| Path traversal | encoded and unencoded escapes cannot reach `server.js` or `.env` |
| WebSocket | a forged cookie with no `Origin` cannot upgrade; a foreign `Origin` cannot upgrade (exact match — a domain that merely *starts with* an allowed origin is refused) |
| Uploads | SVG refused outright, HTML bytes under a `.png` name refused, undersized buffers refused |
| Body limits | a 6MB body is refused |
| Rate limiting | repeated failed logins reach `429` |

---

## 2. Offline unit suites

```powershell
node tests/frost-markdown-dos.js
node tests/trusted-ip.js
node tests/ws-origin.js
node tests/social-auth-boundary.js
```

These focused suites require no running server or database. `npm test` runs
the broader RAG and unit regression chains, not just these security checks.
PR and push CI builds the application image only. Unit and local-server security
integration suites are manually dispatched and do not gate releases; the
production dependency audit and offline secrets scan still gate releases.
`npm run ci:fast` remains
available locally, including disposable PostgreSQL validation. Do not run
write-capable integration or recovery tests against a production instance.

**`tests/frost-markdown-dos.js`** guards the Markdown renderer against the
payload classes that previously hung the event loop or backtracked
quadratically — a single 4-byte board body was once enough to take the whole
site down, because `render()` runs inline on the request thread. It also pins
the URL-parsing behaviour: balanced parentheses must survive, and a rejected
scheme must degrade to bare text with no stray bracket. Run after any change to
`lib/frostMarkdown.js`.

**`tests/trusted-ip.js`** pins client-IP resolution. The rule it defends: a
caller-supplied `X-Forwarded-For` entry must never become the identity a rate
limit is keyed on, or anyone can mint a fresh identity per request. Run after
any change to `getTrustedClientIp` or to `trust proxy`.

**`tests/ws-origin.js`** pins the WebSocket origin allowlist. The rule it
defends: the comparison is exact equality, never a prefix test. A prefix test
hands the attacker the suffix — with `https://www.snfx.nl` allowed, a page at
`https://www.snfx.nl.evil.com` sends an `Origin` that `startsWith` the allowed
value and was accepted. An absent `Origin` must still fail closed. Run after
any change to `lib/allowedOrigins.js` or to either upgrade handler.

**`tests/social-auth-boundary.js`** pins the `/social` trust boundary. Two
rules: a route registered *above* the router's inline gate must still be
refused, because the guard also sits at the mount in `server.js`; and the
absolute session cap must apply to `/social` exactly as it does to
`requireAuth`, while the six HTML page routes still redirect to
`/?login=required` instead of emitting `401` JSON at a browser. Run after any
change to `lib/sessionGuard.js`, to either mount, or to the session cookie.

**`tests/content-section-save.js`** also exercises the shipped public-content
handler and JSON reader. Anonymous, expired and initial-credential sessions
receive only public content; valid sessions retain the existing operator view.
Rich-text saves reject executable/unsupported HTML while preserving the Quill
editor's formatting, links and safe images. Existing stored HTML is filtered
once into the read cache, with affected field names logged but no payloads or
automatic disk rewrite. This does not change Frost's shared operator sessions,
native tools, approvals or autonomy.

**`tests/social-reconcile.js`** pins the scheduled-post boot reconciler. The
rule it defends is a negative one: reconciliation must never cause a duplicate
publish. It asserts that the reconciler never removes a job, never re-adds
against a job id that already exists in any state, and never fires a post that
was missed by more than the grace window. Run after any change to
`social/reconcile.js` or `social/queue.js`.

---

## 3. Functional regression suite

```powershell
node tests/site-test.js
```

Requires a server on `localhost:3000` plus `ADMIN_USER` / `ADMIN_PASS`.

> **This suite overwrites `data/content.json`.** Always finish with
> `git checkout -- data/content.json`.

---

## 4. Manual checks that cannot be automated

These need a browser and a human.

1. **Private sections are genuinely empty when logged out.** Open
   `https://www.snfx.nl` in a private window, then
   `curl https://www.snfx.nl/api/content`. Systems, TubeQR, Social and Command
   must not appear in either.
2. **They populate after login.** Log in through the username/password form —
   *not* the Microsoft button, which opens a separate tab and puts the cookie
   there — and confirm all four render their content.
3. **The Frost wake word does not fire unprompted.** The microphone is muted by
   default; confirm no detector is constructed until you unmute.
4. **Uploads.** Rename a `.txt` to `.png` and try to upload it. The magic-byte
   check must reject it.

---

## 5. Dependency and container posture

```powershell
npm audit --omit=dev
```

On the host:

```bash
docker compose config | grep -A3 'user:\|security_opt:'
```

`snfx-online` must run as the non-root `snfx` user with
`no-new-privileges:true`, per the contract.

---

## 6. Reverse proxy requirements

**Status: verified met in production on 2026-09-02.** The section previously
said the opposite. It was wrong, and the way it was wrong is worth keeping.

The app sets `trust proxy = 1`, so Express walks one hop in from the right of
`X-Forwarded-For`. The chain in production is:

```
internet -> UniFi gateway 192.168.1.1 -> Synology DSM 192.168.1.2:443 (nginx)
         -> UNRAID 192.168.1.5:9900 -> container:3000
```

Proof it works, from a phone on mobile data with Wi-Fi off, deliberately failing
a login as `snat-test`:

```sql
select ip, message, metadata from logs where message = 'Login failed'
order by created_at desc limit 1;
--  77.63.21.94 | Login failed | {"ip":"77.63.21.94","username":"snat-test"}

select ip, username, action from audit_log order by timestamp desc limit 1;
--  77.63.21.94 | snat-test | login_failed
```

`77.63.21.94` is a public carrier address and is not the site's own WAN address,
so the source survived every hop. Rate limiting **is** per-client and audit rows
**do** attribute.

### The trap, which cost two days

Most rows in `logs.ip` are still `192.168.1.1`, and that is correct. A LAN client
reaching the site by its **public hostname** is hairpinned by the router (NAT
reflection), which must rewrite the source to the gateway or the reply could not
be routed back. On this deployment nearly all traffic is exactly that: the Frost
ingest automation and LAN browsers, all using the public hostname.

So a query like the one this section used to recommend —

```sql
select ip, count(*) from logs group by ip order by 2 desc;
--  192.168.1.1 | 154   <- looks broken, is not
```

— proves nothing. A healthy hairpin and a router that has destroyed the client
address produce byte-identical rows. **You cannot tell them apart from inside the
network, and you cannot tell them apart from any single request.**

The original diagnosis was made with a fetch tool that was assumed to be
external. It was not: its egress address was the site's own WAN IP, so every
"external" test was itself hairpinned. **Verify the egress address of whatever
you are testing with before believing it is outside.**

### How to verify, correctly

1. Phone, **Wi-Fi off**, mobile data only.
2. Open the admin page and fail a login with a recognisable username.
3. Read the row back from `logs` and `audit_log` as above.

A public address means the chain is intact. `192.168.1.1` means it is not.
Nothing short of a genuinely off-network client answers the question.

### What the server reports

`lib/proxyIdentity.js` runs a health probe. It does **not** warn on a private
resolution, because that is not evidence. It warns only after sustained traffic
over a meaningful uptime in which *nothing has ever* arrived through the
forwarded chain bearing a public address — a state a broken chain can never
leave and a healthy one leaves as soon as one real visitor appears. One public
arrival latches it quiet for the life of the process.

A genuinely LAN-only deployment will trip it eventually; the message says so.
Set `PROXY_IDENTITY_CHECK=off` to silence it. Covered by
`tests/proxy-identity-probe.js`, whose anti-vacuous control asserts the probe can
still speak — most of its assertions are about silence, and a probe that never
warned would satisfy them all.

### Reference proxy configuration

```nginx
location / {
    proxy_pass http://192.168.1.5:9900;
    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    # Required for the realtime AI and social websockets.
    proxy_http_version 1.1;
    proxy_set_header Upgrade    $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

`$proxy_add_x_forwarded_for` *appends* to any inbound value rather than
replacing it, which is the part that matters. If a router or tunnel in front of
nginx were source-NATing the connection, no nginx setting could recover the
address — the fix would have to happen there. That is not the case here.

If another appending hop is ever added in front, raise `trust proxy` to match the
number of hops that append, or the rightmost-but-one entry will be a proxy again.
Re-run the mobile-data check afterwards.

Until `X-Forwarded-Proto` is confirmed to arrive, do **not** switch the session
cookie to `secure: 'auto'` — `req.secure` would evaluate false on HTTPS and
silently drop the Secure flag. The cookie is pinned on via `NODE_ENV=production`
instead.

---

## 7. When you change a security control

1. Update the control in code.
2. Update the matching line in `readme.txt` → SECURITY MEASURES.
3. Update or add the assertion in `tests/security-check.js`. Main/manual
   Regression CI runs `npm run test:security` against a disposable local server with
   `ADMIN_USER`/`ADMIN_PASS`/`FROST_INGEST_TOKEN` set. A standalone run without
   those values still skips the authenticated and ingest checks, so a green
   manual run can cover less than the full list.
4. Re-run the audit against production after deploying.

All four, every time. The audit is only worth having while it reflects reality.

---

## 8. Deliberate deviations

Recorded so nobody "fixes" them back into a bug:

- **`SameSite=lax`, not `strict`.** The Microsoft OIDC callback is a top-level
  cross-site redirect. Under `strict` the browser withholds the session cookie
  on that navigation, the OIDC state and nonce are lost, and SSO breaks. `lax`
  still withholds the cookie on cross-site POSTs, and CSRF tokens cover the
  rest.
- **`unsafe-inline` / `unsafe-eval` in `script-src`.** Required by the Three.js
  shader pipeline and the Quill editor. Tightening this means removing those
  dependencies first.
- **HSTS disabled.** TLS terminates at the upstream nginx; the origin speaks
  plain HTTP on the internal network. The session cookie still carries `Secure`
  (see §6) because the browser-facing connection is HTTPS.
- **Sessions are in-process (MemoryStore).** Every container rebuild logs
  everyone out. Acceptable for a single-operator site; revisit if the site ever
  runs more than one Node instance, because sessions would not be shared.
- **The boot reconciler does not publish past-due posts.** A scheduled post
  whose job was lost and whose time passed by more than
  `SOCIAL_RECONCILE_GRACE_MINUTES` (default 60) is marked `failed` and surfaced
  in the UI rather than published on startup. Firing a backlog of stale posts
  at a real audience is worse than not firing them; the existing retry endpoint
  makes it a one-click human decision. Inside the grace window it does catch up
  automatically, on the assumption that a short restart should not lose a post.
- **The reconciler never removes or re-adds an existing job.** Any job that
  exists — delayed, active, completed or failed — means the row is left alone.
  That, plus BullMQ's `EXISTS`-guarded add on the deterministic `publish-<id>`
  job id, is what makes a duplicate publish impossible. Do not "improve" it
  into a cancel-then-reschedule; that is the one shape that could re-fire work
  that already ran.
