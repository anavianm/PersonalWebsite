#!/bin/bash
# Deploy tomotravel from the home box. Builds the binary on the PC, ships via the PC (which holds the Lightsail key).
#   deploy.sh [--src CHECKOUT] [--shell-src CHECKOUT] [--shell-only] [--dry-run]
#     full (default): build shell + binary, ship both, restart, smoke checks
#     --shell-only  : rebuild + ship shell.html only (the app re-reads it when its mtime or size changes: no restart)
#     --dry-run     : print the commands instead of running them
#   --src       : checkout whose tomotravel/ is built into the binary (default: main checkout)
#   --shell-src : checkout whose dev/flights builds the shell (default: main checkout, the production page source).
#                 Until the tomotravel branch is merged the main checkout has no `build.py --public`: pass
#                 --shell-src /home/dev/work/PersonalWebsite-tomotravel (deploy.sh aborts otherwise).
set -euo pipefail

SRC=/home/dev/work/PersonalWebsite
SHELL_SRC=/home/dev/work/PersonalWebsite
SHELL_ONLY=0
DRY=0
while [ $# -gt 0 ]; do
  case $1 in
    --src) SRC=${2:?--src needs a path}; shift 2 ;;
    --shell-src) SHELL_SRC=${2:?--shell-src needs a path}; shift 2 ;;
    --shell-only) SHELL_ONLY=1; shift ;;
    --dry-run) DRY=1; shift ;;
    *) echo "usage: $0 [--src CHECKOUT] [--shell-src CHECKOUT] [--shell-only] [--dry-run]" >&2; exit 2 ;;
  esac
done

U=https://tomotravel.maxwellanavian.com
WIN='C:\Users\asimo\Downloads\travel'   # PC-side staging dir, Windows form
WINF=C:/Users/asimo/Downloads/travel    # same, scp form
WSLD=/mnt/c/Users/asimo/Downloads/travel
TMP=$(mktemp -d)
LSD=""   # Lightsail staging dir: a fresh `mktemp -d` (0700, random name), made on first ship, removed on exit
cleanup() {
  rm -rf "$TMP"
  if [ -n "$LSD" ] && [ $DRY = 0 ]; then ssh pc "ssh lightsail \"rm -rf $LSD\"" || echo "WARNING: could not remove $LSD on Lightsail" >&2; fi
}
trap cleanup EXIT

# run a command (or just print it under --dry-run)
run() { if [ $DRY = 1 ]; then echo "+ $*"; else "$@"; fi; }
# run a command on Lightsail through the PC; no double quotes and no $ in $1 (PowerShell hop)
ls_run() { run ssh pc "ssh lightsail \"$1\""; }

# make the Lightsail staging dir once (no fixed /tmp names: another local user could pre-create or swap them)
stage_dir() {
  [ -n "$LSD" ] && return 0
  if [ $DRY = 1 ]; then echo "+ ssh pc 'ssh lightsail \"mktemp -d\"'"; LSD=/tmp/tmp.DRYRUN; return 0; fi
  LSD=$(ssh pc 'ssh lightsail "mktemp -d"' | tr -d '\r')
  [[ $LSD =~ ^/tmp/tmp\.[A-Za-z0-9]+$ ]] || { echo "ABORT: bad staging dir from Lightsail mktemp: '$LSD'" >&2; LSD=""; exit 1; }
}

ship() { # ship <staged-file-name> ...: PC staging dir -> Lightsail $LSD/
  local f args=""
  stage_dir
  for f in "$@"; do args="$args $WIN\\$f"; done
  run ssh pc "scp -q$args lightsail:$LSD/"
}

# ---- shell ----
# A build.py without --public treats the flag as unknown and does a NORMAL build, overwriting the checkout's
# flights/index.html and data.json. Never run it unless the --public handling is there (checked even in dry-run).
if ! grep -qF 'sys.argv[1:2] == ["--public"]' "$SHELL_SRC/dev/flights/build.py"; then
  echo "ABORT: $SHELL_SRC/dev/flights/build.py has no --public build (branch not merged there?)." >&2
  echo "       Use --shell-src /home/dev/work/PersonalWebsite-tomotravel until the tomotravel branch is merged." >&2
  exit 1
fi
echo "== build shell"
run bash -c "cd '$SHELL_SRC' && python3 dev/flights/build.py --public '$TMP/shell.html'"
# gate: only a real public shell is shipped
if [ $DRY = 1 ]; then
  echo "+ (gate: shell.html exists, has window.SPRITE_CACHE={}; and exactly one <!--TT_HEADER-->)"
  echo "+ python3 $SHELL_SRC/dev/flights/tests/test_public_shell.py"
else
  [ -s "$TMP/shell.html" ] || { echo "ABORT: shell.html was not built" >&2; exit 1; }
  grep -qF 'window.SPRITE_CACHE={};' "$TMP/shell.html" || { echo "ABORT: shell.html has baked sprites (not a --public build)" >&2; exit 1; }
  n=$(grep -oF '<!--TT_HEADER-->' "$TMP/shell.html" | wc -l)
  [ "$n" = 1 ] || { echo "ABORT: shell.html has $n <!--TT_HEADER--> markers, want 1" >&2; exit 1; }
  python3 "$SHELL_SRC/dev/flights/tests/test_public_shell.py" || { echo "ABORT: test_public_shell.py failed" >&2; exit 1; }
