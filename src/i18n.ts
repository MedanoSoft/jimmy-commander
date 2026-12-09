import { isMac, isWin, keys } from "./platform";

export type Lang = "en" | "es";

const en = {
  // toolbar and command bar
  backTitle: "Back (Alt+←)",
  forwardTitle: "Forward (Alt+→)",
  upTitle: "Up one level (Alt+↑)",
  refreshTitle: "Refresh (⌘R)",
  addressTitle: "Click to type a path (⌘L)",
  filterPlaceholder: "Filter (⌘F)",
  newFolder: "New folder",
  newFolderTitle: "New folder (⌘⇧N)",
  cut: "Cut",
  cutTitle: "Cut (⌘X)",
  copy: "Copy",
  copyTitle: "Copy (⌘C)",
  paste: "Paste",
  pasteTitle: "Paste (⌘V)",
  rename: "Rename",
  renameTitle: "Rename (F2)",
  delete: "Delete",
  deleteTitle: "Move to Trash (Delete or ⌘⌫)",
  copyOtherBtn: "F5 Copy →",
  copyOtherTitle: "Copy to the other pane (F5)",
  moveOtherBtn: "F6 Move →",
  moveOtherTitle: "Move to the other pane (F6)",
  hidden: "Hidden",
  hiddenTitle: "Show hidden items (⌘⇧.)",
  preview: "Preview",
  previewTitle: "Preview pane (⌘P)",
  dual: "Dual pane",
  dualTitle: "Dual pane (⌘D)",
  settings: "Settings",
  settingsTitle: "Settings (⌘,)",
  splitterTitle: "Drag to resize; double-click to reset",

  // list
  typeApp: "Application",
  typeFolder: "File folder",
  typeFileExt: "{ext} File",
  typeFile: "File",
  colName: "Name",
  colModified: "Date modified",
  colType: "Type",
  colSize: "Size",
  columnsHint: "Click to sort · drag an edge to resize · right-click to choose columns",
  resetColumns: "Reset columns",
  emptyFilter: "No items match the filter.",
  emptyFolder: "This folder is empty.",
  absPath: "Type an absolute path, for example /Users or ~/Documents",
  thisMac: "This Mac",
  thisComputer: "Computer",

  // status bar
  item1: "1 item",
  itemN: "{n} items",
  selected1: "1 selected",
  selectedN: "{n} selected",
  clipCut: "{n} on the clipboard (cut)",
  clipCopy: "{n} on the clipboard (copy)",

  // file operations
  trashed1: "1 item moved to the Trash",
  trashedN: "{n} items moved to the Trash",
  newFolderName: "New folder",
  copySuffix: " copy",
  extract: "Extract",
  extractHere: "Extract here",
  extractTo: "Extract to “{name}”",
  extractToEach: "Extract each to its own folder",
  extracting: "Extracting…",
  extracted1: "Archive extracted",
  extractedN: "{n} archives extracted",

  // preview
  infoType: "Type",
  infoSize: "Size",
  infoModified: "Modified",
  infoLocation: "Location",
  previewSelected: "{n} items selected",
  previewNone: "Select a file to preview.",
  archiveFirst: "First {n} items (the archive has more)",
  archiveHint: "drag items to a folder to extract them",
  dragExtract: "Extract {what} to “{dest}”",
  extractedItems1: "1 item extracted",
  extractedItemsN: "{n} items extracted",

  // drag and drop
  dragMove: "Move {what} to “{dest}”",
  dragCopy: "Copy {what} to “{dest}”",

  // context menu
  open: "Open",
  keyEnter: "Enter",
  openTerminal: "Open in Terminal",
  revealFinder: "Show in Finder",
  revealExplorer: "Show in File Explorer",
  revealFiles: "Show in file manager",
  copyToOther: "Copy to other pane",
  moveToOther: "Move to other pane",
  copyPath: "Copy path",
  pathCopied: "Path copied",
  pathCopyFailed: "Could not copy the path",
  refresh: "Refresh",

  // places
  "place.home": "Home",
  "place.desktop": "Desktop",
  "place.documents": "Documents",
  "place.downloads": "Downloads",
  "place.pictures": "Pictures",
  "place.applications": "Applications",
  "place.computer": "This Mac",

  // settings
  settingsHeading: "Settings",
  language: "Language",
  appearance: "Appearance",
  close: "Close",
  version: "Version {v}",
  checkUpdates: "Check for updates",
  checkingUpdates: "Checking…",
  upToDate: "You have the latest version.",
  updateCheckFailed: "Could not check for updates.",
  updateAvailable: "Version {v} is available.",
  updateNow: "Update and restart",
  updateDownload: "Download",
  later: "Later",
  updateDownloading: "Downloading the update… {p}%",
  updateInstalling: "Installing the update…",
  updateRestarting: "Restarting…",
  updateFailed: "The update could not be installed.",
};

export type Key = keyof typeof en;

