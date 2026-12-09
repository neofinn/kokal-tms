#!/usr/bin/env bash
# Downloads Kokal TMS to /opt/kokal-tms and runs its installer. Run it again (without the address) to update.
#   curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-tms/main/get.sh | sudo bash -s tms.yourcompany.com
set -euo pipefail
main() {
  DIR="${KOKAL_TMS_DIR:-/opt/kokal-tms}"
  REPO=neofinn/kokal-tms
  [ -z "${KOKAL_TMS_REF:-}" ] && [ -f "$DIR/deploy/.env" ] && KOKAL_TMS_REF="$(grep -E '^KOKAL_TMS_REF=' "$DIR/deploy/.env" | head -1 | cut -d= -f2- || true)"
  REF="${KOKAL_TMS_REF:-main}"
  [ "$(id -u)" = 0 ] || { echo "Run it as root: add sudo before bash"; exit 1; }
  command -v curl >/dev/null && command -v tar >/dev/null || { apt-get update -qq && apt-get install -y -qq curl tar >/dev/null; }
  echo "Downloading Kokal TMS ($REF) from github.com/$REPO…"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" | tar -xz -C "$TMP"
  NEW="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
  [ -f "$NEW/deploy/install.sh" ] || { echo "The download doesn't look like Kokal TMS. Check KOKAL_TMS_REF."; exit 1; }
  if [ -d "$DIR" ]; then
    echo "Updating the copy in $DIR (settings and data are kept)…"
    [ -f "$DIR/deploy/.env" ] && cp -p "$DIR/deploy/.env" "$TMP/.env.keep"
    [ -x /usr/local/bin/kokal-tms-backup ] && { /usr/local/bin/kokal-tms-backup </dev/null || echo "Backup failed; continuing."; }
    rm -rf "$DIR.old" && mv "$DIR" "$DIR.old"
  fi
  mkdir -p "$(dirname "$DIR")"
  mv "$NEW" "$DIR"
  [ -f "$TMP/.env.keep" ] && cp -p "$TMP/.env.keep" "$DIR/deploy/.env"
  rm -rf "$DIR.old"
  export KOKAL_TMS_REF="$REF"
  exec bash "$DIR/deploy/install.sh" "$@"
}
main "$@"
