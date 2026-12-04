use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;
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
    #[cfg(not(target_os = "macos"))]
    let _ = link_meta;
    false
}

fn file_name(path: &Path) -> Result<String, String> {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| format!("{}: ruta sin nombre", path.display()))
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
        std::os::unix::fs::symlink(target, dst).map_err(ctx(dst))?;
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
        return Err(format!(
            "No se puede colocar «{}» dentro de sí misma",
            src.display()
        ));
    }
    Ok(())
}

#[tauri::command]
async fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let dir = Path::new(&path);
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
            path: item_path.to_string_lossy().into_owned(),
            is_dir: meta.is_dir(),
            is_symlink,
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified,
        });
    }
    Ok(out)
}

#[tauri::command]
async fn places() -> Vec<Place> {
    let mut out = Vec::new();
    if let Ok(home) = std::env::var("HOME") {
        let home = PathBuf::from(home);
        out.push(Place {
            name: "Inicio".into(),
            path: home.to_string_lossy().into_owned(),
            kind: "home",
        });
        for (label, folder) in [
            ("Escritorio", "Desktop"),
            ("Documentos", "Documents"),
            ("Descargas", "Downloads"),
            ("Imágenes", "Pictures"),
        ] {
            let p = home.join(folder);
            if p.is_dir() {
                out.push(Place {
                    name: label.into(),
                    path: p.to_string_lossy().into_owned(),
                    kind: "folder",
                });
            }
        }
    }
    if Path::new("/Applications").is_dir() {
        out.push(Place {
            name: "Aplicaciones".into(),
            path: "/Applications".into(),
            kind: "folder",
        });
    }
    out.push(Place {
        name: "Este Mac".into(),
        path: "/".into(),
        kind: "drive",
    });
    if let Ok(volumes) = fs::read_dir("/Volumes") {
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
            out.push(Place {
                name,
                path: p.to_string_lossy().into_owned(),
                kind: "drive",
            });
        }
    }
    out
}

#[tauri::command]
async fn create_dir(parent: String, name: String) -> Result<String, String> {
    let parent = Path::new(&parent);
    let target = unique_path(parent, &name, false, "");
    fs::create_dir(&target).map_err(ctx(&target))?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
async fn rename_item(path: String, new_name: String) -> Result<String, String> {
    let src = Path::new(&path);
    let new_name = new_name.trim();
    if new_name.is_empty() || new_name.contains('/') || new_name == "." || new_name == ".." {
        return Err("Nombre no válido".into());
    }
    let old_name = file_name(src)?;
    if old_name == new_name {
        return Ok(path);
    }
    let parent = src
        .parent()
        .ok_or_else(|| format!("{}: sin carpeta contenedora", src.display()))?;
    let target = parent.join(new_name);
    // On a case-insensitive volume a case-only rename "exists" as the same file.
    let case_only = old_name.to_lowercase() == new_name.to_lowercase();
    if exists(&target) && !case_only {
        return Err(format!("Ya existe un elemento llamado «{new_name}»"));
    }
    fs::rename(src, &target).map_err(ctx(src))?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
async fn copy_items(sources: Vec<String>, dest_dir: String) -> Result<Vec<String>, String> {
    let dest_dir = Path::new(&dest_dir);
    let mut created = Vec::new();
    for source in &sources {
        let src = Path::new(source);
        check_not_inside(src, dest_dir)?;
        let name = file_name(src)?;
        let split_ext = !fs::symlink_metadata(src).map_err(ctx(src))?.is_dir();
        let target = unique_path(dest_dir, &name, split_ext, " copia");
        copy_recursive(src, &target)?;
        created.push(target.to_string_lossy().into_owned());
    }
    Ok(created)
}

#[tauri::command]
async fn move_items(sources: Vec<String>, dest_dir: String) -> Result<Vec<String>, String> {
    const EXDEV: i32 = 18;
    let dest_dir = Path::new(&dest_dir);
    let mut moved = Vec::new();
    for source in &sources {
        let src = Path::new(source);
        let target = dest_dir.join(file_name(src)?);
        if src == target {
            continue;
        }
        check_not_inside(src, dest_dir)?;
        if exists(&target) {
            return Err(format!(
                "Ya existe «{}» en el destino; no se sobrescribió",
                target.display()
            ));
        }
        match fs::rename(src, &target) {
            Ok(()) => {}
            Err(err) if err.raw_os_error() == Some(EXDEV) => {
                // Different volume: copy, then remove the original only if the copy succeeded.
                copy_recursive(src, &target)?;
                remove_any(src)?;
            }
            Err(err) => return Err(ctx(src)(err)),
        }
        moved.push(target.to_string_lossy().into_owned());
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
        .map_err(|err| format!("No se pudo mover a la papelera: {err}"))
}

fn run_open(args: &[&str]) -> Result<(), String> {
    let status = Command::new("/usr/bin/open")
        .args(args)
        .status()
        .map_err(|err| format!("No se pudo abrir: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("No se pudo abrir el elemento".into())
    }
}

#[tauri::command]
async fn open_path(path: String) -> Result<(), String> {
    run_open(&[&path])
}

#[tauri::command]
async fn open_in_terminal(path: String) -> Result<(), String> {
    run_open(&["-a", "Terminal", &path])
}

#[tauri::command]
async fn reveal_in_finder(path: String) -> Result<(), String> {
    run_open(&["-R", &path])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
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
            let edit_menu = SubmenuBuilder::new(app, "Edición")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .build()?;
            let window_menu = SubmenuBuilder::new(app, "Ventana")
                .minimize()
                .fullscreen()
                .separator()
                .close_window()
                .build()?;
            let menu = MenuBuilder::new(app)
                .items(&[&app_menu, &edit_menu, &window_menu])
                .build()?;
            app.set_menu(menu)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_dir,
            places,
            create_dir,
            rename_item,
            copy_items,
            move_items,
            trash_items,
            open_path,
            open_in_terminal,
            reveal_in_finder
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Jimmy Commander");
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

    fn s(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn copy_keeps_both_when_name_is_taken() {
        let dir = scratch("copy");
        fs::write(dir.join("a.txt"), "uno").unwrap();
        let made = block_on(copy_items(vec![s(&dir.join("a.txt"))], s(&dir))).unwrap();
        assert_eq!(made, vec![s(&dir.join("a copia.txt"))]);
        let made = block_on(copy_items(vec![s(&dir.join("a.txt"))], s(&dir))).unwrap();
        assert_eq!(made, vec![s(&dir.join("a copia 2.txt"))]);
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "uno");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn copy_folder_is_recursive_and_refuses_itself() {
        let dir = scratch("tree");
        fs::create_dir_all(dir.join("src/deep")).unwrap();
        fs::write(dir.join("src/deep/f.txt"), "x").unwrap();
        fs::create_dir(dir.join("dst")).unwrap();
        block_on(copy_items(vec![s(&dir.join("src"))], s(&dir.join("dst")))).unwrap();
        assert_eq!(fs::read_to_string(dir.join("dst/src/deep/f.txt")).unwrap(), "x");
        let err = block_on(copy_items(vec![s(&dir.join("src"))], s(&dir.join("src/deep"))));
        assert!(err.is_err());
        let err = block_on(move_items(vec![s(&dir.join("src"))], s(&dir.join("src/deep"))));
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
        let listed = block_on(list_dir(s(&dir))).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().all(|e| e.is_dir && !e.hidden));
        fs::remove_dir_all(dir).unwrap();
    }
}
