use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};
#[cfg(target_os = "macos")]
use tauri::menu::{MenuBuilder, SubmenuBuilder};

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    is_dir: bool,
    is_symlink: bool,
    size: u64,
    /// Milliseconds since the Unix epoch; 0 when unknown.
    modified: u64,
    hidden: bool,
}

#[derive(Serialize)]
struct Place {
    name: String,
    path: String,
    kind: &'static str,
}

fn ctx<E: std::fmt::Display>(path: &Path) -> impl FnOnce(E) -> String + '_ {
    move |err| format!("{}: {}", path.display(), err)
}

/// A path as the interface sees it: with forward slashes on every system.
fn show(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text.into_owned()
    }
}

/// A path from the interface, in the form the system expects.
fn native(path: &str) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(path.replace('/', "\\"))
    } else {
        PathBuf::from(path)
    }
}

/// A command for a helper program; on Windows it does not flash a console window.
fn tool(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn is_hidden(name: &str, link_meta: &fs::Metadata) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const UF_HIDDEN: u32 = 0x8000;
        if link_meta.st_flags() & UF_HIDDEN != 0 {
            return true;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if link_meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
            return true;
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = link_meta;
    false
}

fn file_name(path: &Path) -> Result<String, String> {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| format!("{}: path has no name", path.display()))
}

/// First free path in `dir` for `name`. When taken, appends `tag` and then a
/// counter, before the extension if `split_ext` is set.
fn unique_path(dir: &Path, name: &str, split_ext: bool, tag: &str) -> PathBuf {
    let first = dir.join(name);
    if !exists(&first) {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if split_ext && i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let mut n: u32 = if tag.is_empty() { 2 } else { 1 };
    loop {
        let candidate = if n == 1 {
            format!("{stem}{tag}{ext}")
        } else {
            format!("{stem}{tag} {n}{ext}")
        };
        let path = dir.join(candidate);
        if !exists(&path) {
            return path;
        }
        n += 1;
    }
}

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(src).map_err(ctx(src))?;
    if meta.file_type().is_symlink() {
        let target = fs::read_link(src).map_err(ctx(src))?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, dst).map_err(ctx(dst))?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::{symlink_dir, symlink_file};
            let to_dir = fs::metadata(src).map(|m| m.is_dir()).unwrap_or(false);
            let made = if to_dir {
                symlink_dir(&target, dst)
            } else {
                symlink_file(&target, dst)
            };
            // Creating links needs a privilege most accounts lack: copy the file the
            // link points to instead.
            match made {
                Ok(()) => {}
                Err(_) if !to_dir => {
                    fs::copy(src, dst).map_err(ctx(dst))?;
                }
                Err(err) => return Err(ctx(dst)(err)),
            }
        }
    } else if meta.is_dir() {
        fs::create_dir(dst).map_err(ctx(dst))?;
        for item in fs::read_dir(src).map_err(ctx(src))? {
            let item = item.map_err(ctx(src))?;
            copy_recursive(&item.path(), &dst.join(item.file_name()))?;
        }
    } else {
        fs::copy(src, dst).map_err(ctx(dst))?;
    }
    Ok(())
}

fn remove_any(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(ctx(path))?;
    if meta.is_dir() {
        fs::remove_dir_all(path).map_err(ctx(path))
    } else {
        fs::remove_file(path).map_err(ctx(path))
    }
}

/// Refuses to put a folder inside itself or one of its own descendants.
fn check_not_inside(src: &Path, dest_dir: &Path) -> Result<(), String> {
    let is_real_dir = fs::symlink_metadata(src)
        .map(|m| m.is_dir())
        .unwrap_or(false);
    if !is_real_dir {
        return Ok(());
    }
    let src_real = fs::canonicalize(src).map_err(ctx(src))?;
    let dest_real = fs::canonicalize(dest_dir).map_err(ctx(dest_dir))?;
    if dest_real.starts_with(&src_real) {
        return Err(format!("Cannot put “{}” inside itself", src.display()));
    }
    Ok(())
}

#[tauri::command]
async fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let dir = native(&path);
    let dir = dir.as_path();
    let mut out = Vec::new();
    for item in fs::read_dir(dir).map_err(ctx(dir))? {
        let Ok(item) = item else { continue };
        let item_path = item.path();
        let Ok(link_meta) = fs::symlink_metadata(&item_path) else {
            continue;
        };
        let is_symlink = link_meta.file_type().is_symlink();
        // Follow symlinks for what the entry is; a broken link keeps its own metadata.
        let meta = if is_symlink {
            fs::metadata(&item_path).unwrap_or_else(|_| link_meta.clone())
        } else {
            link_meta.clone()
        };
        let name = item.file_name().to_string_lossy().into_owned();
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(Entry {
            hidden: is_hidden(&name, &link_meta),
            name,
            path: show(&item_path),
            is_dir: meta.is_dir(),
            is_symlink,
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified,
        });
    }
    Ok(out)
}

#[derive(Serialize)]
struct TreeDir {
    name: String,
    path: String,
    has_children: bool,
}

/// Whether `entry` shows up as a folder in the tree: a real folder or a link to
/// one, not an app bundle, and not hidden unless hidden items are shown.
fn is_tree_dir(entry: &fs::DirEntry, show_hidden: bool) -> bool {
    // The directory entry already knows plain files: skip them without a stat call.
    if entry.file_type().map(|t| t.is_file()).unwrap_or(true) {
        return false;
    }
    let name = entry.file_name().to_string_lossy().into_owned();
    if name.ends_with(".app") {
        return false;
    }
    let path = entry.path();
    let Ok(link_meta) = fs::symlink_metadata(&path) else {
        return false;
    };
    if !show_hidden && is_hidden(&name, &link_meta) {
        return false;
    }
    if link_meta.file_type().is_symlink() {
        fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false)
    } else {
        link_meta.is_dir()
    }
}

