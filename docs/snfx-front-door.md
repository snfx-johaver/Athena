# The snfx.nl public front door: measured HSTS, upgrade and TLS notes

Written so the next session does not repeat the measurement. This item has been
answered wrongly twice, both times by an instrument that accurately answered a
question nobody was asking, so every reading below says **which population of
client it describes**. Where something could not be measured it says
`NOT MEASURED` rather than offering a weaker approximation.

**Re-verify before relying on any of it** — several findings here turn on
browser defaults, and those move. The 2026-09-18 additions do not: they are
server-side configuration, and they go stale a different way, when someone
changes the DSM.

> ⚠️ **NOTHING MECHANICALLY VERIFIES THIS FILE, AND IT WILL DRIFT SILENTLY.**
> `tests/suite-enrolment.js` indexes `tests/*.js` only; nothing indexes `docs/`,
> and no CI check reads markdown. So every measurement below is held honest by
> review alone — the weaker of the two mechanisms, and the same shape as the
> prose-claim limitation `suite-enrolment.js` names in itself.
>
> This is stated rather than hidden because the two behave differently in a
> reader's hands: someone who knows there is no guard re-measures, and someone
> who assumes one exists does not. Building that guard is a separate change and
> deliberately not done here.
>
> **Why this block exists at all**, recorded because the example is better than
> the argument: this note was merged **without** this paragraph, and for a short
> window `main` carried a careful set of measurements with nothing saying how
> much to trust them. Nothing in it was wrong. The caveat was simply absent —
> and an absent caveat produces no error, no failing check, and nothing to
> investigate. It reads as confidence. That is the failure mode this block
> guards against, and the note had briefly instantiated it itself.

Measured **2026-09-16** against Chrome `152.0.7977.83` and the live DSM reverse
proxy (shim `Last-Modified: Wed, 16 Sep 2026 05:15:25 GMT`, `ETag "6aaa25ed-1ee"`).

Extended **2026-09-18** from a **DSM shell session** (§0), which settles the
port-80/ACME question §7 previously carried as `UNVERIFIED`.

Current verdict: **no action needed; this is a note, not a defect.**

---

## 0. The vantage point, declared first

The probing host's egress IP is `62.45.77.146`, which is the address `snfx.nl`
resolves to. **The measurement ran inside the LAN**, reaching the public IP by
hairpinning back through the same port-80 forward a stranger traverses.

This is the constraint that matters most, and it is this repo's own Lesson 139
(*a check inside the perimeter cannot verify the perimeter*) applied to a
browser instead of a deploy script. It is declared here rather than in a footnote
because "is `:5001` reachable?" measured from inside the LAN **is not the
question being asked**.

One genuinely external vantage point was obtained, and not from a port scanner:
`hstspreload.org`'s eligibility API fetches the site **from its own servers**, so
its `redirects.http.no_redirect` error is a third-party report on port 80 from
outside the perimeter (§3). That reuse is why §1 is a measurement rather than an
inference.

### The second vantage point, added 2026-09-18: a DSM shell, and it is relayed

