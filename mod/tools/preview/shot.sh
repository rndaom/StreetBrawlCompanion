#!/bin/sh
# Rough picture of the mod's panels over a game screenshot, without starting the game. Run from the repo root after
# "npm run mod:build". Set SBC_FONTS=<Deadlock>/game/citadel/panorama/fonts for real game fonts.
# usage: mod/tools/preview/shot.sh <work folder> <scene.json> <1920x1080 draft screenshot.png, or -> <out.png> [1920x1080]
# With "-" the game's own cards, titles and buttons are drawn as plain boxes, which works for any screen size.
set -e
here="$(dirname "$0")"
size="${5:-1920x1080}"
width=$((${size%x*} * 1080 / ${size#*x}))
scale="$(awk "BEGIN { print ${size#*x} / 1080 }")"
node scripts/build-mod.mjs --skeleton "$1/skeleton.json" >/dev/null
node "$here/render.cjs" "$1" "$2" "$width"
python3 -I "$here/preview.py" "$PWD" "$1/dom.html" "$3" "$1/preview.html" "$width"
sed -i "s/ROOTCLASSES/$(cat "$1/rootcls.txt")/" "$1/preview.html"
nice chromium --headless --no-sandbox --hide-scrollbars --force-device-scale-factor="$scale" --window-size="$width,1080" --run-all-compositor-stages-before-draw --virtual-time-budget=3000 --screenshot="$4" "file://$1/preview.html" >/dev/null 2>&1
echo "wrote $4"
