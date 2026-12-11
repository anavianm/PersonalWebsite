# tomotravel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Invite-only friends' travel dashboard at tomotravel.maxwellanavian.com: same page as Max's, per-user flights entered by form or CSV, read-only share links.

**Architecture:** One Rust binary (Axum + SQLite) behind Apache on Lightsail. It stores users, invites, sessions, share tokens and legs; rebuilds each user's `data.json` on save (port of `build.py` `build_data()`); serves the unchanged dashboard shell (built by `build.py --public`) with a server-injected header bar.

**Tech Stack:** Rust stable, axum 0.7, tokio, rusqlite (bundled), argon2, askama, serde/serde_json, csv, rand, sha2, base64, time, clap. Built on the PC's WSL for `x86_64-unknown-linux-musl`.

**Spec:** `docs/superpowers/specs/2026-12-10-tomotravel-design.md`

## Global Constraints

- Repo is PUBLIC: commit app code and synthetic fixtures only. Never commit friends' data, Max's `flights.csv`, `trips.json`, `airports.json`, `routes.json`, `detail.json`, `sprites.json`, `liveries.private.json`, or the built page. Before any commit: `git add -n` and grep for those names.
- Push only with Max's explicit OK each time.
- No compiling on the home box (Atom) or on Lightsail. `cargo` runs on the PC: `pcsh 'cd /root/tomotravel-src && ...'`. Move code by `git` (commit locally, `git bundle` or scp the tree) — not by editing on the PC.
- Lightsail app listens on `127.0.0.1:8730` only. DB at `/var/lib/tomotravel/tomotravel.db`.
- Tokens: 32 random bytes, base64url (no padding), stored as SHA-256 hex. Invite/reset: single use, 14 days. Session: 30 days, cookie `tt_session; HttpOnly; Secure; SameSite=Lax; Path=/`.
- Password min 10 chars, argon2id default params.
- Unknown, unauthorised, revoked, expired: always **404** with the same body. Never 401/403.
- Every response: `X-Robots-Tag: noindex, nofollow`; `/robots.txt` = `User-agent: *\nDisallow: /`.
- `data.json` format identical to `build.py` `build_data()` with `rides: [], stations: {}, paths: {}` and no `detail`.
- Miles: great-circle, R = 3958.8, rounded half-to-even like Python `round()` (see Task 2).
- Status values: `flown`, `upcoming` only.
- Flights only at launch; no stations.
- Stay on Lightsail nano (512 MB). No server-wide changes besides the new vhost: no Apache MPM tuning, no swap changes. App: `MemoryMax=128M`, request body limit 2 MB, `tower_http::compression::CompressionLayer` (gzip), `tower::limit::ConcurrencyLimitLayer::new(8)`.
- Friends track Max's page: shell always rebuilt from current `dev/flights`.

## Review Focus

1. CSV from Excel: UTF-8 BOM, CRLF, trailing blank lines, lowercase IATA codes, `2025/01/10` dates — expect BOM/CRLF/blank lines accepted, codes upper-cased, bad dates reported with row number (Task 3 tests).
2. Same flight twice on one day (round trip with same number, or re-import) — "add" import skips exact duplicates on (date, flight, from, to); form allows it (Task 3, Task 4 tests).
3. Brand-new user with 0 legs opening `/` — lands on My data with the first-flight prompt, never a broken globe (Task 6 test).
4. Share-link holder trying `POST /legs`, `/data` edit pages, or `/s/<token>/../` — all 404 (Task 6 test).
5. Airline/aircraft text with quotes, `<script>` or non-ASCII (e.g. `Air Inuit`, `中华航空`) — stored as typed, HTML-escaped in forms, JSON-escaped in data.json (Task 3, Task 6 tests).

---

### Task 1: Toolchain, project skeleton, airports table

**Files:**
- Create: `tomotravel/Cargo.toml`, `tomotravel/src/main.rs`, `tomotravel/src/airports.rs`, `tomotravel/data/airports.tsv`, `tomotravel/tools/make_airports.py`, `tomotravel/README.md`, `tomotravel/.gitignore` (`target/`, `*.db`)

**Interfaces:**
- Produces: `pub struct Airport { pub lat: f64, pub lon: f64, pub city: String, pub country: String }`; `pub fn lookup(iata: &str) -> Option<&'static Airport>` (case-insensitive); table loaded once from `include_str!("../data/airports.tsv")` into a `OnceLock<HashMap<String, Airport>>`.