The 2026-09-18 additions (§7, and half of §2's provenance note) come from an
**SSH session on the DSM itself** — port 2200, user `homeadmin`, reading
world-readable nginx configuration, no `sudo`. That vantage sees the thing the
2026-09-16 probes could only infer at: the server blocks that decide which
request goes where.

**It is a vantage this repo cannot reach.** No check in this tree, and no
session working only from this tree, can re-run those reads. They are recorded
here **as relayed** — transcribed from that session's output, not re-measured
locally — and every claim resting on them is marked. The distinction is kept
visible throughout: where a claim could be checked against the repo's own code
it was, and says so; where it could not, it says `relayed`.

DNS is uniform — no split horizon. From both the local resolver and `1.1.1.1`:

| name | type | value |
| ---- | ---- | ----- |
| `snfx.nl` | A | `62.45.77.146` |
| `www.snfx.nl` | CNAME | → `snfx.nl` |
| `nas.snfx.nl` | A | `62.45.77.146` |

## 1. Port 80 still serves the DSM shim, and it is still a dead end

Both `http://snfx.nl/` and `http://www.snfx.nl/` return a byte-identical
response. **Neither host sends a 301 on port 80.**

```
HTTP/1.1 200 OK
Server: nginx
Content-Length: 494
Last-Modified: Wed, 16 Sep 2026 05:15:25 GMT
```

The body carries the `http=5000` / `https=5001` / `prefer_https=true` hidden
inputs and a JS `location.replace` to `https://<host>:5001`.

Note the `Last-Modified`: **DSM regenerates this file** — it was rewritten on the
morning of the measurement. Any hand-edit would be reverted. A fix has to be a
DSM reverse-proxy rule, not a file change.

The onward hop dead-ends:

| probe | vantage | result |
| ----- | ------- | ------ |
| TCP `62.45.77.146:80`, `:443` | LAN, via public IP | open (positive control) |
| TCP `62.45.77.146:5000`, `:5001` | LAN, via public IP | **refused** |
| `https://snfx.nl:5001/` from a real browser | LAN, via public IP | `net::ERR_CONNECTION_REFUSED` |
| `https://snfx.nl:5001/` | third-party proxy, external | **`NOT MEASURED`** |

The `:80`/`:443` row is the positive control: it shows the probe is capable of
saying "open", so "refused" on `:5000`/`:5001` is a reading and not a broken
instrument.

⚠️ **`NOT MEASURED`, deliberately.** Two third-party proxy services were tried as
external vantage points for `:5001`; both were themselves broken (`522`). One
returned a request timeout, which is *suggestive* of an external drop — but a
broken instrument and a clean negative look identical, so it is not recorded as a
result. `:5001` is unreachable from every vantage that could actually be driven,
and its behaviour from a true external vantage is unverified.

**A conflict with the earlier reading, preserved rather than overwritten.** The
`scripts/deploy-snfx-5.0.sh` comment block records (2026-09-05) that 5000 and
5001 are *filtered* from outside and that the redirect dead-ends in a *connection
timeout*. This measurement says *refused*. Different vantage points and possibly
different router behaviour for hairpinned versus external traffic (`REJECT` in,
`DROP` out). **Both are recorded because the difference is unexplained.** The
conclusion is identical either way: nothing reachable is on the other side.

The general form, because this will come up again:

> **When two honest measurements disagree and the conclusion is unchanged,
> record both and name the vantage points — the disagreement is the finding.**

Neither reading is "the" state of that port. Each is *a measurement from a
vantage point*, and the vantage point is part of the result. Collapsing them to
one confident value would assert something neither probe measured, and it would
look *better* for doing so — cleaner, more decisive, no caveat. That is the
false-green shape in prose. It is also the only thing in this note that
demonstrates that where you stand changes what you see; delete it and the next
person measures from a third vantage point, gets a third answer, and has no way
to know that is expected. Same reason §4 keeps its control instead of just its
result.

## 2. The HSTS header

Present on **both** hosts, and on the apex 301 itself:

```
Strict-Transport-Security: max-age=15768000; includeSubdomains; preload
```

`15768000` seconds is **182.5 days** — deliberately under the one-year preload
threshold, which is a defensible choice for a domain with the live wildcard
mismatch described in §5.

The apex → canonical redirect holds and is **HTTPS-only**: `https://snfx.nl/`
answers `301` with `Location: https://www.snfx.nl/`. On port 80 there is no
redirect at all (§1). That redirect is this repo's own
`lib/canonicalHost.js`, not the proxy.

**The header, though, is the proxy's — the app emits none.** Those two facts
have different provenance and are marked separately:

- **Verified locally, in this tree.** `server.js:686` passes `hsts: false` to
  helmet, under the comment at `:685` — *"Only enable HSTS when behind HTTPS
  reverse proxy"*; `SECURITY.md:306` records the same decision (*"HSTS disabled.
  TLS terminates at the upstream nginx"*). So no `Strict-Transport-Security`
  header originates in the Node application at all. Anyone reading §2 and
  reaching for the app's code to change `max-age` will find nothing to change.

  > **Those line numbers are pinned to `origin/main` at `dafc537`
  > (`chore(release): 5.29.9`), because a bare line number is a rumour.** Both
  > were re-measured with `git grep -n … origin/main` rather than read off a
  > working copy.
  >
  > That pinning immediately earned itself. A second reader checked the same
  > claim, found `hsts: false` at `616` with `686` blank, and reported `686` as
  > wrong. Both readings were honest and the disagreement resolved by measuring
  > **which tree each one stood in**:
  >
  > ```
  > git grep -n "hsts" dafc537 -- server.js   ->  dafc537:server.js:686:  hsts: false,
  > git grep -n "hsts"         -- server.js   ->          server.js:616:  hsts: false,
  > ```
  >
  > Same repo, same command, same day. The second invocation **omits the
  > revision**, so it reads the working tree — and that checkout was on
  > `fix/tts-emoji-sanitization` at `29650ec`, dirty, on a branch that has moved
  > `server.js` by roughly 70 lines. The reader believed they were greping
  > `main`. `git grep` without a ref never said otherwise.
  >
  > **That is the trap worth carrying forward, and it is not citation rot.**
  > `git grep -n <pattern> -- <path>` and `git grep -n <pattern> <ref> -- <path>`
  > differ by one argument, both succeed, both print a plausible number, and
  > neither names the revision it answered for. The exit code is 0 either way.
  > It is the register's *working instrument, wrong question* shape: nothing
  > failed, and the answer was about a different tree than the one in question.
  >
  > The tell was that `SECURITY.md:306` agreed across both checkouts while
  > `server.js` did not — the shared file matched, the diverged file did not.
  > If `:686` lands you on whitespace, **check your ref before you conclude the
  > claim rotted.** The claim is `hsts: false` in the helmet options; the
  > number is only how to find it on one named commit.
- **Relayed** (DSM shell, 2026-09-18, §0). The header is added by the DSM
  reverse proxy, once per generated vhost:

  ```
  add_header Strict-Transport-Security "max-age=15768000; includeSubdomains; preload" always;
  ```

  It appears in each of the six blocks listed in §7 — which is also why it
  covers `nas`, `plex` and the rest, not just the two hosts §2 probed.

The practical consequence is the one §3 and §5 turn on: **`max-age`,
`includeSubdomains` and `preload` are all DSM-side settings.** Nothing in this
repo can change, weaken or remove them.

## 3. Preload: unsubmitted, ineligible, and decided against

`hstspreload.org/api/v2/status` returns `"status": "unknown"` for **both**
`snfx.nl` and `www.snfx.nl`. The domain has never been submitted, so the
`preload` directive in §2 **asserts an enrolment that does not exist and does
nothing to achieve it.**

The eligibility check settles whether it *could*. `api/v2/preloadable?domain=snfx.nl`
returns two independent hard errors:

| code | detail |
| ---- | ------ |
| `header.preloadable.max_age.below_1_year` | needs `31536000`, header sends `15768000` |
| `redirects.http.no_redirect` | `http://snfx.nl` does not redirect to `https://snfx.nl` |

So **"just submit it to preload" is not a live option** — it would be rejected
today, on two counts.

It is also declined on its merits, independently of eligibility. Preload is a
one-way door: removal takes months by design, and with `includeSubdomains` it
commits the domain and **every** subdomain to permanent HTTPS-only. Given §5,
that would permanently break names that currently work. **Eligibility is the
reason it cannot happen; §5 is the reason it should not.**

## 4. The first-visit 307 is HTTPS-Upgrades, **not** HSTS

The claim on file was *"works in every browser (HSTS 307)"*. **The outcome is
right and the attributed cause is wrong**, and the distinction is load-bearing.

Three populations were separated. The clean-profile row is the one that had never
been measured, because a browser that has ever loaded `https://www.snfx.nl`
already holds an HSTS entry and therefore cannot measure first contact.

| # | population | instrument | chain |
| - | ---------- | ---------- | ----- |
| 1 | returning browser, HSTS held | Chrome 152, profile that had already loaded the site | `307` internal → `200`; port 80 never touched |
| 2 | **first-ever visit, no HSTS state** | Chrome 152, fresh `--user-data-dir`, driven over CDP | `http://snfx.nl/` → **`307`** → `https://snfx.nl/` → `301` → `https://www.snfx.nl/` → `200` (h2) |
| 3 | non-browser | `curl` | `200`, the DSM shim, dead end (§1) |

Population 2 was repeated on a second fresh profile entering at `www`, with the
same result.

**But a first-ever visit has no HSTS entry to act on, so HSTS cannot be what
produced that 307.** The positive control isolates the mechanism — same clean
profile, same URL, with the browser-side upgrade features switched off:

```
--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,HttpsFirstModeV2,...

REQUEST   http://snfx.nl/
RESPONSE  200 http://snfx.nl/  [http/1.1]  HSTS=none
REQUEST   https://snfx.nl:5001/   (initiator: script)
FAILED    net::ERR_CONNECTION_REFUSED
```

Removing the feature removes the 307 and exposes the JS dead end. **The rescue is
Chrome's HTTPS-Upgrades — a client-side default the site does not own and cannot
rely on.** Both navigations above were CDP `Page.navigate`, equivalent to a link
click or an inbound redirect rather than a typed omnibox navigation, i.e. the
harder case; it upgraded anyway.

Why this is worth the words: writing *"our HSTS covers it"* would leave a false
sentence in the repo that a future change to a browser vendor's defaults could
quietly invalidate, with no local change to notice.

## 5. The real latent issue: the wildcard, already biting

`*.snfx.nl` resolves arbitrary names to the NAS, and the default vhost presents a
certificate valid for none of them.

| name | certificate | valid for the name? |
| ---- | ----------- | ------------------- |
| `snfx.nl`, `www.snfx.nl` | `CN=snfx.nl`, SAN `snfx.nl`, `www.snfx.nl` (LE, exp. 2026-11-26) | yes |
| `nas.snfx.nl` | `CN=nas.snfx.nl`, SAN `nas.snfx.nl` (LE, exp. 2026-11-29) | **yes — this was fixed since the last look** |
| `plex.snfx.nl` | `CN=plex.snfx.nl`, SAN `plex.snfx.nl` | yes |
| `foo`, `test`, `api`, `mail`, `vpn`, `home`, `git` `.snfx.nl` | `CN=havercore.synology.me`, SAN `*.havercore.synology.me` | **no** |

`nas.snfx.nl` now serves a valid certificate, so the specific name that prompted
the original concern is no longer mismatched. **The wildcard behind it is not
fixed.**

And the hazard is **not hypothetical and not a consequence of preloading**.
Measured: a clean profile that had just loaded `https://www.snfx.nl` — and so
held its `includeSubdomains` entry — was pointed at `https://foo.snfx.nl/`:

```
REQUEST  https://foo.snfx.nl/
FAILED   net::ERR_CERT_COMMON_NAME_INVALID
```

A hard load failure with **no click-through**. `includeSubdomains` already makes
mismatched subdomains non-bypassable for every returning visitor, for 182 days at
a time, in production, today. Preloading would not introduce this — it would make
it universal and permanent, which is precisely why §3 declines it.

## 6. So who is actually in the residual?

Non-browser clients — `curl`/`wget`, link checkers, crawlers, RSS fetchers,
webhooks, monitoring, older SDKs — **plus** browsers predating HTTPS-Upgrades or
with it disabled. The earlier phrasing "non-browser clients only" is very nearly
right; §4 is why it is not exactly right.

The cost for anyone in it is a **hard fail** (`ERR_CONNECTION_REFUSED`, no usable
response), not degraded service. Nobody in that population reaches the site over
`http://`.

That population is small and cheap for this site, all three browser populations
are fine, preload is unavailable, and §7 shows the obvious remediation is a trap.
Hence: **note, not defect.**

## 7. Why "just fix it on the DSM" is still the wrong move

The natural action is a DSM reverse-proxy rule for `:80`. For the bare apex it
happens to work, because `lib/canonicalHost.js` answers `snfx.nl` with a 301 to
the canonical origin. **For `www` it does not**, and the failure is silent:

```js
const CANONICAL_HOST = 'www.snfx.nl';
const REDIRECT_HOSTS = new Set(['snfx.nl']);   // www must never appear here
```

`www` is excluded by design — including it would be a redirect loop. So the same
rule applied to `www.snfx.nl` proxies cleartext straight through and answers
`200` over http, and **HSTS is ignored when it arrives over http**. That serves
the whole site unencrypted: strictly worse than the dead page it replaced, and it
would look like a fix.

Any real remediation has to be a genuine 301 on **both** names with
`/.well-known/acme-challenge` left reachable — and closing `:80` at the gateway
is not an option either, because it breaks the Let's Encrypt renewal that issues
the certificate the site serves on `:443`.

(The two-line snippet above is **verified in this tree**: `CANONICAL_HOST` and
`REDIRECT_HOSTS` are as quoted in `lib/canonicalHost.js`, and the module's own
docblock gives the same reason — `www.snfx.nl` "is the destination, and
including it would produce a redirect loop".)

### 7.1 The ACME question, previously `UNVERIFIED`, is now settled — and the hazard is real

This section used to flag one thing as the highest-risk unknown in the note:
**does a port-80 server block for a given hostname shadow DSM's ACME handler and
silently break renewal?** It was caution, not evidence. It is now evidence, and
the answer is **yes**.

Same shape as §4: the earlier text was not wrong, it was *unresolved*, and the
resolution changes the reason rather than the verdict. §6's `note, not defect`
stands. What changes is that "leave port 80 alone" is now a positive finding
instead of a precaution.

**Relayed** — DSM shell session, 2026-09-18 (§0). Not reproducible from this
repo. Output quoted rather than summarised, because a number paraphrased into
prose stops tracking the thing it describes.

Searching the whole nginx tree for the ACME handler returns exactly three hits:

```
/etc/nginx/nginx.conf:338                       location ^~ /.well-known/acme-challenge {
/etc/nginx/nginx.conf:385                       location ^~ /.well-known/acme-challenge {
/usr/syno/share/nginx/LetsEncrypt.mustache:1    location ^~ /.well-known/acme-challenge {
```

The third is a **template**, not live configuration. Mapping the server blocks
in `nginx.conf` places the two live ones:

```
104:  server {  listen 5000 default_server;        server_name _;
204:  server {  listen 5001 default_server ssl;    server_name _;
304:  server {  listen 80 default_server;          server_name _;
338:      location ^~ /.well-known/acme-challenge {
353:  server {  listen 443 default_server ssl;     server_name _;
385:      location ^~ /.well-known/acme-challenge {
```

The body of the port-80 one:

```
location ^~ /.well-known/acme-challenge {
    root /var/lib/letsencrypt;
    default_type text/plain;
}
```

Both live handlers sit inside `default_server` blocks with the catch-all
`server_name _`. The reverse-proxy vhosts are somewhere else entirely —
`/usr/local/etc/nginx/sites-enabled/server.ReverseProxy.conf`:

```
  2: server {  listen 443 ssl;  server_name snfx.nl ;
 57: server {  listen 443 ssl;  server_name www.snfx.nl ;
112: server {  listen 443 ssl;  server_name nas.snfx.nl ;
163: server {  listen 443 ssl;  server_name plex.snfx.nl ;
214: server {  listen 443 ssl;  server_name aicompute.snfx.nl ;
265: server {  listen 443 ssl;  server_name seerr.snfx.nl ;
```

Six blocks, all on 443, **zero** occurrences of `acme-challenge` among them.
They carry 18 `include` directives; all 18 are certificate or TLS-profile
includes, and none pulls in an ACME location.

**Why that is a conclusion and not a coincidence.** nginx selects exactly one
server block per request — `Host` matched against `server_name` — and it does
**not** fall through to another block when the selected one has no matching
`location`. Today nothing listens on port 80 except the catch-all, so every
port-80 request for every one of those six names, *including Let's Encrypt's
HTTP-01 validation request*, is served by the block at line 304 and answered by
the handler at 338. **Renewal works precisely because there are no port-80
rules.**

Add a port-80 rule for, say, `snfx.nl`, and port-80 requests for that host go to
the new block instead — a block containing neither the ACME location nor an
include that supplies one. Validation would `404`. Renewal for that hostname
would fail.

And it fails in the worst available shape: **silently at the change, visibly up
to three months later**, when the certificate expires. Synology issues
certificates for customised domains over **HTTP-01 only** — DNS-01 is reserved
for Synology's own DDNS names — so there is no second validation path to absorb
the loss.

**Operational conclusion.** Do not add a DSM reverse-proxy rule on port 80 on
this host **unless that rule itself serves `/.well-known/acme-challenge` from
`/var/lib/letsencrypt`.**

Both obvious workarounds are closed, also relayed:

- `server.ReverseProxy.conf` is **generated** by DSM from
  `/usr/syno/etc/www/ReverseProxy.json`. Hand-adding an ACME location to it is
  erased at the next reverse-proxy change — the same regeneration trap as the
  port-80 shim in §1.
- The DSM GUI **cannot express a redirect at all**, only a proxy destination. So
  the "genuine 301 on both names" above is not something the GUI can produce.

## 8. A separate, concrete breakage: `aicompute.snfx.nl` downgrades to cleartext

Recorded as its own section so it is not conflated with §7. **This one is not a
port-80 defect, and a port-80 rule is not its fix.**

**Relayed** — measured 2026-09-18 (§0), and from **two vantage points that
agree**, which is why the conclusion does not rest on hairpin alone:

| vantage | instrument | reading |
| ------- | ---------- | ------- |
| **inside the LAN**, workstation `192.168.1.39`, reaching the public IP by hairpin | `curl -D -` | the raw `302` and `Location` header quoted below |
| **outside the perimeter** | redirect trace, no header dump | final content `http://aicompute.snfx.nl/Main (redirected from https://aicompute.snfx.nl/)`, landing on the DSM page |

The headers were read internally; the chain was confirmed externally. Neither
vantage measured both halves, and §0's rule applies — the vantage is part of the
result — but here the two agree, so unlike §1 there is no disagreement to
preserve.

`https://aicompute.snfx.nl/` proxies to the Unraid webGUI at `192.168.1.5:80`
(the vhost at `server.ReverseProxy.conf:214`, §7.1). It answers:

```
302
Location: http://aicompute.snfx.nl/Main
```

It drops the client from TLS to **cleartext**, on its own first response.
Unraid does not know it sits behind a TLS-terminating proxy and emits absolute
`http://` URLs. That cleartext request then arrives on port 80, is served by the
DSM default page, and dead-ends exactly as §1 describes.

So §1's dead end is the *symptom* here, not the cause. The cause is an
application misconfiguration on Unraid, and the fix lives in Unraid's own base
URL/TLS settings or in a `proxy_redirect` on the vhost — **not** in a port-80
rule, which would not touch the `302` at all and would carry §7.1's renewal
hazard for nothing.

## 9. Where this lives in the repo

| file | role |
| ---- | ---- |
| `scripts/deploy-snfx-5.0.sh` | `front_door_verdict()` — warns on every deploy; probes with raw `curl`, i.e. **population 3**, which is why it still correctly reports `DSM` |
| `lib/canonicalHost.js` | the apex → `www` 301; the `www` exclusion in §7 |
| `docs/releases/snfx-5.0-final-report.md` | lessons 139/141 and the original discovery |

**The shipped check is correct and is not changed by this note.** It measures the
non-browser population, that population really does dead-end, and warning is the
right behaviour for it. §4 does not soften what the check reports; it explains
why browsers are unaffected while `curl` is not.