/// Subfolders of `path` for the tree, each flagged with whether it has subfolders
/// of its own (so the tree only offers to expand folders that have something inside).
#[tauri::command]
async fn list_subdirs(path: String, show_hidden: bool) -> Result<Vec<TreeDir>, String> {
    let dir = native(&path);
    let dir = dir.as_path();
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).map_err(ctx(dir))?.flatten() {
        if !is_tree_dir(&entry, show_hidden) {
            continue;
        }
        let child = entry.path();
        let has_children = fs::read_dir(&child)
            .map(|items| items.flatten().any(|item| is_tree_dir(&item, show_hidden)))
            .unwrap_or(false);
        out.push(TreeDir {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: show(&child),
            has_children,
        });
    }
    Ok(out)
}

/// Folders of the home folder offered as places; the first item is the key the interface translates.
const USER_FOLDERS: [(&str, &str); 4] = [
    ("desktop", "Desktop"),
    ("documents", "Documents"),
    ("downloads", "Downloads"),
    ("pictures", "Pictures"),
];

/// The folders in the Favorites section of Finder's sidebar, in Finder's order.
/// Empty when the system does not hand the list over.
#[cfg(target_os = "macos")]
fn finder_favorites() -> Vec<PathBuf> {
    use std::ffi::c_void;
    use std::os::unix::ffi::OsStrExt;

    // The sidebar list is asked from the system service that owns it. Reading
    // Finder's file directly is not possible: macOS keeps it private unless the
    // app has Full Disk Access.
    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        static kLSSharedFileListFavoriteItems: *const c_void;
        fn LSSharedFileListCreate(
            allocator: *const c_void,
            list_type: *const c_void,
            options: *const c_void,
        ) -> *const c_void;
        fn LSSharedFileListCopySnapshot(list: *const c_void, seed: *mut u32) -> *const c_void;
        fn LSSharedFileListItemCopyResolvedURL(
            item: *const c_void,
            flags: u32,
            error: *mut *const c_void,
        ) -> *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFURLGetFileSystemRepresentation(
            url: *const c_void,
            resolve_against_base: u8,
            buffer: *mut u8,
            capacity: isize,
        ) -> u8;
        fn CFRelease(object: *const c_void);
    }
    // Resolve without asking the user anything and without mounting volumes.
    const NO_INTERACTION_NO_MOUNT: u32 = 1 | 2;

    let mut found = Vec::new();
    // SAFETY: plain CoreFoundation calls; every object obtained from a Create or
    // Copy function is checked for null and released once, and the array's items
    // are only borrowed while the array is alive.
    unsafe {
        let list = LSSharedFileListCreate(
            std::ptr::null(),
            kLSSharedFileListFavoriteItems,
            std::ptr::null(),
        );
        if list.is_null() {
            return found;
        }
        let mut seed = 0u32;
        let items = LSSharedFileListCopySnapshot(list, &mut seed);
        if !items.is_null() {
            for index in 0..CFArrayGetCount(items) {
                let item = CFArrayGetValueAtIndex(items, index);
                let url = LSSharedFileListItemCopyResolvedURL(
                    item,
                    NO_INTERACTION_NO_MOUNT,
                    std::ptr::null_mut(),
                );
                if url.is_null() {
                    continue; // AirDrop, Recents, or a folder that is gone
                }
                let mut buffer = [0u8; 4096];
                let ok = CFURLGetFileSystemRepresentation(
                    url,
                    1,
                    buffer.as_mut_ptr(),
                    buffer.len() as isize,
                );
                CFRelease(url);
                if ok != 0 {
                    let len = buffer.iter().position(|&b| b == 0).unwrap_or(0);
                    let path = PathBuf::from(std::ffi::OsStr::from_bytes(&buffer[..len]));
                    if path.is_absolute() && path.is_dir() {
                        found.push(path);
                    }
                }
            }
            CFRelease(items);
        }
        CFRelease(list);
    }
    found
}

