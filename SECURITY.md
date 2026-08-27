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

**Run the rate-limit check last, or not at all against production.** It
deliberately burns the per-IP auth limiter, which will lock that IP out of
login for the limiter window. The script already orders it last for this
reason.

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
| WebSocket | a forged cookie with no `Origin` cannot upgrade; a foreign `Origin` cannot upgrade |
| Uploads | SVG refused outright, HTML bytes under a `.png` name refused, undersized buffers refused |
| Body limits | a 6MB body is refused |
| Rate limiting | repeated failed logins reach `429` |

---

## 2. Denial-of-service regression suite

```powershell
node tests/frost-markdown-dos.js
```

No server required. Guards the Markdown renderer against the payload classes
that previously hung the event loop or backtracked quadratically — a single
4-byte board body was once enough to take the whole site down, because
`render()` runs inline on the request thread. Run this after any change to
`lib/frostMarkdown.js`.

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

## 6. When you change a security control

1. Update the control in code.
2. Update the matching line in `readme.txt` → SECURITY MEASURES.
3. Update or add the assertion in `tests/security-check.js`.
4. Re-run the audit against production after deploying.

All four, every time. The audit is only worth having while it reflects reality.

---

## 7. Deliberate deviations

Recorded so nobody "fixes" them back into a bug:

- **`SameSite=lax`, not `strict`.** The Microsoft OIDC callback is a top-level
  cross-site redirect. Under `strict` the browser withholds the session cookie
  on that navigation, the OIDC state and nonce are lost, and SSO breaks. `lax`
  still withholds the cookie on cross-site POSTs, and CSRF tokens cover the
  rest.
- **`unsafe-inline` / `unsafe-eval` in `script-src`.** Required by the Three.js
  shader pipeline and the Quill editor. Tightening this means removing those
  dependencies first.
- **HSTS disabled.** TLS terminates at the Synology reverse proxy; the origin
  speaks HTTP on the internal network.
- **Sessions are in-process (MemoryStore).** Every container rebuild logs
  everyone out. Acceptable for a single-operator site; revisit if the site ever
  runs more than one Node instance, because sessions would not be shared.
