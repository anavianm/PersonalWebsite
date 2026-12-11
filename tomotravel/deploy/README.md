# tomotravel go-live runbook

Nothing here has been run against the server yet. Run on the home box unless noted. `LS()` below means `ssh pc 'ssh lightsail "<cmd>"'` (the PC holds the Lightsail key; wake it first if `pcsh true` fails).

Files: `tomotravel.service` (systemd), `tomotravel.conf` (Apache HTTP vhost), `backup.sh` + `tomotravel.cron` (nightly DB backup), `pull-backup.sh` (weekly copy to the PC, home-box cron), `setup.sh` (one-time server setup, idempotent), `deploy.sh` (build + ship + smoke checks).

## 0. Prerequisites on the PC (once)
`pcsh '. ~/.cargo/env && rustup target add x86_64-unknown-linux-musl && dpkg -s musl-tools >/dev/null || apt-get install -y musl-tools'` (rusqlite builds bundled SQLite with a C compiler for the musl target).

## 1. Baseline memory
```
ssh pc 'ssh lightsail "free -m; uptime"'
```
Record the output (Lightsail nano, 512 MB).

## 2. DNS
```
ssh pc 'aws lightsail create-domain-entry --domain-name maxwellanavian.com --domain-entry name=tomotravel.maxwellanavian.com,type=A,target=<instance IP>'
dig +short tomotravel.maxwellanavian.com    # must print the IP (may take a few minutes)
```

