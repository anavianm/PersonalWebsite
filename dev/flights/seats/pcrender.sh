#!/bin/bash
# pcrender.sh <json> <out.png> [only] [mine] [scale] [dark]: copy seats/ to the PC, render preview.html there, fetch the png.
# Each call uses its own folder on the PC, so several agents can render at once.
set -e
here=$(cd "$(dirname "$0")" && pwd)
cp "$here/../aircraft/aircraft.json" "$here/_aircraft.json"
id="r$$$RANDOM"
tar -C "$here" -czf "/tmp/$id.tgz" seatmap.js preview.html render.py _aircraft.json $(cd "$here" && ls *.json parts/*.json 2>/dev/null | grep -v '^_aircraft')
scp -q "/tmp/$id.tgz" "pc:C:/Users/asimo/$id.tgz"; rm -f "/tmp/$id.tgz"
pcsh "set -e; d=/root/seats-jobs/$id; mkdir -p \$d; tar -C \$d -xzf /mnt/c/Users/asimo/$id.tgz; rm /mnt/c/Users/asimo/$id.tgz; cd \$d && /root/pwenv/bin/python render.py \$d '$1' /mnt/c/Users/asimo/$id.png '$3' '$4' '$5' '$6'; rm -rf \$d"
scp -q "pc:C:/Users/asimo/$id.png" "$2"; ssh pc "Remove-Item C:\\Users\\asimo\\$id.png" >/dev/null 2>&1 || true
