#!/bin/bash
# One-time server setup, idempotent. Run ON the Lightsail box as root, from a directory holding
# tomotravel.service, tomotravel.conf, tomotravel.cron, backup.sh (default: this script's directory):
#   sudo bash setup.sh [DIR]
# Does not start the service (no binary yet) and does not run certbot; see README.md.
set -euo pipefail
SRC=${1:-$(cd "$(dirname "$0")" && pwd)}

id tomotravel >/dev/null 2>&1 || useradd --system --home-dir /var/lib/tomotravel --no-create-home --shell /usr/sbin/nologin tomotravel
install -d -m 0700 -o tomotravel -g tomotravel /var/lib/tomotravel
install -d -m 0755 -o root -g root /opt/tomotravel
install -d -m 0750 -o tomotravel -g tomotravel /var/backups/tomotravel

install -m 0755 -o root -g root "$SRC/backup.sh" /opt/tomotravel/backup.sh
install -m 0644 -o root -g root "$SRC/tomotravel.service" /etc/systemd/system/tomotravel.service
install -m 0644 -o root -g root "$SRC/tomotravel.cron" /etc/cron.d/tomotravel

# Vhost: install only if absent. Once certbot has edited it (https RewriteRule) a re-run must not clobber it.
VH=/etc/apache2/sites-available/tomotravel.conf
if [ ! -e "$VH" ]; then
  install -m 0644 -o root -g root "$SRC/tomotravel.conf" "$VH"
elif ! cmp -s "$SRC/tomotravel.conf" "$VH"; then
  echo "WARNING: $VH differs from the repo copy; left untouched (certbot edits it). Diff (installed -> repo):" >&2
  diff -u "$VH" "$SRC/tomotravel.conf" >&2 || true
fi

# Enable modules/site, then test the config WITH the new site before any reload; roll back only what this run enabled.
new_mods=()
for m in proxy proxy_http headers setenvif; do
  a2query -m "$m" >/dev/null 2>&1 || { a2enmod "$m" >/dev/null; new_mods+=("$m"); }
done
new_site=0
a2query -s tomotravel >/dev/null 2>&1 || { a2ensite tomotravel >/dev/null; new_site=1; }
if ! apache2ctl configtest; then
  [ $new_site = 1 ] && a2dissite tomotravel >/dev/null
  for m in "${new_mods[@]}"; do a2dismod "$m" >/dev/null; done
  echo "FAIL: apache2ctl configtest failed; tomotravel site and newly enabled modules rolled back, Apache not reloaded" >&2
  exit 1
fi
systemctl daemon-reload
systemctl enable tomotravel >/dev/null
systemctl reload apache2
echo "setup done. Next: ship binary + shell (deploy.sh), then certbot."