fi
run scp -q "$TMP/shell.html" "pc:$WINF/shell.html"
ship shell.html
ls_run "sudo install -m 644 $LSD/shell.html /opt/tomotravel/shell.html"

if [ $SHELL_ONLY = 0 ]; then
  # ---- binary (built on the PC, never here) ----
  echo "== build binary on PC"
  run tar -C "$SRC" --exclude=tomotravel/target --exclude='*.db' --exclude='*.db-wal' --exclude='*.db-shm' -czf "$TMP/tt.tgz" tomotravel
  run scp -q "$TMP/tt.tgz" "pc:$WINF/tt.tgz"
  run pcsh "rm -rf /root/tt-deploy && mkdir -p /root/tt-deploy && tar -xzmf $WSLD/tt.tgz -C /root/tt-deploy"
  run pcsh '. ~/.cargo/env && cd /root/tt-deploy/tomotravel && cargo build --release --locked --target x86_64-unknown-linux-musl'
  run pcsh "cp /root/tt-deploy/tomotravel/target/x86_64-unknown-linux-musl/release/tomotravel $WSLD/tomotravel"
  ship tomotravel
  # install under a new name then mv: replacing a running binary in place fails with 'text file busy'
  # keep the previous binary for rollback (ignore failure on the very first deploy)
  ls_run 'sudo cp -p /opt/tomotravel/tomotravel /opt/tomotravel/tomotravel.prev || true'
  ls_run "sudo install -m 755 $LSD/tomotravel /opt/tomotravel/tomotravel.new && sudo mv /opt/tomotravel/tomotravel.new /opt/tomotravel/tomotravel && sudo systemctl restart tomotravel"
  run sleep 2
fi

# ---- smoke checks ----
if [ $DRY = 1 ]; then
  echo "== smoke checks (not run in dry-run)"
  for p in / /data.json /s/notatoken/; do echo "+ curl -s -o /dev/null -w %{http_code} $U$p"; done
  echo "+ curl -sI $U/ | grep -i '^x-robots-tag: noindex'"
  echo "+ curl -s -o /dev/null -w %{http_code} https://travel.maxwellanavian.com/   (expect 401; WARNING only, never a rollback)"
  [ $SHELL_ONLY = 1 ] || echo "+ (on failure: restore tomotravel.prev and restart, exit 1)"
  [ $SHELL_ONLY = 1 ] || echo "+ ssh pc 'ssh lightsail \"systemctl is-active tomotravel; free -m\"'"
  exit 0
fi

echo "== smoke checks"
fail=0
check() { # check <name> <got> <want>
  if [ "$2" = "$3" ]; then echo "ok   $1: $2"; else echo "FAIL $1: got $2, want $3"; fail=1; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$1"; }
check "/" "$(code $U/)" 200
check "/data.json" "$(code $U/data.json)" 404
check "/s/notatoken/" "$(code $U/s/notatoken/)" 404
if curl -sI --max-time 15 $U/ | tr -d '\r' | grep -qi '^x-robots-tag: noindex'; then echo "ok   x-robots-tag: noindex"; else echo "FAIL x-robots-tag missing"; fail=1; fi
# Max's own page is not ours to roll back for: a wrong answer there is a warning, never a failure
tc=$(code https://travel.maxwellanavian.com/ || true)  # curl exits non-zero on no answer; set -e must not stop here
if [ "$tc" = 401 ]; then echo "ok   travel.maxwellanavian.com (no auth): 401"
else echo "WARNING travel.maxwellanavian.com (no auth): got $tc, want 401 (not tomotravel; no rollback)" >&2; fi
if [ $SHELL_ONLY = 0 ]; then
  st=$(ssh pc 'ssh lightsail "systemctl is-active tomotravel"' || true)
  check "systemctl is-active tomotravel" "$st" active
  ssh pc 'ssh lightsail "free -m"' || true
fi
if [ $fail = 0 ]; then echo "tomotravel deployed OK"; exit 0; fi
if [ $SHELL_ONLY = 1 ]; then
  # called from Max's flights deploy, which already succeeded: warn loudly, do not fail it
  echo "WARNING: tomotravel smoke checks FAILED (shell-only; not failing the caller). Investigate." >&2
  exit 0
fi
echo "SMOKE CHECKS FAILED: rolling back to the previous binary" >&2
ssh pc 'ssh lightsail "test -f /opt/tomotravel/tomotravel.prev && sudo cp -p /opt/tomotravel/tomotravel.prev /opt/tomotravel/tomotravel.new && sudo mv /opt/tomotravel/tomotravel.new /opt/tomotravel/tomotravel && sudo systemctl restart tomotravel"' \
  && echo "rolled back" || echo "rollback not possible (no previous binary?)" >&2
exit 1