/// Sidebar roots. For built-in places `name` is a key the interface translates;
/// for volumes and Finder favorites (`kind` "volume" or "favorite") it is their own name.
#[tauri::command]
async fn places() -> Vec<Place> {
    let mut out = Vec::new();
    let mut add = |name: &str, path: &Path, kind: &'static str| {
        // A folder is listed once, where it first appears.
        let shown = show(path);
        if out.iter().any(|place: &Place| place.path == shown) {
            return;
        }
        out.push(Place {
            name: name.into(),
            path: show(path),
            kind,
        });
    };
    let home_var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    if let Some(home) = std::env::var_os(home_var).map(PathBuf::from) {
        add("home", &home, "home");
        // Finder's own favorites come first, in Finder's order.
        #[cfg(target_os = "macos")]
        for favorite in finder_favorites() {
            let known = USER_FOLDERS
                .iter()
                .find(|(_, folder)| home.join(folder) == favorite);
            if let Some((key, _)) = known {
                add(key, &favorite, "folder");
            } else if favorite == Path::new("/Applications") {
                add("applications", &favorite, "folder");
            } else if let Some(name) = favorite.file_name() {
                add(&name.to_string_lossy(), &favorite, "favorite");
            }
        }
        for (key, folder) in USER_FOLDERS {
            let p = home.join(folder);
            if p.is_dir() {
                add(key, &p, "folder");
            }
        }
    }
    #[cfg(windows)]
    for letter in 'A'..='Z' {
        // Each drive is its own root; `name` is the drive letter.
        let root = PathBuf::from(format!("{letter}:\\"));
        if root.is_dir() {
            add(&format!("{letter}:"), &root, "volume");
        }
    }
    #[cfg(unix)]
    {
        if Path::new("/Applications").is_dir() {
            add("applications", Path::new("/Applications"), "folder");
        }
        add("computer", Path::new("/"), "drive");
        // Where removable and extra volumes are mounted.
        let mut mount_dirs = vec![PathBuf::from("/Volumes")];
        if cfg!(not(target_os = "macos")) {
            if let Some(user) = std::env::var_os("USER") {
                mount_dirs.push(Path::new("/media").join(&user));
                mount_dirs.push(Path::new("/run/media").join(&user));
            }
            mount_dirs.push(PathBuf::from("/mnt"));
        }
        for mount_dir in mount_dirs {
            let Ok(volumes) = fs::read_dir(&mount_dir) else {
                continue;
            };
            for vol in volumes.flatten() {
                let p = vol.path();
                // The boot volume shows up in /Volumes as a symlink to "/".
                let is_link = fs::symlink_metadata(&p)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(true);
                let name = vol.file_name().to_string_lossy().into_owned();
                if is_link || name.starts_with('.') || !p.is_dir() {
                    continue;
                }
                add(&name, &p, "volume");
            }
        }
    }
    out
}

#[tauri::command]
async fn create_dir(parent: String, name: String) -> Result<String, String> {
    let parent = native(&parent);
    let parent = parent.as_path();
    let target = unique_path(parent, &name, false, "");
    fs::create_dir(&target).map_err(ctx(&target))?;
    Ok(show(&target))
}

#[tauri::command]
async fn rename_item(path: String, new_name: String) -> Result<String, String> {
    let src = native(&path);
    let src = src.as_path();
    let new_name = new_name.trim();
    let reserved = cfg!(windows) && new_name.contains(['\\', ':', '*', '?', '"', '<', '>', '|']);
    if new_name.is_empty()
        || new_name.contains('/')
        || reserved
        || new_name == "."
        || new_name == ".."
    {
        return Err("Invalid name".into());
    }
    let old_name = file_name(src)?;
    if old_name == new_name {
        return Ok(path);
    }
    let parent = src
        .parent()
        .ok_or_else(|| format!("{}: no parent folder", src.display()))?;
    let target = parent.join(new_name);
    // On a case-insensitive volume a case-only rename "exists" as the same file.
    let case_only = old_name.to_lowercase() == new_name.to_lowercase();
    if exists(&target) && !case_only {
        return Err(format!("An item named “{new_name}” already exists"));
    }
    fs::rename(src, &target).map_err(ctx(src))?;
    Ok(show(&target))
}

#[tauri::command]
async fn copy_items(
    sources: Vec<String>,
    dest_dir: String,
    suffix: String,
) -> Result<Vec<String>, String> {
    // `suffix` is the localized " copy" tag added when the name is already taken.
    if suffix.contains('/') {
        return Err("Invalid name".into());
    }
    let dest_dir = native(&dest_dir);
    let dest_dir = dest_dir.as_path();
    let mut created = Vec::new();
    for source in &sources {
        let src = native(source);
        let src = src.as_path();
        check_not_inside(src, dest_dir)?;
        let name = file_name(src)?;
        let split_ext = !fs::symlink_metadata(src).map_err(ctx(src))?.is_dir();
        let target = unique_path(dest_dir, &name, split_ext, &suffix);
        copy_recursive(src, &target)?;
        created.push(show(&target));
    }
    Ok(created)
}

#[tauri::command]
async fn move_items(sources: Vec<String>, dest_dir: String) -> Result<Vec<String>, String> {
    let dest_dir = native(&dest_dir);
    let dest_dir = dest_dir.as_path();
    let mut moved = Vec::new();
    for source in &sources {
        let src = native(source);
        let src = src.as_path();
        let target = dest_dir.join(file_name(src)?);
        if *src == *target {
            continue;
        }
        check_not_inside(src, dest_dir)?;
        if exists(&target) {
            return Err(format!(
                "“{}” already exists in the destination; nothing was overwritten",
                target.display()
            ));
        }
        match fs::rename(src, &target) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::CrossesDevices => {
                // Different volume: copy, then remove the original only if the copy succeeded.
                copy_recursive(src, &target)?;
                remove_any(src)?;
            }
            Err(err) => return Err(ctx(src)(err)),
        }
        moved.push(show(&target));
    }
    Ok(moved)
}

#[tauri::command]
async fn trash_items(paths: Vec<String>) -> Result<(), String> {
    #[allow(unused_mut)]
    let mut context = trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        // Avoids scripting Finder, which needs an automation permission prompt.
        context.set_delete_method(DeleteMethod::NsFileManager);
    }
    context
        .delete_all(&paths)
        .map_err(|err| format!("Could not move to the Trash: {err}"))?;
    #[cfg(target_os = "macos")]
    play_trash_sound();
    Ok(())
}

