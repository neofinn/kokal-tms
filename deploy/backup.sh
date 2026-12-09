#!/usr/bin/env bash
# Copies the TMS database and uploaded files out of Docker into /var/backups/kokal-tms (keeps 14 days).
# install.sh schedules it nightly; run it by hand any time:  sudo kokal-tms-backup
set -euo pipefail
DIR="${KOKAL_TMS_DIR:-$(cd "$(dirname "$0")" && pwd)}"
OUT=/var/backups/kokal-tms
DEST="$OUT/tms-$(date +%F-%H%M)"
mkdir -p "$DEST"
cd "$DIR"
# A consistent snapshot of the database while the TMS keeps running (SQLite VACUUM INTO).
docker compose exec -T tms node --disable-warning=ExperimentalWarning -e "
const fs = require('node:fs');
fs.rmSync('/app/data/.snapshot', { recursive: true, force: true });
fs.mkdirSync('/app/data/.snapshot');
new (require('node:sqlite').DatabaseSync)('/app/data/tms.sqlite').exec(\"VACUUM INTO '/app/data/.snapshot/tms.sqlite'\");
for (const f of ['.secret', '.setup-code']) if (fs.existsSync('/app/data/' + f)) fs.copyFileSync('/app/data/' + f, '/app/data/.snapshot/' + f);
if (fs.existsSync('/app/data/files')) fs.cpSync('/app/data/files', '/app/data/.snapshot/files', { recursive: true });
" </dev/null
docker compose cp tms:/app/data/.snapshot/. "$DEST/" </dev/null
docker compose exec -T tms rm -rf /app/data/.snapshot </dev/null
cp "$DIR/.env" "$DEST/env"
chmod -R go-rwx "$DEST"
find "$OUT" -maxdepth 1 -name 'tms-*' -mtime +14 -exec rm -rf {} +
echo "Backup saved: $DEST"
