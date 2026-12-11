#!/bin/bash
# Weekly off-box backup (runs on the home box, from its crontab; see README step 9).
# Copies the newest /var/backups/tomotravel/tomotravel-DATE.db from Lightsail to the PC at
# C:\Users\asimo\Backups\tomotravel\ through the PC (which holds the Lightsail key), keeps the newest 8 there.
# The PC must already be on: this never wakes it (exit 1 with a message instead).
set -euo pipefail

WIN='C:\Users\asimo\Backups\tomotravel'
WSL=/mnt/c/Users/asimo/Backups/tomotravel
KEEP=8
say() { echo "$(date '+%F %T') $*"; }

if ! ssh -o ConnectTimeout=10 -o BatchMode=yes pc exit 0 >/dev/null 2>&1; then
  say "FAIL: PC is off or unreachable; not waking it. tomotravel backup not pulled this week." >&2
  exit 1
fi

# backups dir is 0750 tomotravel: list and read with sudo. No $ in these commands (PowerShell hop).
name=$(ssh pc 'ssh lightsail "sudo ls -1 /var/backups/tomotravel"' | tr -d '\r' | grep -E '^tomotravel-[0-9]{4}-[0-9]{2}-[0-9]{2}\.db$' | sort | tail -n 1 || true)
if [ -z "$name" ]; then
  say "FAIL: no tomotravel-DATE.db in /var/backups/tomotravel on Lightsail" >&2
  exit 1
fi
size=$(ssh pc "ssh lightsail \"sudo stat -c %s /var/backups/tomotravel/$name\"" | tr -d '\r')

pcsh "mkdir -p $WSL"
# stage a copy the login user can read in a fresh private dir (mktemp -d: 0700, random name; never a fixed
# /tmp path), fetch it from the Windows side, remove the dir either way
D=$(ssh pc 'ssh lightsail "mktemp -d"' | tr -d '\r')
if ! [[ $D =~ ^/tmp/tmp\.[A-Za-z0-9]+$ ]]; then say "FAIL: bad staging dir from Lightsail mktemp: '$D'" >&2; exit 1; fi
trap 'ssh pc "ssh lightsail \"rm -rf $D\"" || true' EXIT
ssh pc "ssh lightsail \"umask 077; sudo cat /var/backups/tomotravel/$name > $D/$name\""
rc=0
ssh pc "scp -q lightsail:$D/$name $WIN\\$name" || rc=$?
if [ $rc != 0 ]; then say "FAIL: scp from Lightsail to the PC failed ($rc)" >&2; exit 1; fi

got=$(pcsh "stat -c %s $WSL/$name" | tr -d '\r')
if [ "$got" != "$size" ]; then
  say "FAIL: copied $name is $got bytes, Lightsail has $size" >&2
  pcsh "rm -f $WSL/$name" || true
  exit 1
fi
# names sort by date; drop all but the newest $KEEP
pcsh "cd $WSL && ls -1 tomotravel-*.db | sort | head -n -$KEEP | xargs -r rm -f --"
say "ok: $name ($size bytes) -> $WIN; kept newest $KEEP"
