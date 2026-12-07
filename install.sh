#!/bin/sh
# Installs the latest Jimmy Commander release on macOS or Linux:
#
#   curl -fsSL https://raw.githubusercontent.com/jimmyalcala/jimmy-commander/main/install.sh | sh
#
# macOS: copies the app to /Applications (Apple Silicon or Intel build, as needed).
# Linux: installs the .deb or .rpm with the system's package manager, or puts the
#        AppImage in ~/.local/bin when neither is available.
set -eu

REPO="jimmyalcala/jimmy-commander"
APP="Jimmy Commander"

say() { printf '%s\n' "$*"; }
fail() { printf 'install: %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || fail "curl is required"

# Download address of the release file whose name matches the pattern $1.
asset_url() {
  curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" |
    grep -o '"browser_download_url": *"[^"]*"' |
    cut -d '"' -f 4 |
    grep -E "$1" |
    head -n 1
}

work=$(mktemp -d)
mounted=""
cleanup() {
  [ -n "$mounted" ] && hdiutil detach "$mounted" -quiet 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

download() {
  url=$(asset_url "$1") || true
  [ -n "$url" ] || fail "no installer for this system in the latest release"
  say "Downloading ${url##*/}"
  curl -fL --progress-bar -o "$2" "$url"
}

case "$(uname -s)" in
  Darwin)
    case "$(uname -m)" in
      arm64) pattern='_aarch64\.dmg$' ;;
      x86_64) pattern='_x64\.dmg$' ;;
      *) fail "unsupported processor: $(uname -m)" ;;
    esac
    download "$pattern" "$work/app.dmg"
    mounted="$work/mnt"
    hdiutil attach "$work/app.dmg" -nobrowse -readonly -quiet -mountpoint "$mounted"
    [ -d "$mounted/$APP.app" ] || fail "the disk image does not contain $APP.app"
    dest="/Applications/$APP.app"
    # Close a running copy so it can be replaced.
    for id in com.jimmyalcala.jimmycommander com.medanosoft.jimmycommander; do
      osascript -e "quit app id \"$id\"" >/dev/null 2>&1 || true
    done
    say "Installing to $dest"
    rm -rf "$dest.new"
    ditto "$mounted/$APP.app" "$dest.new"
    rm -rf "$dest"
    mv "$dest.new" "$dest"
    # The build has no paid developer signature: clear the flag that makes macOS block it.
    xattr -dr com.apple.quarantine "$dest" 2>/dev/null || true
    say "Done. Opening $APP."
    open "$dest"
    ;;
  Linux)
    [ "$(uname -m)" = "x86_64" ] || fail "only x86_64 builds are published for Linux"
    if command -v apt-get >/dev/null 2>&1; then
      download '_amd64\.deb$' "$work/jimmy-commander.deb"
      sudo apt-get install -y "$work/jimmy-commander.deb"
    elif command -v dnf >/dev/null 2>&1; then
      download '\.x86_64\.rpm$' "$work/jimmy-commander.rpm"
      sudo dnf install -y "$work/jimmy-commander.rpm"
    else
      download '_amd64\.AppImage$' "$work/jimmy-commander.AppImage"
      mkdir -p "$HOME/.local/bin"
      install -m 755 "$work/jimmy-commander.AppImage" "$HOME/.local/bin/jimmy-commander"
      say "Installed to $HOME/.local/bin/jimmy-commander"
    fi
    say "Done."
    ;;
  *)
    fail "this script supports macOS and Linux; on Windows use install.ps1"
    ;;
esac