const es: Record<Key, string> = {
  backTitle: "Atrás (Alt+←)",
  forwardTitle: "Adelante (Alt+→)",
  upTitle: "Subir un nivel (Alt+↑)",
  refreshTitle: "Actualizar (⌘R)",
  addressTitle: "Clic para escribir una ruta (⌘L)",
  filterPlaceholder: "Filtrar (⌘F)",
  newFolder: "Nueva carpeta",
  newFolderTitle: "Nueva carpeta (⌘⇧N)",
  cut: "Cortar",
  cutTitle: "Cortar (⌘X)",
  copy: "Copiar",
  copyTitle: "Copiar (⌘C)",
  paste: "Pegar",
  pasteTitle: "Pegar (⌘V)",
  rename: "Cambiar nombre",
  renameTitle: "Cambiar nombre (F2)",
  delete: "Eliminar",
  deleteTitle: "Mover a la papelera (Supr o ⌘⌫)",
  copyOtherBtn: "F5 Copiar →",
  copyOtherTitle: "Copiar al otro panel (F5)",
  moveOtherBtn: "F6 Mover →",
  moveOtherTitle: "Mover al otro panel (F6)",
  hidden: "Ocultos",
  hiddenTitle: "Mostrar elementos ocultos (⌘⇧.)",
  preview: "Vista previa",
  previewTitle: "Panel de vista previa (⌘P)",
  dual: "Doble panel",
  dualTitle: "Doble panel (⌘D)",
  settings: "Ajustes",
  settingsTitle: "Ajustes (⌘,)",
  splitterTitle: "Arrastra para cambiar el tamaño; doble clic para restablecer",

  typeApp: "Aplicación",
  typeFolder: "Carpeta de archivos",
  typeFileExt: "Archivo {ext}",
  typeFile: "Archivo",
  colName: "Nombre",
  colModified: "Fecha de modificación",
  colType: "Tipo",
  colSize: "Tamaño",
  columnsHint: "Clic para ordenar · arrastra un borde para cambiar el ancho · clic derecho para elegir columnas",
  resetColumns: "Restablecer columnas",
  emptyFilter: "Ningún elemento coincide con el filtro.",
  emptyFolder: "Esta carpeta está vacía.",
  absPath: "Escribe una ruta absoluta, por ejemplo /Users o ~/Documents",
  thisMac: "Este Mac",
  thisComputer: "Equipo",

  item1: "1 elemento",
  itemN: "{n} elementos",
  selected1: "1 seleccionado",
  selectedN: "{n} seleccionados",
  clipCut: "{n} en el portapapeles (cortar)",
  clipCopy: "{n} en el portapapeles (copiar)",

  trashed1: "1 elemento movido a la papelera",
  trashedN: "{n} elementos movidos a la papelera",
  newFolderName: "Nueva carpeta",
  copySuffix: " copia",
  extract: "Descomprimir",
  extractHere: "Extraer aquí",
  extractTo: "Extraer en «{name}»",
  extractToEach: "Extraer cada uno en su carpeta",
  extracting: "Descomprimiendo…",
  extracted1: "Archivo descomprimido",
  extractedN: "{n} archivos descomprimidos",

  infoType: "Tipo",
  infoSize: "Tamaño",
  infoModified: "Modificado",
  infoLocation: "Ubicación",
  previewSelected: "{n} elementos seleccionados",
  previewNone: "Selecciona un archivo para obtener una vista previa.",
  archiveFirst: "Primeros {n} elementos (el archivo tiene más)",
  archiveHint: "arrastra elementos a una carpeta para extraerlos",
  dragExtract: "Extraer {what} en «{dest}»",
  extractedItems1: "1 elemento extraído",
  extractedItemsN: "{n} elementos extraídos",

  dragMove: "Mover {what} a «{dest}»",
  dragCopy: "Copiar {what} a «{dest}»",

  open: "Abrir",
  keyEnter: "Intro",
  openTerminal: "Abrir en Terminal",
  revealFinder: "Mostrar en Finder",
  revealExplorer: "Mostrar en el Explorador de archivos",
  revealFiles: "Mostrar en el gestor de archivos",
  copyToOther: "Copiar al otro panel",
  moveToOther: "Mover al otro panel",
  copyPath: "Copiar ruta",
  pathCopied: "Ruta copiada",
  pathCopyFailed: "No se pudo copiar la ruta",
  refresh: "Actualizar",

  "place.home": "Inicio",
  "place.desktop": "Escritorio",
  "place.documents": "Documentos",
  "place.downloads": "Descargas",
  "place.pictures": "Imágenes",
  "place.applications": "Aplicaciones",
  "place.computer": "Este Mac",

  settingsHeading: "Ajustes",
  language: "Idioma",
  appearance: "Apariencia",
  close: "Cerrar",
  version: "Versión {v}",
  checkUpdates: "Buscar actualizaciones",
  checkingUpdates: "Buscando…",
  upToDate: "Tienes la última versión.",
  updateCheckFailed: "No se pudo buscar actualizaciones.",
  updateAvailable: "La versión {v} está disponible.",
  updateNow: "Actualizar y reiniciar",
  updateDownload: "Descargar",
  later: "Más tarde",
  updateDownloading: "Descargando la actualización… {p}%",
  updateInstalling: "Instalando la actualización…",
  updateRestarting: "Reiniciando…",
  updateFailed: "No se pudo instalar la actualización.",
};

const tables: Record<Lang, Record<Key, string>> = { en, es };
let lang: Lang = "en";

export function getLang(): Lang {
  return lang;
}

export function setLang(value: string | undefined): void {
  lang = value === "es" ? "es" : "en";
}

/** Translates `key`, filling `{name}` placeholders from `vars`. */
/** Wording that names a macOS feature, and what to say instead on other systems. */
function forPlatform(key: Key): Key {
  if (isMac) return key;
  if (key === "thisMac" || key === "place.computer") return "thisComputer";
  if (key === "revealFinder") return isWin ? "revealExplorer" : "revealFiles";
  return key;
}

export function t(key: Key, vars?: Record<string, string | number>): string {
  let text = keys(tables[lang][forPlatform(key)]);
  // Windows calls it the Recycle Bin (the Spanish text already fits both).
  if (isWin && lang === "en") text = text.replace(/(the )?Trash/g, "the Recycle Bin");
  return vars ? text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? "")) : text;
}

/** Picks the singular or plural key for `n` and fills `{n}`. */
export function count(n: number, one: Key, many: Key): string {
  return t(n === 1 ? one : many, { n });
}
