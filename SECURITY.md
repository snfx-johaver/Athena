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
npm test
```

Runs both, no server or database required, so these are the cheapest checks to
run and the ones CI gates on.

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

**This is currently unmet in production and needs an nginx change.**

The app sets `trust proxy = 1`, which tells Express that exactly one proxy sits
in front of it and that `X-Forwarded-For` may be believed. The header *is* sent
— but its value is already the LAN gateway, so the real client address was lost
further upstream (a NAT hop, or a proxy that overwrites rather than appends).
Confirmed by querying the audit log:

```sql
select ip, count(*) from logs where created_at > now() - interval '2 hours'
group by ip order by 2 desc;
--  192.168.1.1 | 19     <- the gateway, not the caller
--  ::1         |  1     <- the container's own health check
```

Two consequences, neither of which the application can fix on its own:

1. **Rate limiting is global, not per-client.** Every remote caller keys onto
   `192.168.1.1`, so they share one bucket. One abusive client can exhaust the
   login limiter for everybody — a denial-of-service lever — and, in the other
   direction, an attacker's own attempts are diluted among legitimate traffic.
2. **Audit rows cannot attribute anything.** Every failed login, ingest and
   admin action is recorded against the gateway, so the log cannot answer
   "where did this come from".

The server logs a one-shot warning when the address it resolves to is private,
which is the symptom of exactly this. Fix it at whichever hop first terminates
the public connection:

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
nginx is source-NATing the connection, no nginx setting can recover the address
— the fix has to happen there.

Once real client addresses arrive, raise `trust proxy` to match the number of
hops that append to the header, or the rightmost-but-one entry will be a proxy
again. Re-run the audit and confirm new `logs.ip` values are public addresses.

Until `X-Forwarded-Proto` is confirmed to arrive, do **not** switch the session
cookie to `secure: 'auto'` — `req.secure` would evaluate false on HTTPS and
silently drop the Secure flag. The cookie is pinned on via `NODE_ENV=production`
instead.

---

## 7. When you change a security control

1. Update the control in code.
2. Update the matching line in `readme.txt` → SECURITY MEASURES.
3. Update or add the assertion in `tests/security-check.js`. Note that **CI does
   not run this file** -- no workflow invokes `npm run test:security`. It must be
   run by hand, and its authenticated and ingest checks skip silently unless
   `ADMIN_USER`/`ADMIN_PASS`/`FROST_INGEST_TOKEN` are set, so a green run against
   production covers less than the full list.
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
