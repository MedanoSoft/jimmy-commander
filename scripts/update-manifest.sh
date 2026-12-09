#!/bin/sh
# Writes latest.json, the file installed copies read to find a newer version,
# from the signed installers of a release, and attaches it to that release.
#
#   GH_TOKEN=... GITHUB_REPOSITORY=owner/repo sh scripts/update-manifest.sh
#
# Needs gh and jq. The release is the one tagged with the version in tauri.conf.json.
set -eu

repo="${GITHUB_REPOSITORY:?set GITHUB_REPOSITORY to owner/repo}"
version=$(jq -r .version src-tauri/tauri.conf.json)
tag="v$version"
base="https://github.com/$repo/releases/download/$tag"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gh release download "$tag" --repo "$repo" --pattern '*.sig' --dir "$work"

# One platform's entry: the signature file whose name matches $1, and the installer it signs.
entry() {
  sig=$(ls "$work" | grep -E "$1" | head -n 1) || true
  [ -n "$sig" ] || { echo "update-manifest: no signature matching $1" >&2; exit 1; }
  jq -n --arg signature "$(cat "$work/$sig")" --arg url "$base/${sig%.sig}" \
    '{signature: $signature, url: $url}'
}

mac_arm=$(entry '_aarch64\.app\.tar\.gz\.sig$')
mac_intel=$(entry '_x64\.app\.tar\.gz\.sig$')
linux=$(entry '\.AppImage\.sig$')
windows=$(entry '-setup\.exe\.sig$')

jq -n \
  --arg version "$version" \
  --arg notes "See $base for what changed." \
  --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson mac_arm "$mac_arm" \
  --argjson mac_intel "$mac_intel" \
  --argjson linux "$linux" \
  --argjson windows "$windows" \
  '{
    version: $version,
    notes: $notes,
    pub_date: $date,
    platforms: {
      "darwin-aarch64": $mac_arm,
      "darwin-x86_64": $mac_intel,
      "linux-x86_64": $linux,
      "windows-x86_64": $windows
    }
  }' > "$work/latest.json"

gh release upload "$tag" "$work/latest.json" --repo "$repo" --clobber
echo "latest.json attached to $tag"
