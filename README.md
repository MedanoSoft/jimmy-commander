# Jimmy Commander

A file manager that works like Windows Explorer, with an optional dual-pane mode in the style of the classic "commander" file managers. It started as a replacement for Finder on macOS and also runs on Windows and Linux.

Built with [Tauri 2](https://tauri.app): the file operations are written in Rust and the interface in TypeScript, with no UI framework.

## Install

### One command

**macOS and Linux**, from a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/jimmyalcala/jimmy-commander/main/install.sh | sh
```

**Windows**, from PowerShell:

```powershell
irm https://raw.githubusercontent.com/jimmyalcala/jimmy-commander/main/install.ps1 | iex
```

What the command does:

| System | Result |
|---|---|
| macOS | Picks the Apple Silicon or Intel build, copies the app to `/Applications`, clears the macOS quarantine flag and opens it |
| Debian, Ubuntu | Installs the `.deb` with `apt-get` (asks for your password) |
| Fedora, RHEL | Installs the `.rpm` with `dnf` (asks for your password) |
| Other Linux | Puts the AppImage in `~/.local/bin/jimmy-commander` |
| Windows | Runs the installer silently; the app appears in the Start menu |

### Updates

From version 1.1.0 the app updates itself: it looks for a newer release when it starts and offers "Update and restart". You can also check from Settings → "Check for updates". Each update is verified against the project's signing key before it is installed.

A `.deb` or `.rpm` install is not replaced by the app; it shows a download link instead, or run the install command again. Versions before 1.1.0 need the install command once more to get the updater.

### Manual download

Installers for each version are on the [Releases page](https://github.com/jimmyalcala/jimmy-commander/releases/latest):

| System | File |
|---|---|
| macOS, Apple Silicon (M1 and later) | `Jimmy.Commander_<version>_aarch64.dmg` |
| macOS, Intel | `Jimmy.Commander_<version>_x64.dmg` |
| Windows | `Jimmy.Commander_<version>_x64-setup.exe`, or `Jimmy.Commander_<version>_x64_en-US.msi` |
| Debian, Ubuntu | `Jimmy.Commander_<version>_amd64.deb` |
| Fedora, RHEL | `Jimmy.Commander-<version>-1.x86_64.rpm` |
| Other Linux | `Jimmy.Commander_<version>_amd64.AppImage` (make it executable with `chmod +x`) |

The installers are not signed with a paid developer certificate, so a manual download asks for confirmation the first time:

- **macOS**: open the `.dmg` and drag the app to Applications. Open it once, then go to System Settings → Privacy & Security and choose "Open Anyway". Or remove the quarantine flag from Terminal: `xattr -dr com.apple.quarantine "/Applications/Jimmy Commander.app"`.
- **Windows**: on the SmartScreen notice choose "More info" → "Run anyway".

### System requirements

- **macOS** 11 or later.
- **Windows** 10 or 11, 64-bit. The installer downloads Microsoft's WebView2 runtime if it is missing.
- **Linux** x86_64 with WebKitGTK 4.1 (Ubuntu 22.04 or later, Fedora 36 or later). Archives other than tar need `bsdtar` (package `libarchive-tools` on Debian and Ubuntu, `bsdtar` on Fedora); the `.deb` and `.rpm` install it for you.

### Uninstall

- **macOS**: move `/Applications/Jimmy Commander.app` to the Trash.
- **Windows**: Settings → Apps → Installed apps → Jimmy Commander → Uninstall.
- **Linux**: `sudo apt remove jimmy-commander`, `sudo dnf remove jimmy-commander`, or delete `~/.local/bin/jimmy-commander`.

## Features

- **Explorer layout**: folder tree on the left, a sortable details list (name, date modified, type, size) with folders always first, and an address bar with clickable breadcrumbs that turns into a text field.
- **Dual pane**: two lists side by side; copy or move the selection to the other pane with F5 / F6.
- **Real cut and paste** for files (⌘X / ⌘C / ⌘V).
- **Drag and drop** between panes, onto folders, onto the tree, and from Finder or other file managers into the window.
- **Preview pane**: images, video, audio, text and code, the contents of archives as a tree, and on macOS Quick Look thumbnails for PDF and Office documents.
- **Archives**: extract from the context menu (here, or into a folder named after the archive), or drag individual items out of an archive's preview. Supports zip, tar (gz, bz2, xz, zst), 7z, rar, iso, cpio, and single `.gz` / `.bz2` files.
- **Finder favorites**: on macOS the tree starts with the folders from the Favorites section of Finder's sidebar, in the same order (read when the app starts).
- **Tree follows the list**: navigating in a pane expands the tree to that folder.
- **Resizable panels**: drag the dividers; double-click one to reset it.
- **Columns**: drag a header edge to resize a column, and right-click the header to show or hide Date modified, Type and Size. Single-pane and dual-pane mode each keep their own layout.
- **Appearance themes**: Windows, macOS and Ubuntu, each in light and dark.
- **Languages**: English (default) and Spanish.
- **Context menu**: open, open in a terminal, show in Finder / File Explorer, copy path, and the file operations.

Nothing is ever overwritten: copying or extracting onto an existing name creates a numbered or "copy" name instead, and moving onto an existing name is refused. Delete sends items to the Trash (the Recycle Bin on Windows).

Settings (⌘, or the gear button) hold the language and the appearance theme. They, the panel sizes, the column layout and the last folders are remembered per computer.

## Keyboard shortcuts

On Windows and Linux use Ctrl where the table says ⌘.

| Action | Shortcut |
|---|---|
| Open | Enter |
| Rename | F2 |
| Move to Trash | Delete or ⌘⌫ |
| Back / Forward | Backspace or Alt+← / Alt+→ |
| Up one level | Alt+↑ |
| Cut / Copy / Paste | ⌘X / ⌘C / ⌘V |
| Select all | ⌘A |
| New folder | ⌘⇧N |
| Edit the address bar | ⌘L |
| Filter the current folder | ⌘F |
| Refresh | ⌘R (also F5 in single-pane mode) |
| Show hidden items | ⌘⇧. |
| Dual pane | ⌘D |
| Switch pane | Tab |
| Copy / Move to the other pane | F5 / F6 |
| Preview pane | ⌘P |
| Settings | ⌘, |

Typing letters jumps to the first item whose name starts with them.

Dual pane and the preview pane take turns: turning one on turns the other off.

## Building from source

You need:

- [Rust](https://rustup.rs) 1.92 or newer
- Node.js 22 and [pnpm](https://pnpm.io)
- The [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system (Xcode Command Line Tools on macOS, the C++ build tools and WebView2 on Windows, WebKitGTK on Linux)

### Development

```sh
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` starts the app with live reload for the interface.

### Build

```sh
pnpm tauri build
```

The installers are written to `src-tauri/target/release/bundle/`. On macOS you can copy the app straight to `/Applications`:

```sh
ditto "src-tauri/target/release/bundle/macos/Jimmy Commander.app" "/Applications/Jimmy Commander.app"
```

## Releases

Pushing a version tag builds the installers for macOS (Apple Silicon and Intel), Windows and Linux with GitHub Actions and attaches them to a draft release:

```sh
git tag v1.0.0
git push origin v1.0.0
```

The same run signs the update files and writes `latest.json`, which installed copies read to find the new version. Signing needs the repository secret `TAURI_SIGNING_PRIVATE_KEY`; its public half is in `src-tauri/tauri.conf.json`. Keep the private key safe: without it, installed copies cannot be updated.

The version number comes from `src-tauri/tauri.conf.json`; keep `package.json` and `src-tauri/Cargo.toml` in step with it. Review the draft on GitHub and publish it; the install commands above always fetch the latest published release.

## Tests

The file operations (copy, move, rename, extract, archive listing, preview) have unit tests in the Rust backend:

```sh
cd src-tauri
cargo test
```

## Project layout

| Path | Contents |
|---|---|
| `src/main.ts` | The interface: panes, tree, preview, drag and drop, menus, keyboard |
| `src/i18n.ts` | English and Spanish text |
| `src/platform.ts` | Which system the app runs on, and shortcut wording for it |
| `src/icons.ts` | File-type icon lookup |
| `src/styles.css` | Styles and the appearance themes |
| `src-tauri/src/lib.rs` | Rust commands for all file operations, and their tests |
| `src-tauri/icons/` | App icon; `source.png` is the artwork the sizes are generated from |
| `.github/workflows/release.yml` | Builds the installers for every system |
| `install.sh`, `install.ps1` | The one-command installers |
| `scripts/update-manifest.sh` | Writes `latest.json` for the self-updater |
| `src-tauri/tauri.release.conf.json` | Extra settings used only for release builds |

## Known limits

- Windows and Linux support is new and less tested than macOS.
- Quick Look thumbnails and the Trash sound exist only on macOS.
- Dragging files out of the window to Finder or other apps is not supported.
- The file clipboard is internal: cut/copy/paste of files does not exchange with other file managers.
- On macOS, items sent to the Trash may not offer Finder's "Put Back".
- Password-protected archives cannot be extracted.
- Error messages from the backend are in English only.

## Contributing

Issues and pull requests are welcome at [github.com/jimmyalcala/jimmy-commander](https://github.com/jimmyalcala/jimmy-commander). Please run `cargo test` in `src-tauri` and `pnpm build` before sending a change.

## Credits

Built with [Tauri](https://tauri.app).

File-type icons come from [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).

## License

[MIT](LICENSE)