#[cfg(target_os = "macos")]
/// Plays the sound Finder makes when moving something to the Trash, without waiting for it.
fn play_trash_sound() {
    const SOUND: &str = "/System/Library/Components/CoreAudio.component/Contents/SharedSupport/SystemSounds/dock/drag to trash.aif";
    let spawned = Command::new("/usr/bin/afplay")
        .arg(SOUND)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    // A missing sound file or player is not worth reporting; reap the child when it ends.
    if let Ok(mut child) = spawned {
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
}

#[cfg(target_os = "macos")]
fn run_open(args: &[&str]) -> Result<(), String> {
    let status = Command::new("/usr/bin/open")
        .args(args)
        .status()
        .map_err(|err| format!("Could not open: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Could not open the item".into())
    }
}

/// Starts a program without waiting for it; the child is reaped when it ends.
#[cfg(not(target_os = "macos"))]
fn launch(cmd: &mut Command) -> Result<(), String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| format!("Could not open: {err}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Whether a program with this name is on the PATH.
#[cfg(all(unix, not(target_os = "macos")))]
fn on_path(program: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(program).is_file()))
        .unwrap_or(false)
}

#[tauri::command]
async fn open_path(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return run_open(&[&path]);
    #[cfg(windows)]
    return launch(Command::new("explorer.exe").arg(native(&path)));
    #[cfg(all(unix, not(target_os = "macos")))]
    return launch(Command::new("xdg-open").arg(&path));
}

#[tauri::command]
async fn open_in_terminal(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return run_open(&["-a", "Terminal", &path]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x10;
        let dir = native(&path);
        // Windows Terminal when installed, otherwise a plain command prompt.
        if launch(Command::new("wt.exe").arg("-d").arg(&dir)).is_ok() {
            return Ok(());
        }
        return launch(
            Command::new("cmd.exe")
                .current_dir(&dir)
                .creation_flags(CREATE_NEW_CONSOLE),
        );
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        const TERMINALS: [&str; 8] = [
            "x-terminal-emulator",
            "gnome-terminal",
            "ptyxis",
            "konsole",
            "xfce4-terminal",
            "kitty",
            "alacritty",
            "xterm",
        ];
        for terminal in TERMINALS {
            if on_path(terminal) {
                return launch(Command::new(terminal).current_dir(&path));
            }
        }
        return Err("No terminal program was found".into());
    }
}

#[tauri::command]
async fn reveal_in_finder(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return run_open(&["-R", &path]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let item = native(&path);
        return launch(
            Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", item.display())),
        );
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // Ask the file manager to select the item; if none answers, open its folder.
        let mut uri = String::from("file://");
        for byte in path.bytes() {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_' | b'.' | b'~') {
                uri.push(byte as char);
            } else {
                uri.push_str(&format!("%{byte:02X}"));
            }
        }
        let selected = Command::new("dbus-send")
            .args([
                "--session",
                "--dest=org.freedesktop.FileManager1",
                "--type=method_call",
                "/org/freedesktop/FileManager1",
                "org.freedesktop.FileManager1.ShowItems",
            ])
            .arg(format!("array:string:{uri}"))
            .arg("string:")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if selected {
            return Ok(());
        }
        let folder = Path::new(&path).parent().unwrap_or(Path::new("/"));
        return launch(Command::new("xdg-open").arg(folder));
    }
}

/// The program that reads archives, and whether it is bsdtar (zip, tar, 7z, rar,
/// iso, cpio) rather than GNU tar (tar formats only).
fn tar_program() -> (PathBuf, bool) {
    #[cfg(target_os = "macos")]
    return (PathBuf::from("/usr/bin/tar"), true);
    #[cfg(windows)]
    {
        // Windows 10 and later ship bsdtar as tar.exe.
        let root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("C:\\Windows"));
        let bundled = root.join("System32").join("tar.exe");
        return if bundled.is_file() {
            (bundled, true)
        } else {
            (PathBuf::from("tar.exe"), true)
        };
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    return if on_path("bsdtar") {
        (PathBuf::from("bsdtar"), true)
    } else {
        (PathBuf::from("tar"), false)
    };
}

/// Archive name without its extension (`a.tar.gz` -> `a`); mirrors `archiveStem` in the interface.
fn archive_stem(name: &str) -> &str {
    let lower = name.to_ascii_lowercase();
    for ext in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
        if lower.ends_with(ext) && name.len() > ext.len() {
            return &name[..name.len() - ext.len()];
        }
    }
    match name.rfind('.') {
        Some(i) if i > 0 => &name[..i],
        _ => name,
    }
}

/// Unpacks `src` into the existing, empty folder `dir`: everything, or only
/// `members` (paths as the archive lists them; a folder brings its contents).
fn extract_into(src: &Path, dir: &Path, members: &[String]) -> Result<(), String> {
    let name = file_name(src)?;
    let lower = name.to_ascii_lowercase();
    let gz = lower.ends_with(".gz") && !lower.ends_with(".tar.gz");
    let bz2 = lower.ends_with(".bz2") && !lower.ends_with(".tar.bz2");
    if gz || bz2 {
        // A single compressed file, not an archive: decompress it to one file.
        let target = dir.join(archive_stem(&name));
        let input = fs::File::open(src).map_err(ctx(src))?;
        let mut out = fs::File::create(&target).map_err(ctx(&target))?;
        let copied = if gz {
            std::io::copy(&mut flate2::read::MultiGzDecoder::new(input), &mut out)
        } else {
            std::io::copy(&mut bzip2::read::MultiBzDecoder::new(input), &mut out)
        };
        return copied.map(|_| ()).map_err(|err| format!("{name}: {err}"));
    }
    // bsdtar reads zip, tar (gz/bz2/xz/zst), 7z, rar, iso and cpio, and refuses
    // entries that would land outside `dir` (absolute paths, "..").
    let (tar, is_bsdtar) = tar_program();
    let output = tool(tar)
        .arg("-xf")
        .arg(src)
        .arg("-C")
        .arg(dir)
        .args(members.iter().map(|m| {
            if !is_bsdtar {
                return m.clone();
            }
            // bsdtar reads member names as glob patterns: escape so "a [1].txt" means itself.
            m.chars().fold(String::new(), |mut out, c| {
                if matches!(c, '\\' | '*' | '?' | '[') {
                    out.push('\\');
                }
                out.push(c);
                out
            })
        }))
        .output()
        .map_err(|err| format!("{}: {err}", src.display()))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let reason = stderr.lines().rev().find(|l| !l.trim().is_empty());
    Err(format!("{name}: {}", reason.unwrap_or("could not extract")))
}

