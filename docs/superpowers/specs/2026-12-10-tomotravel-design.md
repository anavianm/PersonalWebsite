# tomotravel — travel dashboard for friends (design)

Date: 2026-12-10 · Status: draft for approval

## Intent

Max's travel dashboard (travel.maxwellanavian.com: globe, Trips, Stats, Hangar, 8-bit mode, trains/buses) is
static, holds one person's data, and sits behind one shared Basic Auth login. It will later move into Max's public
portfolio. Max wants friends to have the same dashboard for their own travel, on a separate, better-protected site:
**tomotravel.maxwellanavian.com**. Friends get an account, enter their own flights, and see the exact same layout
with only their data.

## Goals

- Same page as Max's: reuse `dev/flights` page code (`app.js`, `app.css`, `template.html`, aircraft, sprites)
  unchanged where possible. A friend's page differs only in its `data.json`.
- **Invite-only accounts.** Max creates an invite link; opening it activates the account (friend picks a username
  and password). No open sign-up.
- **Data entry:** an in-page form to add, edit and delete flights, plus **CSV import** with a downloadable template.
- **Sharing:** each friend can create a secret read-only share link with a token. They can revoke or regenerate it.
- **Not discoverable:** no listing of users, no sitemap, `noindex`; anything without a valid session or token
  returns 404 (never reveals whether a user exists).
- All friend data stays on Max's Lightsail box (SQLite). Nothing in git, nothing at a third party.

## Non-goals

- Max's own site: unchanged by this project.
- Email (no verification mail, no mail-based reset). Max issues reset links by hand.
- Gmail / email parsing for friends.
- Social features: friends do not see each other.
- Native apps, OAuth / "sign in with Google".

## Anti-goals (failure even if it works)

- A friend's data reachable without their session or their share token.
- Max's private data leaking into the friends' site: his legs, airports.json, routes.json, detail.json, baked
  sprite cache (its keys reveal his airline × type pairs), or `liveries.private.json` (photo-wrapped liveries).
- A share link that lets the holder edit.
- Server too heavy for the Lightsail box or needing babysitting.

## Constraints

- Lightsail `web-2404`: nano_3_0, 512 MB RAM (~150 MB free), Ubuntu 24.04, Apache 2.4.58 already serving
  `travel` and `maxa.space`. Max decided (2026-12-10) to **stay on nano**: no plan change (an upgrade is snapshot + new instance, not in-place).
- Home box (Atom, 3 GB) must not compile; heavy builds go to the PC's WSL (`pcsh`).
- Repo anavianm/PersonalWebsite is **public**: app code may be committed, data never.
- Deploy path today goes home box -> PC -> Lightsail (only the PC has the Lightsail key).
- `app.js` fetches `data.json` relative to the page (`fetch('data.json', {credentials:'same-origin'})`), so serving
  the page at a path whose `data.json` sibling is per-user works without touching `app.js`.

## Approaches considered

| | Approach | Trade-off |
|-|-|-|
| **A (picked)** | Small server app on Lightsail + SQLite; builds each user's `data.json` on save; Apache reverse proxy | Server code to maintain; instant updates; reuses page as-is; all data on Max's box |
| B | App stores rows, a job runs `build.py` per user into static per-user dirs | Reuses most Python, but `build.py` is tied to Max's private files and PC sprite baking; edits wait on rebuild |
| C | Hosted auth/DB (Supabase/Firebase) + static page | No server code, but friends' data sits with a third party: against "more protected" |

Language: Max chose **Rust** over Python (low RAM, one static binary). Cost: port `build.py`'s data step
(~150 lines) to Rust and prove it matches.

## Decided design

### Stack (Max: Rust; rest is Claude's call)
- Rust, **Axum** + **tokio**, **rusqlite** (bundled SQLite), **argon2** (password hashing), **askama** templates for
  the server-rendered pages (login, invite, data form, share settings). No JS framework.
- Built on the PC's WSL as a static `x86_64-unknown-linux-musl` binary; `scp` to Lightsail; systemd unit
  `tomotravel.service` running as its own user, listening on 127.0.0.1 only.
- Apache vhost `tomotravel.conf`: Let's Encrypt (certbot), reverse proxy to the app, HSTS, `X-Robots-Tag: noindex`.
- DNS: `aws lightsail create-domain-entry` from the PC (as for `travel.`).
- Code lives in the public repo at `tomotravel/` (Cargo project). Data: `/var/lib/tomotravel/tomotravel.db`.

### Accounts (Max)
- Max runs on the server: `tomotravel invite <label>` -> prints `https://tomotravel.maxwellanavian.com/invite/<token>`.
  Token: 32 random bytes, base64url, stored hashed (SHA-256), single use, expires in 14 days.
- Friend opens it -> picks username + password (min 10 chars) -> account active, logged in.
- Login: username + password. Sessions: random token in an `HttpOnly; Secure; SameSite=Lax` cookie, stored hashed
  server-side, 30-day expiry. Logout deletes it.
