#!/usr/bin/env bash
# Bake the koi sprite sheets into web/koi/ and convert them to lossless WebP.
#
# Usage: scripts/bake.sh [SNAPSHOT] [extra koi-grain bake options...]
# Example: scripts/bake.sh web/snapshot.json --body all
# Needs: cargo, jq, and ImageMagick (magick) for the WebP step.
# Without magick, the PNG sheets stay and the page loads them instead.
# If KOI_PNG_DIR names a folder with a finished bake (for example from a faster
# machine), the script uses it and does not run cargo.
set -euo pipefail
cd "$(dirname "$0")/.."
snapshot="${1:-web/snapshot.json}"
shift || true
out=web/koi
rm -rf "$out"
if [ -n "${KOI_PNG_DIR:-}" ]; then
  mkdir -p "$out"
  cp "$KOI_PNG_DIR"/*.png "$KOI_PNG_DIR"/*.json "$out"/
else
  cargo run --release --quiet -- bake "$snapshot" --out "$out" "$@"
fi
if command -v magick >/dev/null; then
  for png in "$out"/*.png; do
    webp="${png%.png}.webp"
    magick "$png" -define webp:lossless=true -define webp:method=6 -define webp:exact=true -quality 100 "$webp"
    rm "$png"
  done
fi
# Point the manifest at the files that exist, with their real sizes.
manifest=$(cat "$out/koi.json")
for file in "$out"/*.webp "$out"/*.png; do
  [ -e "$file" ] || continue
  name=$(basename "$file")
  png_name="${name%.*}.png"
  size=$(stat -c %s "$file")
  manifest=$(jq --arg png "$png_name" --arg name "$name" --argjson size "$size" '
    .bodies |= map_values(map_values(if .src == $png then .src = $name | .bytes = $size else . end))' <<<"$manifest")
done
printf '%s\n' "$manifest" >"$out/koi.json"
# The frames are drawn by git-koi: ship its notice and license with them.
cp NOTICE "$out/NOTICE.txt"
cp LICENSES/git-koi-MIT.txt "$out/git-koi-LICENSE.txt"
ls -l "$out"
