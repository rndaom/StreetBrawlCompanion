#!/bin/sh
# Picture of the mod's marks without starting the game: the real scripts and style sheets over a backdrop. Run from the
# repo root after "npm run mod:build".
# usage: mod/tools/preview/shot.sh <work folder> <scene.json> <backdrop> <out.png> [1920x1080]
# backdrop: "-" draws the game's cards and abilities as plain shapes, for any screen size; a 1920x1080 draft screenshot
# lies under the marks; a folder with rebuilt game pages (draft.html, abilities.html) shows the page the scene names.
set -e
ulimit -c 0
here="$(dirname "$0")"
work="$(realpath "$1")"
size="${5:-1920x1080}"
width=$((${size%x*} * 1080 / ${size#*x}))
scale="$(awk "BEGIN { print ${size#*x} / 1080 }")"
node scripts/build-mod.mjs --skeleton "$work/skeleton.json" >/dev/null
node "$here/render.cjs" "$work" "$2" "$width"
python3 -I "$here/preview.py" "$PWD" "$work" "$3" "$width"
query="$(sed -n 's/.*"page": *"[^"?]*\(?[^"]*\)".*/\1/p' "$2" | head -1)"
nice chromium --headless --ozone-platform=headless --no-sandbox --disable-gpu --allow-file-access-from-files --hide-scrollbars \
  --user-data-dir="$work/browser" --force-device-scale-factor="$scale" --window-size="$width,1080" \
  --run-all-compositor-stages-before-draw --virtual-time-budget=6000 --screenshot="$4" "file://$work/preview.html$query" >/dev/null 2>&1
echo "wrote $4"
