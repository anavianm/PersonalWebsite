#!/bin/bash
# Deploy tomotravel from the home box. Builds the binary on the PC, ships via the PC (which holds the Lightsail key).
#   deploy.sh [--src CHECKOUT] [--shell-only] [--dry-run]
#     full (default): build shell + binary, ship both, restart, smoke checks
#     --shell-only  : rebuild + ship shell.html only (the app reads it per request: no restart)
#     --dry-run     : print the commands instead of running them
# CHECKOUT defaults to Max's main checkout (production source of truth: the --public shell is built from it).
set -euo pipefail

SRC=/home/dev/work/PersonalWebsite
SHELL_ONLY=0
DRY=0
while [ $# -gt 0 ]; do
  case $1 in
    --src) SRC=${2:?--src needs a path}; shift 2 ;;
    --shell-only) SHELL_ONLY=1; shift ;;
    --dry-run) DRY=1; shift ;;
    *) echo "usage: $0 [--src CHECKOUT] [--shell-only] [--dry-run]" >&2; exit 2 ;;
  esac
done

U=https://tomotravel.maxwellanavian.com
WIN='C:\Users\asimo\Downloads\travel'   # PC-side staging dir, Windows form
WINF=C:/Users/asimo/Downloads/travel    # same, scp form
WSLD=/mnt/c/Users/asimo/Downloads/travel
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# run a command (or just print it under --dry-run)
run() { if [ $DRY = 1 ]; then echo "+ $*"; else "$@"; fi; }
# run a command on Lightsail through the PC; no double quotes in $1
ls_run() { run ssh pc "ssh lightsail \"$1\""; }

ship() { # ship <staged-file-name> ...: PC staging dir -> Lightsail /tmp/tomotravel/
  local f args=""
  for f in "$@"; do args="$args $WIN\\$f"; done
  ls_run 'mkdir -p /tmp/tomotravel'
  run ssh pc "scp -q$args lightsail:/tmp/tomotravel/"
}

# ---- shell ----
echo "== build shell"
run bash -c "cd '$SRC' && python3 dev/flights/build.py --public '$TMP/shell.html'"
run scp -q "$TMP/shell.html" "pc:$WINF/shell.html"
ship shell.html
ls_run 'sudo install -m 644 /tmp/tomotravel/shell.html /opt/tomotravel/shell.html'

if [ $SHELL_ONLY = 0 ]; then
  # ---- binary (built on the PC, never here) ----
  echo "== build binary on PC"
  run tar -C "$SRC" --exclude=tomotravel/target --exclude='*.db' -czf "$TMP/tt.tgz" tomotravel
  run scp -q "$TMP/tt.tgz" "pc:$WINF/tt.tgz"
  run pcsh "rm -rf /root/tt-deploy && mkdir -p /root/tt-deploy && tar -xzmf $WSLD/tt.tgz -C /root/tt-deploy"
  run pcsh '. ~/.cargo/env && cd /root/tt-deploy/tomotravel && cargo build --release --target x86_64-unknown-linux-musl'
  run pcsh "cp /root/tt-deploy/tomotravel/target/x86_64-unknown-linux-musl/release/tomotravel $WSLD/tomotravel"
  ship tomotravel
  # install under a new name then mv: replacing a running binary in place fails with 'text file busy'
  ls_run 'sudo install -m 755 /tmp/tomotravel/tomotravel /opt/tomotravel/tomotravel.new && sudo mv /opt/tomotravel/tomotravel.new /opt/tomotravel/tomotravel && sudo systemctl restart tomotravel'
  run sleep 2
fi

# ---- smoke checks ----
if [ $DRY = 1 ]; then
  echo "== smoke checks (not run in dry-run)"
  for p in / /data.json /s/notatoken/; do echo "+ curl -s -o /dev/null -w %{http_code} $U$p"; done
  echo "+ curl -sI $U/ | grep -i '^x-robots-tag: noindex'"
  echo "+ curl -s -o /dev/null -w %{http_code} https://travel.maxwellanavian.com/   (expect 401)"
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
check "travel.maxwellanavian.com (no auth)" "$(code https://travel.maxwellanavian.com/)" 401
if [ $SHELL_ONLY = 0 ]; then
  st=$(ssh pc 'ssh lightsail "systemctl is-active tomotravel"' || true)
  check "systemctl is-active tomotravel" "$st" active
  ssh pc 'ssh lightsail "free -m"'
fi
[ $fail = 0 ] && echo "tomotravel deployed OK" || { echo "SMOKE CHECKS FAILED"; exit 1; }
