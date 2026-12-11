#!/bin/bash
# Nightly DB backup (run as the tomotravel user by cron). Keeps the newest 14.
# No sqlite3 on the server: the app's own `backup` subcommand uses the SQLite online-backup API.
set -euo pipefail
DIR=/var/backups/tomotravel
/opt/tomotravel/tomotravel backup "$DIR/tomotravel-$(date +%F).db"
cd "$DIR"
# names sort by date; drop all but the newest 14
ls -1 tomotravel-*.db | sort | head -n -14 | xargs -r rm -f --