- [ ] **Step 1:** On the PC WSL, install Rust: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y && rustup target add x86_64-unknown-linux-musl && apt-get install -y musl-tools`. Check: `pcsh 'source ~/.cargo/env && cargo --version'` exits 0.
- [ ] **Step 2:** Write `tools/make_airports.py`: download `https://davidmegginson.github.io/ourairports-data/airports.csv`, keep rows with a 3-letter `iata_code` and `type` in (large_airport, medium_airport, small_airport, seaplane_base), write `IATA\tlat\tlon\tcity\tcountry` sorted by IATA (city = `municipality`, else `name`; country = `iso_country`). On duplicate IATA keep the larger type. Run it; commit the TSV (public data).
- [ ] **Step 3: Failing tests** in `airports.rs`: `lookup("jfk")` is Some with country `"US"`; `lookup("HND").unwrap().country == "JP"`; `lookup("ZZZ").is_none()`; table has > 5000 entries.
- [ ] **Step 4:** Run `cargo test airports` on PC: FAIL. Implement. Run: PASS.
- [ ] **Step 5:** `cargo build --release --target x86_64-unknown-linux-musl` on PC succeeds; `file` shows "statically linked".
- [ ] **Step 6:** Commit `feat(tomotravel): skeleton and OurAirports table`.

### Task 2: data.json builder (port of build_data)

**Files:**
- Create: `tomotravel/src/model.rs`, `tomotravel/src/build.rs`, `tomotravel/tests/fixtures/legs.csv` (synthetic, ~12 legs incl. a 2-leg trip, upcoming leg, blank aircraft), `tomotravel/tests/fixtures/expected.json`, `tomotravel/tools/expected_from_python.py`
- Test: `tomotravel/tests/build_parity.rs`

**Interfaces:**
- Consumes: `airports::lookup`.
- Produces: `pub struct Leg { pub id: i64, pub date: String /*YYYY-MM-DD*/, pub flight: String, pub airline: String, pub from: String, pub to: String, pub aircraft: String /*"" allowed*/, pub status: Status, pub trip: Option<String> }`; `pub enum Status { Flown, Upcoming }` (serde lowercase); `pub fn gc_miles(a: &Airport, b: &Airport) -> i64`; `pub fn build_data(legs: &[Leg]) -> serde_json::Value`.

Rules copied from `build.py`: sort by (date, flight); `aircraft` blank -> `"Unknown"`; `miles` per leg; `trips` = one entry per distinct `trip` name in first-appearance order, `{"name", "legs": [indices]}`; `airports` = only used codes, `{"lat","lon","city","country"}` keyed sorted; plus `rides: []`, `stations: {}`, `paths: {}`. Python `round()` is half-to-even: use `f64::round_ties_even`.

- [ ] **Step 1:** `tools/expected_from_python.py`: imports `dev/flights/build.py`'s `gc_miles` logic with an airport table read from `data/airports.tsv`, reads `tests/fixtures/legs.csv` (header `date,flight,airline,from,to,aircraft,status,trip`), writes `expected.json` in build_data format. Generate and commit it.
- [ ] **Step 2: Failing tests:** `parity_with_python` (build_data(fixture) == expected.json, exact Value equality); `bos_jfk_is_187` (±2); `jfk_hnd_is_6758` (±15); `blank_aircraft_becomes_unknown`; `empty_input_gives_empty_arrays` (`legs: []`, `trips: []`, `airports: {}`); `non_ascii_airline_roundtrips` (`中华航空` survives into JSON unchanged).
- [ ] **Step 3:** Run: FAIL. Implement. Run: PASS.
- [ ] **Step 4:** Commit `feat(tomotravel): data.json builder matching build.py`.

### Task 3: CSV import / export

**Files:**
- Create: `tomotravel/src/csvio.rs`; Test: inline `#[cfg(test)]`.

**Interfaces:**
- Consumes: `Leg`, `Status`, `airports::lookup`.
- Produces: `pub struct RowError { pub row: usize /*1-based data row*/, pub msg: String }`; `pub fn parse_csv(text: &str) -> Result<Vec<Leg>, Vec<RowError>>` (ids 0); `pub fn to_csv(legs: &[Leg]) -> String`; `pub const TEMPLATE: &str` = header + one example row (`2025-01-10,JL5,Japan Airlines,JFK,HND,Boeing 777-300ER,flown,Tokyo 2025`); `pub fn validate_leg(l: &mut Leg) -> Result<(), String>` (shared with the form).