## 3. Server setup (user, dirs, unit, vhost, cron, a2enmod)
```
D=/home/dev/work/PersonalWebsite/tomotravel/deploy
scp -q $D/tomotravel.service $D/tomotravel.conf $D/tomotravel.cron $D/backup.sh $D/setup.sh pc:C:/Users/asimo/Downloads/travel/
ssh pc 'ssh lightsail "mkdir -p /tmp/tt-setup"'
ssh pc 'scp -q C:\Users\asimo\Downloads\travel\tomotravel.service C:\Users\asimo\Downloads\travel\tomotravel.conf C:\Users\asimo\Downloads\travel\tomotravel.cron C:\Users\asimo\Downloads\travel\backup.sh C:\Users\asimo\Downloads\travel\setup.sh lightsail:/tmp/tt-setup/'
ssh pc 'ssh lightsail "sudo bash /tmp/tt-setup/setup.sh /tmp/tt-setup"'
```
`setup.sh` creates user `tomotravel` (nologin), `/var/lib/tomotravel` (0700), `/opt/tomotravel`, `/var/backups/tomotravel` (owned by tomotravel), installs the unit, `/etc/cron.d/tomotravel` and the vhost, runs `a2enmod proxy proxy_http headers`, `apache2ctl configtest`, `a2ensite`, reloads Apache. It does not start the service. Re-running is safe: the vhost is installed only if absent (an existing, differing `tomotravel.conf` is left alone with a printed diff, so certbot's edits survive), only modules/site this run enabled are rolled back, and Apache is reloaded only after a passing `apache2ctl configtest` that includes the new site; on failure nothing is reloaded.

## 4. First deploy (binary + shell), then start
The service cannot start until the binary exists:
```
/home/dev/work/PersonalWebsite/tomotravel/deploy/deploy.sh
```
Before this branch is merged into the main checkout, build BOTH from the worktree (the main checkout's `build.py` has no `--public` yet; deploy.sh aborts rather than run a normal build there, which would overwrite Max's `flights/index.html` and `data.json`):
```
/home/dev/work/PersonalWebsite-tomotravel/tomotravel/deploy/deploy.sh --src /home/dev/work/PersonalWebsite-tomotravel --shell-src /home/dev/work/PersonalWebsite-tomotravel
```
Once merged, the defaults (main checkout for both) are right. Every shell is gated before shipping: it must contain `window.SPRITE_CACHE={};` and exactly one `<!--TT_HEADER-->`, and `dev/flights/tests/test_public_shell.py` must pass (plain python, a few seconds on the home box). Full mode keeps `tomotravel.prev` and rolls back to it, exiting non-zero, if the smoke checks fail.
The full-mode smoke checks will FAIL on this first run (no TLS yet): expected. The service starts via the restart in deploy.sh; re-run `deploy.sh --shell-only` after step 5 to see all checks pass.
If the service did not start: `ssh pc 'ssh lightsail "sudo systemctl start tomotravel; systemctl status tomotravel --no-pager"'`.
Use `deploy.sh --dry-run` to preview every command.

## 5. TLS + HSTS
```
ssh pc 'ssh lightsail "sudo certbot --apache -d tomotravel.maxwellanavian.com"'
```
certbot writes `/etc/apache2/sites-available/tomotravel-le-ssl.conf` (copying the `Header always set Strict-Transport-Security` and `X-Robots-Tag` lines and the proxy directives) and adds the http->https RewriteRule to `tomotravel.conf`. HSTS only takes effect over TLS. Verify:
```
curl -sI https://tomotravel.maxwellanavian.com/ | grep -i -E 'strict-transport|x-robots'
ssh pc 'ssh lightsail "sudo grep -c Strict-Transport /etc/apache2/sites-available/tomotravel-le-ssl.conf"'   # 1
```

## 6. Verify (also run by deploy.sh)
- `curl -sI https://tomotravel.maxwellanavian.com/` -> 200, `x-robots-tag: noindex, nofollow`
- `/data.json` -> 404; `/s/notatoken/` -> 404
- `https://travel.maxwellanavian.com/` without auth -> still 401 (deploy.sh only WARNS here: it is Max's site, never a tomotravel rollback)
- `systemctl is-active tomotravel` -> active
- `free -m` again; compare with step 1.
- Backup: `ssh pc 'ssh lightsail "sudo -u tomotravel /opt/tomotravel/backup.sh; ls -l /var/backups/tomotravel"'` (needs the service to have created the DB first: the app creates it on start).

## 7. End-to-end on the PC (Playwright)
`tomotravel invite test` -> open link -> create `e2e_test` -> import `tests/fixtures/legs.csv` -> `/` shows globe with 12 legs, no console errors -> create share link -> open in a fresh context: loads, no header -> turn off -> 404. Then `tomotravel delete e2e_test --yes`. Admin commands on the server run as the DB owner:
`ssh pc 'ssh lightsail "sudo -u tomotravel /opt/tomotravel/tomotravel invite test"'`.

## 8. Track Max's flights deploy (private edit, not in git)
Append to the end of `~/work/flight-dashboard/deploy.sh` (after its checks; this edit is NOT done by the task):
```
[ -x /home/dev/work/PersonalWebsite/tomotravel/deploy/deploy.sh ] && { /home/dev/work/PersonalWebsite/tomotravel/deploy/deploy.sh --shell-only || echo "WARNING: tomotravel shell deploy failed"; }
```
The `|| echo` keeps a tomotravel shell build/scp failure (or the `--public` abort) from failing Max's flights deploy.
`--shell-only` rebuilds `build.py --public`, ships `shell.html`, restarts nothing (the app reads the file per request). Verify: run Max's deploy once; `ls -l /opt/tomotravel/shell.html` mtime on the server updates; both sites pass their checks. In `--shell-only` mode a failing tomotravel check prints a WARNING but exits 0, so the flights deploy is not reported as failed.

## 9. Weekly off-box backup to the PC (home-box crontab; not installed by the task)
`pull-backup.sh` copies the newest `/var/backups/tomotravel/*.db` from Lightsail to the PC at `C:\Users\asimo\Backups\tomotravel\` (via the PC, which holds the Lightsail key) and keeps the newest 8 there. If the PC is off it exits 1 with a message; it never wakes it. Home-box crontab line (`crontab -e` as `dev`), Sundays 20:23:
```
23 20 * * 0 /home/dev/work/PersonalWebsite/tomotravel/deploy/pull-backup.sh >> /home/dev/tomotravel-pull-backup.log 2>&1
```
Check now and then that `pull-backup.log` ends with `ok:`; run it by hand any time the PC is on.

## Day-to-day
- Shell only: `deploy.sh --shell-only`. Full: `deploy.sh`. Another checkout: `--src PATH`.
- Restore a backup: stop the service, `sudo -u tomotravel cp /var/backups/tomotravel/tomotravel-DATE.db /var/lib/tomotravel/tomotravel.db`, remove stale `tomotravel.db-wal`/`-shm`, start.