/// Extracts an archive next to itself: into a new folder named after it, or
/// ("here") straight into its folder. Never overwrites: taken names get a number.
#[tauri::command]
async fn extract_archive(path: String, into_folder: bool) -> Result<Vec<String>, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let src = native(&path);
    let src = src.as_path();
    let parent = src
        .parent()
        .ok_or_else(|| format!("{}: no parent folder", src.display()))?;
    let name = file_name(src)?;

    if into_folder {
        let target = unique_path(parent, archive_stem(&name), false, "");
        fs::create_dir(&target).map_err(ctx(&target))?;
        if let Err(err) = extract_into(src, &target, &[]) {
            let _ = fs::remove_dir_all(&target); // only what this call just created
            return Err(err);
        }
        return Ok(vec![show(&target)]);
    }

    // "Here": unpack into a private folder first, then move each top-level item
    // out, so nothing already in the folder can be overwritten.
    let work = parent.join(format!(
        ".jc-extract-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&work).map_err(ctx(&work))?;
    let result = extract_into(src, &work, &[]).and_then(|()| {
        let mut made = Vec::new();
        for item in fs::read_dir(&work).map_err(ctx(&work))? {
            let item = item.map_err(ctx(&work))?;
            let item_name = item.file_name().to_string_lossy().into_owned();
            let is_dir = item.file_type().map(|t| t.is_dir()).unwrap_or(false);
            let target = unique_path(parent, &item_name, !is_dir, "");
            fs::rename(item.path(), &target).map_err(ctx(&target))?;
            made.push(show(&target));
        }
        Ok(made)
    });
    let _ = fs::remove_dir_all(&work);
    result
}

/// Extracts only the chosen items of an archive into `dest_dir`, each under its
/// own name (not its path inside the archive). Never overwrites.
#[tauri::command]
async fn extract_entries(
    path: String,
    entries: Vec<String>,
    dest_dir: String,
) -> Result<Vec<String>, String> {
    use std::path::Component;
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let src = native(&path);
    let src = src.as_path();
    let dest = native(&dest_dir);
    let dest = dest.as_path();
    for entry in &entries {
        // Only plain relative paths: nothing that could reach outside the work folder
        // or be read by tar as an option.
        let plain = !entry.is_empty()
            && !entry.starts_with('-')
            && Path::new(entry)
                .components()
                .all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
        if !plain {
            return Err(format!("{entry}: unsupported name in archive"));
        }
    }
    if entries.is_empty() {
        return Ok(Vec::new());
    }
    let work = dest.join(format!(
        ".jc-pick-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&work).map_err(ctx(&work))?;
    let result = extract_into(src, &work, &entries).and_then(|()| {
        let mut made = Vec::new();
        for entry in &entries {
            let from = work.join(entry);
            let Ok(meta) = fs::symlink_metadata(&from) else {
                return Err(format!("{entry}: not found in the archive"));
            };
            let target = unique_path(dest, &file_name(&from)?, !meta.is_dir(), "");
            fs::rename(&from, &target).map_err(ctx(&target))?;
            made.push(show(&target));
        }
        Ok(made)
    });
    let _ = fs::remove_dir_all(&work);
    result
}

#[derive(Serialize)]
struct ArchiveListing {
    entries: Vec<String>,
    /// The archive holds more than was listed (size cap or time limit hit).
    truncated: bool,
}

/// Names of the items inside an archive, for the preview pane. Folders end in "/".
#[tauri::command]
async fn list_archive(path: String) -> Result<ArchiveListing, String> {
    const MAX_ENTRIES: usize = 2000;
    const MAX_BYTES: u64 = 512 * 1024;
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let src = native(&path);
    let src = src.as_path();
    let name = file_name(src)?;
    let lower = name.to_ascii_lowercase();
    if (lower.ends_with(".gz") && !lower.ends_with(".tar.gz"))
        || (lower.ends_with(".bz2") && !lower.ends_with(".tar.bz2"))
    {
        // A single compressed file: its content is one file named after it.
        return Ok(ArchiveListing {
            entries: vec![archive_stem(&name).to_owned()],
            truncated: false,
        });
    }

    // The listing goes to a file so a time limit can apply without blocking on a pipe.
    let root = preview_cache();
    fs::create_dir_all(&root).map_err(ctx(&root))?;
    let out_path = root.join(format!("listing-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
    let out = fs::File::create(&out_path).map_err(ctx(&out_path))?;
    let mut child = tool(tar_program().0)
        .arg("-tf")
        .arg(src)
        .stdout(out)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| format!("{name}: {err}"))?;
    // Listing a big compressed tar means reading all of it: stop after a while
    // and show what was found so far.
    let deadline = Instant::now() + Duration::from_secs(6);
    let finished_ok = loop {
        match child.try_wait().map_err(|err| err.to_string())? {
            Some(status) => break Some(status.success()),
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            None => std::thread::sleep(Duration::from_millis(30)),
        }
    };
    let mut buf = Vec::new();
    let read = fs::File::open(&out_path).and_then(|f| f.take(MAX_BYTES).read_to_end(&mut buf));
    let _ = fs::remove_file(&out_path);
    read.map_err(ctx(&out_path))?;
    if finished_ok == Some(false) && buf.is_empty() {
        return Err(format!("{name}: could not read the archive"));
    }

    let mut truncated = finished_ok.is_none() || buf.len() as u64 == MAX_BYTES;
    let text = String::from_utf8_lossy(&buf);
    let mut entries: Vec<String> = text
        .lines()
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect();
    if truncated && !text.ends_with('\n') {
        entries.pop(); // the last line was cut mid-name
    }
    if entries.len() > MAX_ENTRIES {
        entries.truncate(MAX_ENTRIES);
        truncated = true;
    }
    Ok(ArchiveListing { entries, truncated })
}

/// First part of a text file, or `None` when the file does not look like text.
#[tauri::command]
async fn preview_text(path: String) -> Result<Option<String>, String> {
    const LIMIT: u64 = 64 * 1024;
    let src = native(&path);
    let src = src.as_path();
    let mut buf = Vec::new();
    fs::File::open(src)
        .map_err(ctx(src))?
        .take(LIMIT)
        .read_to_end(&mut buf)
        .map_err(ctx(src))?;
    if buf.contains(&0) {
        return Ok(None);
    }
    match std::str::from_utf8(&buf) {
        Ok(text) => Ok(Some(text.to_owned())),
        // Only a character cut in half by the size limit: keep what is whole.
        Err(err) if err.error_len().is_none() => Ok(Some(
            String::from_utf8_lossy(&buf[..err.valid_up_to()]).into_owned(),
        )),
        Err(_) => Ok(None),
    }
}

fn preview_cache() -> PathBuf {
    std::env::temp_dir().join("jimmy-commander-preview")
}

/// Renders a Quick Look thumbnail (PDF, Office, apps…) and returns the PNG's path.
/// Only macOS has Quick Look; elsewhere there is no thumbnail.
#[tauri::command]
async fn quicklook_thumbnail(path: String) -> Result<String, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("No preview".into())
    }
    #[cfg(target_os = "macos")]
    {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = preview_cache();
        // Keep the previous thumbnail (it may still be on screen); drop older ones.
        if n >= 2 {
            let _ = fs::remove_dir_all(root.join((n - 2).to_string()));
        }
        let out = root.join(n.to_string());
        fs::create_dir_all(&out).map_err(ctx(&out))?;
        let src = native(&path);
        let src = src.as_path();
        let mut child = Command::new("/usr/bin/qlmanage")
            .args(["-t", "-s", "1024", "-o"])
            .arg(&out)
            .arg(src)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Quick Look: {err}"))?;
        // qlmanage never returns for some items (app bundles, for one): give up after a while.
        let deadline = Instant::now() + Duration::from_secs(6);
        while child.try_wait().map_err(|err| err.to_string())?.is_none() {
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err("No preview".into());
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let png = out.join(format!("{}.png", file_name(src)?));
        if png.is_file() {
            Ok(show(&png))
        } else {
            Err("No preview".into())
        }
    }
}

/// Whether this copy can replace itself with a newer version. On Linux only the
/// AppImage can; a .deb or .rpm install belongs to the package manager.
#[tauri::command]
fn can_self_update() -> bool {
    if cfg!(target_os = "linux") {
        std::env::var_os("APPIMAGE").is_some()
    } else {
        true
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let _ = fs::remove_dir_all(preview_cache());
            #[cfg(not(target_os = "macos"))]
            let _ = app;
            #[cfg(target_os = "macos")]
            {
                // No "Select All" item on purpose: Cmd+A must reach the page to select files.
                let app_menu = SubmenuBuilder::new(app, "Jimmy Commander")
                    .about(None)
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .quit()
                    .build()?;
                let edit_menu = SubmenuBuilder::new(app, "Edit")
                    .undo()
                    .redo()
                    .separator()
                    .cut()
                    .copy()
                    .paste()
                    .build()?;
                let window_menu = SubmenuBuilder::new(app, "Window")
                    .minimize()
                    .fullscreen()
                    .separator()
                    .close_window()
                    .build()?;
                let menu = MenuBuilder::new(app)
                    .items(&[&app_menu, &edit_menu, &window_menu])
                    .build()?;
                app.set_menu(menu)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_dir,
            list_subdirs,
            places,
            create_dir,
            rename_item,
            copy_items,
            move_items,
            trash_items,
            open_path,
            open_in_terminal,
            reveal_in_finder,
            preview_text,
            extract_archive,
            extract_entries,
            list_archive,
            quicklook_thumbnail,
            can_self_update
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Jimmy Commander");
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::async_runtime::block_on;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("jc-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn copy_test(sources: Vec<String>, dest: String) -> Result<Vec<String>, String> {
        copy_items(sources, dest, " copy".into()).await
    }

    fn s(path: &Path) -> String {
        show(path)
    }

    /// Runs the archive program inside `dir`.
    fn tar_in(dir: &Path, args: &[&str]) {
        let done = tool(tar_program().0)
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(done.status.success(), "tar {args:?} failed");
    }

    #[test]
    fn places_start_at_home_and_list_each_folder_once() {
        let found = block_on(places());
        assert_eq!(found[0].kind, "home");
        let mut paths: Vec<_> = found.iter().map(|place| place.path.clone()).collect();
        let total = paths.len();
        paths.sort();
        paths.dedup();
        assert_eq!(paths.len(), total);
        #[cfg(target_os = "macos")]
        for favorite in finder_favorites() {
            assert!(found.iter().any(|place| Path::new(&place.path) == favorite));
        }
    }

    #[test]
    fn copy_keeps_both_when_name_is_taken() {
        let dir = scratch("copy");
        fs::write(dir.join("a.txt"), "uno").unwrap();
        let made = block_on(copy_test(vec![s(&dir.join("a.txt"))], s(&dir))).unwrap();
        assert_eq!(made, vec![s(&dir.join("a copy.txt"))]);
        let made = block_on(copy_test(vec![s(&dir.join("a.txt"))], s(&dir))).unwrap();
        assert_eq!(made, vec![s(&dir.join("a copy 2.txt"))]);
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "uno");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn copy_folder_is_recursive_and_refuses_itself() {
        let dir = scratch("tree");
        fs::create_dir_all(dir.join("src/deep")).unwrap();
        fs::write(dir.join("src/deep/f.txt"), "x").unwrap();
        fs::create_dir(dir.join("dst")).unwrap();
        block_on(copy_test(vec![s(&dir.join("src"))], s(&dir.join("dst")))).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("dst/src/deep/f.txt")).unwrap(),
            "x"
        );
        let err = block_on(copy_test(
            vec![s(&dir.join("src"))],
            s(&dir.join("src/deep")),
        ));
        assert!(err.is_err());
        let err = block_on(move_items(
            vec![s(&dir.join("src"))],
            s(&dir.join("src/deep")),
        ));
        assert!(err.is_err());
        assert!(dir.join("src/deep/f.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn move_never_overwrites() {
        let dir = scratch("move");
        fs::create_dir(dir.join("dst")).unwrap();
        fs::write(dir.join("a.txt"), "nuevo").unwrap();
        fs::write(dir.join("dst/a.txt"), "viejo").unwrap();
        fs::write(dir.join("b.txt"), "b").unwrap();
        assert!(block_on(move_items(vec![s(&dir.join("a.txt"))], s(&dir.join("dst")))).is_err());
        assert_eq!(fs::read_to_string(dir.join("dst/a.txt")).unwrap(), "viejo");
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "nuevo");
        block_on(move_items(vec![s(&dir.join("b.txt"))], s(&dir.join("dst")))).unwrap();
        assert!(!dir.join("b.txt").exists() && dir.join("dst/b.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rename_and_new_folder() {
        let dir = scratch("rename");
        let first = block_on(create_dir(s(&dir), "Nueva carpeta".into())).unwrap();
        let second = block_on(create_dir(s(&dir), "Nueva carpeta".into())).unwrap();
        assert_eq!(first, s(&dir.join("Nueva carpeta")));
        assert_eq!(second, s(&dir.join("Nueva carpeta 2")));
        assert!(block_on(rename_item(first.clone(), "Nueva carpeta 2".into())).is_err());
        assert!(block_on(rename_item(first.clone(), "a/b".into())).is_err());
        let renamed = block_on(rename_item(first, "Fotos".into())).unwrap();
        assert_eq!(renamed, s(&dir.join("Fotos")));
        fs::create_dir(dir.join("Fotos/2026")).unwrap();
        fs::create_dir(dir.join("Nueva carpeta 2/.oculta")).unwrap();
        fs::write(dir.join("Nueva carpeta 2/f.txt"), "x").unwrap();
        let mut tree = block_on(list_subdirs(s(&dir), false)).unwrap();
        tree.sort_by(|a, b| a.name.cmp(&b.name));
        let flags: Vec<_> = tree
            .iter()
            .map(|d| (d.name.as_str(), d.has_children))
            .collect();
        assert_eq!(flags, vec![("Fotos", true), ("Nueva carpeta 2", false)]);
        let shown = block_on(list_subdirs(s(&dir), true)).unwrap();
        assert!(shown.iter().all(|d| d.has_children));
        let listed = block_on(list_dir(s(&dir))).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().all(|e| e.is_dir && !e.hidden));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn preview_text_tells_text_from_binary() {
        let dir = scratch("preview");
        fs::write(dir.join("t.txt"), "hola ñ").unwrap();
        fs::write(dir.join("b.bin"), [0u8, 159, 146, 150]).unwrap();
        fs::write(dir.join("latin1.txt"), [b'a', 0xF1, b'o']).unwrap();
        let text = block_on(preview_text(s(&dir.join("t.txt")))).unwrap();
        assert_eq!(text.as_deref(), Some("hola ñ"));
        assert_eq!(block_on(preview_text(s(&dir.join("b.bin")))).unwrap(), None);
        assert_eq!(
            block_on(preview_text(s(&dir.join("latin1.txt")))).unwrap(),
            None
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn quicklook_gives_up_instead_of_hanging() {
        let started = Instant::now();
        let _ = block_on(quicklook_thumbnail(
            "/System/Applications/Calculator.app".into(),
        ));
        assert!(started.elapsed() < Duration::from_secs(10));
        let dir = scratch("ql");
        fs::write(dir.join("nota.rtf"), r"{\rtf1 hola}").unwrap();
        let png = block_on(quicklook_thumbnail(s(&dir.join("nota.rtf")))).unwrap();
        assert!(Path::new(&png).is_file());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn extract_here_and_into_folder_without_overwriting() {
        let dir = scratch("extract");
        fs::create_dir_all(dir.join("src/sub")).unwrap();
        fs::write(dir.join("src/a.txt"), "zip-a").unwrap();
        fs::write(dir.join("src/sub/b.txt"), "zip-b").unwrap();
        tar_in(
            &dir.join("src"),
            &["-a", "-cf", "../pack.zip", "a.txt", "sub"],
        );
        tar_in(
            &dir.join("src"),
            &["-czf", "../pack.tar.gz", "a.txt", "sub"],
        );
        fs::write(dir.join("note.txt"), "solo").unwrap();
        let mut gz = flate2::write::GzEncoder::new(
            fs::File::create(dir.join("note.txt.gz")).unwrap(),
            flate2::Compression::default(),
        );
        std::io::Write::write_all(&mut gz, b"solo").unwrap();
        gz.finish().unwrap();
        fs::remove_dir_all(dir.join("src")).unwrap();

        // An existing file with the same name as one in the archive must survive.
        fs::write(dir.join("a.txt"), "mine").unwrap();
        let made = block_on(extract_archive(s(&dir.join("pack.zip")), false)).unwrap();
        assert_eq!(made.len(), 2);
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(dir.join("a 2.txt")).unwrap(), "zip-a");
        assert_eq!(fs::read_to_string(dir.join("sub/b.txt")).unwrap(), "zip-b");

        let made = block_on(extract_archive(s(&dir.join("pack.tar.gz")), true)).unwrap();
        assert_eq!(made, vec![s(&dir.join("pack"))]);
        assert_eq!(
            fs::read_to_string(dir.join("pack/sub/b.txt")).unwrap(),
            "zip-b"
        );
        let made = block_on(extract_archive(s(&dir.join("pack.zip")), true)).unwrap();
        assert_eq!(made, vec![s(&dir.join("pack 2"))]);

        let made = block_on(extract_archive(s(&dir.join("note.txt.gz")), false)).unwrap();
        assert_eq!(made, vec![s(&dir.join("note 2.txt"))]);
        assert_eq!(fs::read_to_string(dir.join("note 2.txt")).unwrap(), "solo");

        let listing = block_on(list_archive(s(&dir.join("pack.zip")))).unwrap();
        assert!(!listing.truncated);
        assert!(listing.entries.contains(&"a.txt".to_string()));
        assert!(listing.entries.contains(&"sub/b.txt".to_string()));
        let listing = block_on(list_archive(s(&dir.join("note.txt.gz")))).unwrap();
        assert_eq!(listing.entries, vec!["note.txt".to_string()]);
        fs::write(dir.join("broken.zip"), "not a zip").unwrap();
        assert!(block_on(list_archive(s(&dir.join("broken.zip")))).is_err());
        fs::remove_file(dir.join("broken.zip")).unwrap();

        // A file that is not an archive fails and leaves nothing behind.
        fs::write(dir.join("fake.zip"), "not a zip").unwrap();
        assert!(block_on(extract_archive(s(&dir.join("fake.zip")), true)).is_err());
        assert!(block_on(extract_archive(s(&dir.join("fake.zip")), false)).is_err());
        assert!(!dir.join("fake").exists());
        let leftovers = fs::read_dir(&dir).unwrap().flatten();
        assert!(!leftovers
            .map(|e| e.file_name())
            .any(|n| n.to_string_lossy().starts_with(".jc-extract")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn extract_only_the_chosen_entries() {
        let dir = scratch("pick");
        fs::create_dir_all(dir.join("src/sub/deep")).unwrap();
        fs::write(dir.join("src/a.txt"), "a").unwrap();
        fs::write(dir.join("src/sub/b.txt"), "b").unwrap();
        fs::write(dir.join("src/sub/deep/c [1].txt"), "c").unwrap();
        // Only files are named, so "sub" exists in the archive only as a prefix of other names.
        tar_in(
            &dir.join("src"),
            &[
                "-a",
                "-cf",
                "../pack.zip",
                "a.txt",
                "sub/b.txt",
                "sub/deep/c [1].txt",
            ],
        );
        fs::remove_dir_all(dir.join("src")).unwrap();
        let zip = s(&dir.join("pack.zip"));
        let out = dir.join("out");
        fs::create_dir(&out).unwrap();
        let pick = |entries: &[&str]| {
            block_on(extract_entries(
                zip.clone(),
                entries.iter().map(|e| e.to_string()).collect(),
                s(&out),
            ))
        };

        assert_eq!(pick(&["sub"]).unwrap(), vec![s(&out.join("sub"))]);
        assert_eq!(
            fs::read_to_string(out.join("sub/deep/c [1].txt")).unwrap(),
            "c"
        );
        assert!(!out.join("a.txt").exists());

        let made = pick(&["sub/deep/c [1].txt", "a.txt"]).unwrap();
        assert_eq!(made, vec![s(&out.join("c [1].txt")), s(&out.join("a.txt"))]);
        assert_eq!(pick(&["a.txt"]).unwrap(), vec![s(&out.join("a 2.txt"))]);

        assert!(pick(&["../a.txt"]).is_err());
        assert!(pick(&["/etc/hosts"]).is_err());
        assert!(pick(&["missing.txt"]).is_err());
        let leftovers = fs::read_dir(&out).unwrap().flatten();
        assert!(!leftovers
            .map(|e| e.file_name())
            .any(|n| n.to_string_lossy().starts_with(".jc-")));
        fs::remove_dir_all(dir).unwrap();
    }
}
