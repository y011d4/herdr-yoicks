#!/bin/sh
# The landing's screenshots, site/static/screens/*.webp: the app over tools/shots-fixture/'s made-up data, shot by
# the PR screenshots' own tool (`tools/e2e/main.ts shots`: a frozen clock, no animations, the same build gives the same
# pixels), then made small with ImageMagick. Never real data or names: the site is public. Run it again when the
# look changes, from anywhere in the repo, and commit what it writes:
#
#   sh site/screens.sh      # needs the root's `pnpm install`, Chrome (as tools/e2e/ finds it) and `magick`
#
# It builds the web UI first, with the components drawn alone (--mode shots), outside web/dist: no binary embeds that. The sizes it prints are the
# ones site/static/index.html's <img> tags give. A screen that didn't become ready stops it before anything is written.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pnpm exec vite build --mode shots --outDir "$tmp/dist" > "$tmp/build.log" 2>&1 || { cat "$tmp/build.log"; exit 1; }
node tools/e2e/main.ts shots --after "$tmp/dist" --out "$tmp/shots" --only screen-home,screen-drawer > "$tmp/shots.log" 2>&1 ||
  { cat "$tmp/shots.log"; exit 1; }
node -e 'const m = require(process.argv[1]); const bad = m.shots.filter((s) => s.notReady.length).map((s) => s.name);
  if (bad.length) { console.error(`not ready: ${bad.join(", ")}`); process.exit(1); }' "$tmp/shots/manifest.json"

# <shot> <name> <width> [<crop>]: a PC's at its 1280 px; a phone's (390 px wide at 2x) at 540 px, 2x of the ~270 px the page
# shows (its drawer of Desks, the left 343.2 of those 390 px, rounded up, at the same scale: 475 px)
out=site/static/screens
mkdir -p "$out"
while read -r shot name width crop; do
  magick "$tmp/shots/$shot.after.png" ${crop:+-crop "$crop" +repage} -resize "${width}x" -strip -quality 82 "$out/$name.webp"
  echo "$out/$name.webp $(magick identify -format '%wx%h' "$out/$name.webp") $(wc -c < "$out/$name.webp") bytes"
done <<EOF
screen-home-pc desk-pc 1280
screen-home-phone desk-phone 540
screen-drawer-phone desk-drawer-phone 475 687x1688+0+0
EOF