Validation: header must contain the 8 columns (any order, case-insensitive, `trip` optional); strip BOM; CRLF ok; skip fully blank lines; date `YYYY-MM-DD` (also accept `YYYY/MM/DD`, normalise) and a real calendar date; flight and airline non-empty, ≤ 40 chars; from/to upper-cased and known to `lookup`, from ≠ to; status `flown`|`upcoming` (blank = flown); every field trimmed, ≤ 80 chars. Max 5000 rows. Collect all errors; return none of the legs if any error.

- [ ] **Step 1: Failing tests:** `template_parses`; `bom_crlf_blank_lines_ok`; `lowercase_codes_uppercased`; `slash_date_normalised`; `bad_date_reports_row` (`2025-02-30` on data row 3 -> RowError{row:3}); `unknown_airport_named_in_msg` (msg contains `"QQQ"`); `same_from_to_rejected`; `all_errors_collected` (2 bad rows -> 2 errors); `export_roundtrip` (parse(to_csv(x)) == x ignoring id); `quotes_and_commas_roundtrip` (airline `Air "X", Ltd`).
- [ ] **Step 2:** Run: FAIL. Implement with the `csv` crate. Run: PASS.
- [ ] **Step 3:** Commit `feat(tomotravel): CSV import/export with validation`.

### Task 4: Database

**Files:**
- Create: `tomotravel/src/db.rs`, `tomotravel/src/token.rs`; Test: inline, using `Db::open(":memory:")`.

