#!/usr/bin/env bash
# Installs or updates Kokal TMS on this server. Safe to run again.
#   sudo bash deploy/install.sh tms.yourcompany.com
# With Kokal CRM on this server (/opt/kokal-crm), the TMS sits behind the CRM's Caddy (HTTPS) and needs no
# new ports. Without it, the TMS runs its own Caddy on ports 80 and 443.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENV="$HERE/.env"
CRM="${KOKAL_CRM_DIR:-/opt/kokal-crm}"
ok() { echo "  ✓ $*"; }
warn() { echo "  ! $*"; }
die() { echo "  ✗ $*"; exit 1; }

[ "$(id -u)" = 0 ] || die "Run it as root: sudo bash $0 tms.yourcompany.com"
DOMAIN="${1:-$(grep -E '^DOMAIN=' "$ENV" 2>/dev/null | cut -d= -f2- || true)}"
DOMAIN="$(echo "$DOMAIN" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*##')"
[[ "$DOMAIN" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || die "Give the TMS address, e.g.: sudo bash $0 tms.yourcompany.com"
echo "Installing Kokal TMS at https://$DOMAIN"

# ---- 1. DNS must point here, or HTTPS can't be issued.
IP="$(curl -4 -fsS --max-time 10 https://api.ipify.org || true)"
DNS="$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)"
if [ -n "$IP" ] && [ "$DNS" != "$IP" ]; then
  warn "$DOMAIN points to ${DNS:-nothing}, not this server ($IP). Add an A record: $DOMAIN → $IP. HTTPS starts once it does."
else ok "$DOMAIN points to this server${IP:+ ($IP)}"; fi

# ---- 2. Docker
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  echo "Installing Docker…"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
ok "Docker $(docker --version | awk '{print $3}' | tr -d ,)"

# ---- 3. Settings and secrets (kept on every later run)
touch "$ENV"; chmod 600 "$ENV"
setv() { sed -i "/^$1=/d" "$ENV"; echo "$1=$2" >> "$ENV"; }
grep -qE '^APP_SECRET=.+' "$ENV" || setv APP_SECRET "$(openssl rand -hex 32)"
grep -qE '^SETUP_CODE=.+' "$ENV" || setv SETUP_CODE "$(openssl rand -hex 5 | tr a-f A-F)"
setv DOMAIN "$DOMAIN"
setv PUBLIC_URL "https://$DOMAIN"
[[ "${KOKAL_TMS_REF:-}" =~ ^[A-Za-z0-9._/-]+$ ]] && setv KOKAL_TMS_REF "$KOKAL_TMS_REF"
ok "Settings in $ENV"

# ---- 4. Start it
if [ -f "$CRM/deploy/docker-compose.yml" ]; then
  # Behind the CRM's Caddy. A CRM from before this feature is updated first, so its Caddy imports our site.
  if ! grep -q '^import /etc/caddy/sites/' "$CRM/deploy/Caddyfile"; then
    echo "Updating Kokal CRM so its HTTPS server can serve the TMS too (backup first, data kept)…"
    curl -fsSL "https://raw.githubusercontent.com/neofinn/kokal-crm/main/get.sh" | bash
    grep -q '^import /etc/caddy/sites/' "$CRM/deploy/Caddyfile" || die "The CRM update didn't add the site import. Merge the CRM's TMS-link change first, then run this again."
  fi
  setv COMPOSE_FILE docker-compose.with-crm.yml
  # An earlier installer ran under the CRM's project name ("deploy") and removed the CRM's containers. Take our old
  # container out of that project, then make sure the CRM (app and Caddy) is running. Its data is in volumes.
  docker ps -aq --filter label=com.docker.compose.project=deploy --filter label=com.docker.compose.service=tms \
    --filter "label=com.docker.compose.project.working_dir=$HERE" | xargs -r docker rm -f >/dev/null
  (cd "$CRM/deploy" && docker compose up -d) || die "Kokal CRM didn't start. See: cd $CRM/deploy && docker compose logs"
  ok "Kokal CRM is running"
  cd "$HERE" && docker compose up -d --build
  mkdir -p /etc/kokal/caddy-sites
  printf '%s {\n\tencode gzip\n\treverse_proxy kokal-tms:3100\n}\n' "$DOMAIN" > /etc/kokal/caddy-sites/tms.caddy
  (cd "$CRM/deploy" && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile </dev/null >/dev/null) \
    && ok "The CRM's HTTPS server now serves $DOMAIN" || die "Caddy didn't reload. See: cd $CRM/deploy && docker compose logs caddy"
else
  setv COMPOSE_FILE docker-compose.yml
  command -v ufw >/dev/null && ufw status | grep -q active && { ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; }
  cd "$HERE" && docker compose up -d --build
  ok "Running with its own HTTPS server on ports 80 and 443"
fi

for _ in $(seq 1 30); do
  if docker compose exec -T tms wget -qO- http://127.0.0.1:3100/api/brand </dev/null >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
[ "${READY:-}" = 1 ] && ok "The TMS is running" || warn "It is still starting. Check: cd $HERE && docker compose logs tms"

# ---- 5. Nightly backups
printf '#!/bin/sh\nKOKAL_TMS_DIR="%s" exec bash "%s/backup.sh" "$@"\n' "$HERE" "$HERE" > /usr/local/bin/kokal-tms-backup
chmod 755 /usr/local/bin/kokal-tms-backup
echo "45 2 * * * root /usr/local/bin/kokal-tms-backup >/var/log/kokal-tms-backup.log 2>&1" > /etc/cron.d/kokal-tms-backup
ok "Nightly backups to /var/backups/kokal-tms"

for _ in $(seq 1 20); do curl -fsS --max-time 5 "https://$DOMAIN/api/brand" >/dev/null 2>&1 && { HTTPS=1; break; }; sleep 3; done
[ "${HTTPS:-}" = 1 ] && ok "https://$DOMAIN answers" || warn "https://$DOMAIN doesn't answer yet. It's almost always DNS; Caddy retries on its own."

cat <<MSG

Kokal TMS is installed.
  Open:        https://$DOMAIN
  Setup code:  $(grep -E '^SETUP_CODE=' "$ENV" | cut -d= -f2-)   (create your company and first admin with it)
  Then:        Settings → Kokal CRM link → Make a link secret, and paste it in the CRM under Settings → TMS link.
  Update:      curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-tms/main/get.sh | sudo bash
  Logs:        cd $HERE && docker compose logs -f tms
MSG
