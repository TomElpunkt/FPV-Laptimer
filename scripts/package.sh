#!/bin/bash
# Baut die beiden Download-Pakete:
#   dist/RaceTimer-Windows-<version>.zip  (Start-Timer.bat / .ps1, PowerShell-Server)
#   dist/RaceTimer-macOS-<version>.zip    (Start-Timer.command, Perl-Server)
# und dieselben Inhalte entpackt, zum direkten Kopieren (z. B. auf einen USB-Stick):
#   dist/RaceTimer-Windows/   dist/RaceTimer-macOS/
# Aufruf: scripts/package.sh [version]   (ohne Version: heutiges Datum)
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${1:-$(date +%Y-%m-%d)}"
OUT="$PWD/dist"
# Zusammenstellen in einem temporären Ordner: Laufwerke wie exFAT kennen keine
# Unix-Rechte und legen bei chmod "._"-Dateien an.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
export COPYFILE_DISABLE=1   # macOS: keine ._-Dateien in Kopien und ZIPs
rm -rf "$OUT"
mkdir -p "$OUT"

stage() {
  local name="$1"; shift
  local dir="$STAGE/$name"
  mkdir -p "$dir"
  # die Web-App, ohne macOS-Reste und ohne eigenes Community-Bild
  rsync -a --exclude '._*' --exclude '.DS_Store' --exclude 'assets/fpvsbg-avatar.png' web "$dir/"
  cp LICENSE.txt LIESMICH.txt README.md README.en.md "$dir/"
  for f in "$@"; do cp -R "$f" "$dir/"; done
  find "$dir" \( -name '._*' -o -name '.DS_Store' \) -delete
  find "$dir" -type d -exec chmod 755 {} +
  find "$dir" -type f -exec chmod 644 {} +
  find "$dir" \( -name '*.command' -o -name '*.pl' -o -name '*.sh' \) -exec chmod 755 {} +
  (cd "$STAGE" && zip -qrX "$OUT/$name-$VERSION.zip" "$name")
  # entpackt daneben; rsync ohne -E nimmt keine Mac-Zusatzinfos mit (keine ._-Dateien)
  rsync -a "$dir" "$OUT/"
  find "$OUT/$name" -name '._*' -delete 2>/dev/null || true
  echo "  dist/$name-$VERSION.zip   dist/$name/"
}

echo "RaceTimer $VERSION:"
stage RaceTimer-Windows Start-Timer.bat Start-Timer.ps1 Start-Simulator.bat
stage RaceTimer-macOS mac Start-Timer.command Start-Simulator.command
