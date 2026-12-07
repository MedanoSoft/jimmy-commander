# Jimmy Commander

A file manager for macOS that works like Windows Explorer, with an optional dual-pane mode in the style of the classic "commander" file managers.

Built with [Tauri 2](https://tauri.app): the file operations are written in Rust and the interface in TypeScript, with no UI framework.

## Features

- **Explorer layout**: folder tree on the left, a sortable details list (name, date modified, type, size) with folders always first, and an address bar with clickable breadcrumbs that turns into a text field.
- **Dual pane**: two lists side by side; copy or move the selection to the other pane with F5 / F6.
- **Real cut and paste** for files (⌘X / ⌘C / ⌘V).
- **Drag and drop** between panes, onto folders, onto the tree, and from Finder into the window.
- **Preview pane**: images, video, audio, text and code, Quick Look thumbnails for PDF and Office documents, and the contents of archives as a tree.
- **Archives**: extract from the context menu (here, or into a folder named after the archive), or drag individual items out of an archive's preview. Supports zip, tar (gz, bz2, xz, zst), 7z, rar, iso, cpio, and single `.gz` / `.bz2` files.
- **Tree follows the list**: navigating in a pane expands the tree to that folder.
- **Resizable panels**: drag the dividers; double-click one to reset it.
- **Columns**: drag a header edge to resize a column, and right-click the header to show or hide Date modified, Type and Size. Single-pane and dual-pane mode each keep their own layout.
- **Appearance themes**: Windows, macOS and Ubuntu, each in light and dark.
- **Languages**: English (default) and Spanish.
- **Context menu**: open, open in Terminal, show in Finder, copy path, and the file operations.

Nothing is ever overwritten: copying or extracting onto an existing name creates a numbered or "copy" name instead, and moving onto an existing name is refused. Delete sends items to the Trash.

## Keyboard shortcuts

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

## Requirements

- macOS (Apple Silicon or Intel)
- [Rust](https://rustup.rs) 1.92 or newer
- Node.js 22 and [pnpm](https://pnpm.io)
- Xcode Command Line Tools

## Development

```sh
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` starts the app with live reload for the interface.

## Build and install

```sh
pnpm tauri build
```

The app is written to `src-tauri/target/release/bundle/macos/Jimmy Commander.app`. Copy it to `/Applications` to install it:

```sh
ditto "src-tauri/target/release/bundle/macos/Jimmy Commander.app" "/Applications/Jimmy Commander.app"
```

The build is not signed or notarized, so the simplest way to run it on another Mac is to build it there. If you copy a built app to another Mac instead, macOS will block it until you remove the quarantine flag:

```sh
xattr -dr com.apple.quarantine "/Applications/Jimmy Commander.app"
```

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
| `src/icons.ts` | File-type icon lookup |
| `src/styles.css` | Styles and the appearance themes |
| `src-tauri/src/lib.rs` | Rust commands for all file operations, and their tests |
| `src-tauri/icons/` | App icon; `source.png` is the artwork the sizes are generated from |

## Known limits

- Dragging files out of the window to Finder or other apps is not supported.
- The file clipboard is internal: cut/copy/paste of files does not exchange with Finder.
- Items sent to the Trash may not offer Finder's "Put Back".
- Password-protected archives cannot be extracted.
- Error messages from the backend are in English only.

## Credits

File-type icons come from [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).

## License

[MIT](LICENSE)