- Forgotten password: Max runs `tomotravel reset <username>` -> one-time link, same rules as an invite.
- `tomotravel list`, `tomotravel disable <username>`, `tomotravel delete <username>` (deletes all their data).
- Login rate limit: 5 failures per username per 15 min, and per IP.
- CSRF: SameSite cookie + check `Origin` on every POST.

### Data entry (Max: form + CSV)
- **My data** page (server-rendered): table of legs, add/edit/delete form. Fields: date, flight, airline,
  from, to, aircraft, status (`flown` / `upcoming`, the two values the page uses), optional trip name.
  - from/to: IATA code with a lookup against OurAirports (below); unknown code is rejected with a clear message.
  - airline and aircraft: free text with suggestions from `liveries.json` and `aircraft.json`; blank aircraft
    becomes `Unknown` (page draws a generic narrow-body).
- **CSV import:** template download with header
  `date,flight,airline,from,to,aircraft,status,trip`; upload validates every row and shows all errors before writing
  anything; import mode "add" (skip exact duplicates on date+flight) or "replace all".
- **CSV export** of their own data (their data, their copy).
- Trips: legs sharing a `trip` name form a trip in the Trips tab (replaces Max's `trips.json`).

### Page and data
- `GET /` -> logged out: login page. Logged in: the dashboard page.
- `GET /data.json` -> the logged-in user's built data. `GET /s/<token>/` and `/s/<token>/data.json` -> same page,
  read-only, for share-link holders. Everything else unknown -> 404.
- A small header bar on the owner's view links to **My data**, **Share** and **Log out**. Injected by the server
  into the page shell; `app.js` untouched.
- The page shell is built by `build.py` with a new flag `--public` that uses **no** baked sprite cache (or a
  cache baked only from public data) and **only** public `liveries.json`. Missing sprites render in the browser
  (already supported). Shell is shipped with the binary (`include_str!`) or as a file next to it.
- `data.json` is rebuilt by Rust on every save and cached in SQLite. Output must match `build.py`'s
  `build_data()` format: `legs` (with `miles` = great-circle, R = 3958.8 mi, rounded), `trips`, `airports`
  (only those used, with lat, lon, city, country), and empty `rides`, `stations`, `paths`.

### Airports
- OurAirports `airports.csv` (public domain), filtered to rows with an IATA code, shipped as a compact table in the
  binary. Country from `iso_country`. Max's `airports.json` is not used.

### Sharing (Max)
- **Share** page: create link -> `/s/<token>/` (token 32 random bytes, stored hashed). One active link per user;
  "regenerate" kills the old one, "turn off" removes it. Read-only: no header bar, no edit routes.

### Ops
- Nightly SQLite backup (`.backup` to `/var/backups/tomotravel/`, keep 14). Weekly off-box copy to the PC (never a third
  party) — Claude's call.

## Decisions after builder check (Max, 2026-12-10)
- **No server-wide changes now.** Only the new vhost. The app reads the page shell from disk per request (header injected, gzip via `tower-http` compression); it gets
  `MemoryMax=128M`, a 2 MB upload cap and a small concurrency limit. Tune Apache workers later only if monitoring
  shows trouble, and ask Max first.
- **Friends get every improvement.** tomotravel tracks `dev/flights`: the shell is rebuilt from it on each deploy,
  Max's `deploy.sh` also redeploys the tomotravel shell, and a parity test fails if `build_data()`'s output format
  drifts from the Rust builder.

## Scope at launch (Max)
- **Flights only.** Trains/buses (stations) come later. The page already hides the Flights/Trains/Both toggle when
  `rides` is empty (`app.js` `#f-mode`).

## Claude's calls (correct any)
- Sign-in is password-based; the invite link only activates the account. The share link is separate and
  read-only (so sharing never grants editing).
- No email at all; Max issues invites and resets from the server CLI.
- 14-day invite expiry, 30-day sessions, 10-char minimum password.

- A new account with 0 legs: the server shows **My data** with an "add your first flight" prompt instead of the
  globe; builder checks how `app.js` handles an empty `legs` array and guards it if needed.

- Entry form leaves out `est` and `livery` (Max-only fields); city names come from OurAirports, not Max's custom names.
- Admin CLI is non-interactive: prints only the link on stdout, `delete` needs `--yes`, so a Claude session can run it via
  `ssh pc 'ssh lightsail ...'`. Invite/reset links are secrets: never write them to files or logs.
- Parity test feeds the same OurAirports coordinates to both `build.py`'s math and the Rust builder.

## Left to the builder
- Crate versions, module layout, SQL schema details.
- Exact form styling (match `app.css`).
- Off-box backup method.
- Test plan: Rust `data.json` builder checked against `build.py` on a fixture (e.g. `tests/fixture_data.json`'s
  inputs); auth tests (no token -> 404, share token cannot POST, revoked token -> 404); a Playwright smoke test of
  the page on the PC.
