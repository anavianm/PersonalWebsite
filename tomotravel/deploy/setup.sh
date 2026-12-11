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
install -m 0644 -o root -g root "$SRC/tomotravel.conf" /etc/apache2/sites-available/tomotravel.conf

a2enmod proxy proxy_http headers >/dev/null
apache2ctl configtest
a2ensite tomotravel >/dev/null
systemctl daemon-reload
systemctl enable tomotravel >/dev/null
systemctl reload apache2
echo "setup done. Next: ship binary + shell (deploy.sh), then certbot."