**Interfaces:**
- Produces:
  - `token::new() -> (String /*plain*/, String /*sha256 hex*/)`; `token::hash(&str) -> String`.
  - `Db::open(path: &str) -> Result<Db>`; migrations via `PRAGMA user_version`; WAL on; `Db` is `Clone` over `Arc<Mutex<Connection>>`.
  - Users: `create_invite(label: &str, kind: InviteKind /*Invite|Reset{user_id}*/) -> String /*plain token*/`; `redeem_invite(token, username, password_hash) -> Result<i64 /*user_id*/, RedeemError>` (Invite creates the user; Reset sets the password and deletes that user's sessions); `user_by_name(&str) -> Option<User{id, username, pw_hash, disabled}>`; `list_users() -> Vec<UserRow{username, legs, created, disabled}>`; `set_disabled(username, bool)`; `delete_user(username)` (cascades legs, sessions, shares, cached data).
  - Sessions: `create_session(user_id) -> String`; `session_user(token) -> Option<i64>` (not expired, user not disabled); `delete_session(token)`.
  - Legs: `legs(user_id) -> Vec<Leg>`; `add_leg(user_id, &Leg) -> i64`; `update_leg(user_id, &Leg) -> bool` (false if not theirs); `delete_leg(user_id, id) -> bool`; `import(user_id, legs, mode: ImportMode /*Add|Replace*/) -> (added, skipped)` in one transaction, Add skips rows equal on (date, flight, from, to).
  - Cache: every leg write calls `build::build_data` and stores JSON in `data_cache(user_id, json)`; `data_json(user_id) -> String`.
  - Shares: `share_create(user_id) -> String` (replaces any existing); `share_delete(user_id)`; `share_user(token) -> Option<i64>`; `has_share(user_id) -> bool`.
  - Login throttle: `record_failure(key: &str)`, `failures_since(key, minutes: i64) -> u32`, `clear_failures(key)`.
  Usernames: `^[a-z0-9_]{3,24}$`, unique.

- [ ] **Step 1: Failing tests:** `invite_single_use`; `invite_expires_after_14_days` (inject `now`: all time-dependent fns take `now: OffsetDateTime` internally via `Db::with_clock` for tests); `reset_kills_sessions`; `session_expires_after_30_days`; `disabled_user_session_invalid`; `update_other_users_leg_false`; `import_add_skips_duplicates`; `import_replace_replaces`; `share_regenerate_kills_old`; `delete_user_cascades`; `tokens_stored_hashed` (raw token string not found in any table).
- [ ] **Step 2:** Run: FAIL. Implement. Run: PASS.
- [ ] **Step 3:** Commit `feat(tomotravel): SQLite store`.

### Task 5: Admin CLI

**Files:**
- Modify: `tomotravel/src/main.rs` (clap). Create: `tomotravel/src/cli.rs`.

**Interfaces:**
- Consumes: `Db`.
- Produces subcommands (all take `--db <path>`, default `/var/lib/tomotravel/tomotravel.db`, and `--base-url`, default `https://tomotravel.maxwellanavian.com`): `serve [--listen 127.0.0.1:8730] [--shell <path>]`, `invite <label>` (prints `<base>/invite/<token>`), `reset <username>` (prints `<base>/invite/<token>`), `list`, `disable <username>`, `enable <username>`, `delete <username> --yes`.

- [ ] **Step 1: Failing test** (`tests/cli.rs`, `assert_cmd`): `invite` on a temp DB prints one line matching `^https://tomotravel\.maxwellanavian\.com/invite/[A-Za-z0-9_-]{43}$`; `delete` without `--yes` exits non-zero and deletes nothing.
- [ ] **Step 2:** Run: FAIL. Implement. Run: PASS.
- [ ] **Step 3:** Commit `feat(tomotravel): admin CLI`.

### Task 6: Web app

**Files:**
- Create: `tomotravel/src/web/mod.rs` (router, middleware), `web/auth.rs` (invite, login, logout), `web/data.rs` (My data, CSV, legs CRUD), `web/share.rs`, `web/page.rs` (shell + header injection), `tomotravel/templates/{base,login,invite,data,share,notfound}.html`, `tomotravel/static/forms.css`
- Test: `tomotravel/tests/web.rs` (drive the router with `tower::ServiceExt::oneshot`, in-memory DB, a tiny fake shell `<html><body><!--TT_HEADER--></body></html>`)

**Interfaces:**
- Consumes: `Db`, `csvio`, `build`.
- Produces routes (all others 404):

| Route | Who | Does |
|-|-|-|
| `GET /` | anyone | no session -> login page; session + 0 legs -> 303 `/data`; else shell with header |
| `GET /data.json` | session | `data_json` (`Cache-Control: no-store`) |
| `GET /invite/{t}` `POST /invite/{t}` | token holder | set username+password (Reset: password only) -> session -> 303 `/` |
| `POST /login` `POST /logout` | | throttle: 5 fails / 15 min per username and per IP (`X-Forwarded-For` last hop from Apache) |
| `GET /data` | session | legs table + add form + import + export links; 0 legs shows "Add your first flight" |
| `POST /legs`, `POST /legs/{id}`, `POST /legs/{id}/delete` | session | form CRUD via `validate_leg`, 303 `/data` |
| `GET /data/template.csv`, `GET /data/export.csv` | session | `TEMPLATE` / `to_csv` |
| `POST /data/import` | session | multipart file + mode; errors listed with row numbers, nothing written |
| `GET /share` `POST /share` `POST /share/delete` | session | show/regenerate/turn off; shows full URL |
| `GET /s/{t}/` `GET /s/{t}/data.json` | token | shell **without** header; data of share owner |
| `GET /robots.txt`, `GET /static/forms.css` | anyone | |

Header bar: replace `<!--TT_HEADER-->` (Task 7 adds it to the shell) with links My data · Share · Log out (logout is a POST form). Middleware: `X-Robots-Tag` on all; `Referrer-Policy: no-referrer` (keeps share tokens out of Referer); reject POST whose `Origin` is not the base URL -> 404. Forms CSS matches `dev/flights/app.css` colours.

- [ ] **Step 1: Failing tests:** `no_session_root_is_login`; `unknown_path_404`; `data_json_without_session_404`; `bad_share_token_404_same_body_as_unknown`; `share_view_has_no_header_and_owner_data`; `share_cannot_post` (POST `/legs` with only a share link -> 404); `share_path_traversal_404` (`/s/<t>/../data`); `revoked_share_404`; `new_user_root_redirects_to_data` and `/data` contains "Add your first flight"; `invite_flow_logs_in`; `login_throttled_after_5_failures` (6th with correct password still fails); `cross_origin_post_404`; `import_errors_write_nothing`; `xss_escaped` (airline `<script>x</script>` appears escaped in `/data`, raw nowhere); `robots_and_noindex_headers`.
- [ ] **Step 2:** Run: FAIL. Implement. Run: PASS.
- [ ] **Step 3:** Commit `feat(tomotravel): web app`.

### Task 7: Public page shell from build.py

**Files:**
- Modify: `dev/flights/build.py` (`__main__` and `build_page`), `dev/flights/template.html` (add `<!--TT_HEADER-->` right after `<body>`; harmless comment for Max's site)
- Test: `dev/flights/tests/test_public_shell.py`

**Interfaces:**
- Produces: `python3 dev/flights/build.py --public OUT.html` writes a shell built with `baked=False` (empty `SPRITE_CACHE`) and liveries from public `liveries.json` only. Does not read or write `flights/`, `data.json`, or any git-ignored data file. `build_page(baked=True, private_liveries=True)`.

- [ ] **Step 1: Failing test:** shell contains `<!--TT_HEADER-->` and `window.SPRITE_CACHE={}`; contains no key that exists only in `liveries.private.json` (read it if present); contains no IATA code pair found in private `flights.csv` as a string `"XXX-YYY"` (skip if file absent).
- [ ] **Step 2:** Run: FAIL. Implement. Run: PASS. Also run existing `dev/flights/tests` on the PC to confirm Max's page is unchanged.
- [ ] **Step 3:** Check `app.js` with an empty `legs` array (Playwright on PC, fixture with `legs: []`): no exception in console. If one is thrown, add the smallest guard. (Users with 0 legs are redirected, but a user who deletes every leg mid-session can still hit the page.)
- [ ] **Step 4:** Commit `feat(flights): --public shell for tomotravel`.

### Task 8: Deploy

**Files:**
- Create: `tomotravel/deploy/tomotravel.service`, `tomotravel/deploy/tomotravel.conf` (Apache vhost), `tomotravel/deploy/backup.sh` + cron line, `tomotravel/deploy/deploy.sh` (runs on home box; builds on PC; ships via PC like `~/work/flight-dashboard/deploy.sh`)

- [ ] **Step 1:** Record `free -m` on Lightsail before install (baseline for later monitoring).
- [ ] **Step 2:** DNS: `ssh pc 'aws lightsail create-domain-entry --domain-name maxwellanavian.com --domain-entry name=tomotravel.maxwellanavian.com,type=A,target=<instance IP>'`. Check: `dig +short tomotravel.maxwellanavian.com` returns the IP.
- [ ] **Step 3:** Server setup over `ssh pc 'ssh lightsail ...'`: user `tomotravel` (no login shell), `/var/lib/tomotravel` (0700), `/opt/tomotravel/{tomotravel,shell.html}`, systemd unit (`NoNewPrivileges`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/tomotravel`, `MemoryMax=128M`), `a2enmod proxy proxy_http headers`, vhost proxying to `127.0.0.1:8730`, `certbot --apache -d tomotravel.maxwellanavian.com`, HSTS. Backup: nightly `sqlite3 .backup` to `/var/backups/tomotravel/`, keep 14.
- [ ] **Step 4:** `deploy.sh`: build shell (`build.py --public`), push source to PC, `cargo build --release --target x86_64-unknown-linux-musl`, scp binary + shell to Lightsail, `systemctl restart tomotravel`, then smoke checks below. Exit non-zero on any failed check.
- [ ] **Step 5: Verify:** `curl -sI https://tomotravel.maxwellanavian.com/` -> 200 with `x-robots-tag: noindex`; `/data.json` -> 404; `/s/notatoken/` -> 404; `travel.maxwellanavian.com` still 401/200 as before; `systemctl is-active tomotravel` = active; `free -m` noted.
- [ ] **Step 6:** End-to-end on the PC with Playwright: `tomotravel invite test` -> open link -> create `e2e_test` -> import `tests/fixtures/legs.csv` -> `/` shows globe with 12 legs, no console errors -> create share link -> open in a fresh context: page loads, no header -> turn off -> 404. Then `tomotravel delete e2e_test --yes`.
- [ ] **Step 7:** Tracking: add to the end of `~/work/flight-dashboard/deploy.sh` (private, not in git): `[ -x /home/dev/work/PersonalWebsite/tomotravel/deploy/deploy.sh ] && /home/dev/work/PersonalWebsite/tomotravel/deploy/deploy.sh --shell-only`. `--shell-only` rebuilds `build.py --public`, ships `shell.html`, restarts nothing (app reads the file per request). Verify: run Max's deploy once; tomotravel shell mtime updates; both sites pass their checks.
- [ ] **Step 8:** Add a parity guard to `dev/flights/tests/test_public_shell.py`: run `tomotravel/tools/expected_from_python.py` and diff against `tomotravel/tests/fixtures/expected.json` so a `build_data()` format change fails Max's own test run.
- [ ] **Step 9:** Commit `feat(tomotravel): deploy`. Ask Max before pushing.
