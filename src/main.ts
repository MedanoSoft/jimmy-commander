import { invoke } from "@tauri-apps/api/core";

interface Entry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  modified: number;
  hidden: boolean;
}

interface Place {
  name: string;
  path: string;
  kind: "home" | "folder" | "drive";
}

type SortKey = "name" | "modified" | "type" | "size";

interface Pane {
  index: number;
  path: string;
  history: string[];
  hIndex: number;
  entries: Entry[];
  view: Entry[];
  selected: Set<string>;
  anchor: number;
  cursor: number;
  sortKey: SortKey;
  sortAsc: boolean;
  filter: string;
  root: HTMLElement;
  pathEl: HTMLElement;
  colsEl: HTMLElement;
  rowsEl: HTMLElement;
}

interface TreeNode {
  id: number;
  name: string;
  path: string;
  kind: Place["kind"];
  depth: number;
  expanded: boolean;
  children: TreeNode[] | null;
  gapBefore: boolean;
}

interface MenuItem {
  label: string;
  key?: string;
  disabled?: boolean;
  action: () => void;
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const crumbsEl = $("#crumbs");
const addressInput = $<HTMLInputElement>("#address-input");
const filterInput = $<HTMLInputElement>("#filter");
const treeEl = $("#tree");
const panesEl = $("#panes");
const statusEl = $("#status");
const menuEl = $("#menu");
const toastEl = $("#toast");

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });
const dateFmt = new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "short" });
const numFmt = new Intl.NumberFormat("es", { maximumFractionDigits: 1 });

const panes: Pane[] = [];
let active = 0;
let dual = false;
let showHidden = false;
let home = "/";
let clipboard: { paths: string[]; cut: boolean } | null = null;
let renaming = false;
let treeRoots: TreeNode[] = [];
let nextNodeId = 1;
const nodesById = new Map<number, TreeNode>();

// ---------- helpers ----------

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function parentOf(path: string): string | null {
  if (path === "/") return null;
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

function extOf(e: Entry): string {
  const dot = e.name.lastIndexOf(".");
  return dot > 0 ? e.name.slice(dot + 1).toLowerCase() : "";
}

/** macOS bundles are folders on disk but open like files. */
function isPackage(e: Entry): boolean {
  return e.is_dir && e.name.endsWith(".app");
}

function isFolder(e: Entry): boolean {
  return e.is_dir && !isPackage(e);
}

function typeLabel(e: Entry): string {
  if (isPackage(e)) return "Aplicación";
  if (e.is_dir) return "Carpeta de archivos";
  const ext = extOf(e);
  return ext ? `Archivo ${ext.toUpperCase()}` : "Archivo";
}

function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${numFmt.format(value)} ${units[unit]}`;
}

const FOLDER_ICON =
  '<svg class="icon" viewBox="0 0 16 16"><path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.4 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="#e8a923"/><path d="M1.5 6h13v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="#fbd768"/></svg>';
const DRIVE_ICON =
  '<svg class="icon" viewBox="0 0 16 16"><rect x="1.5" y="5" width="13" height="6.5" rx="1.5" fill="#8a94a3"/><circle cx="12" cy="8.25" r="1" fill="#7fe08a"/></svg>';
const HOME_ICON =
  '<svg class="icon" viewBox="0 0 16 16"><path d="M2 7.5 8 2.5l6 5V13a.8.8 0 0 1-.8.8H9.8V10H6.2v3.8H2.8A.8.8 0 0 1 2 13z" fill="#3b8fe0"/></svg>';

const FILE_COLORS: Record<string, string> = {};
for (const [color, exts] of [
  ["#2f9e62", "png jpg jpeg gif webp svg heic bmp tiff ico"],
  ["#8a5cd6", "mp3 wav flac aac m4a mp4 mov mkv avi webm"],
  ["#d1453b", "pdf"],
  ["#b7791f", "zip gz tar rar 7z dmg pkg iso"],
  ["#2b7fd9", "rs ts tsx js jsx json html css py go c h cpp java rb php sh toml yaml yml md sql"],
  ["#1f8f5f", "xls xlsx csv numbers"],
  ["#2f6fd0", "doc docx pages rtf txt"],
] as const) {
  for (const ext of exts.split(" ")) FILE_COLORS[ext] = color;
}

function iconFor(e: Entry): string {
  if (isFolder(e)) return FOLDER_ICON;
  const color = isPackage(e) ? "#d6569b" : (FILE_COLORS[extOf(e)] ?? "#8a8a8a");
  return `<svg class="icon" viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="var(--file-bg)" stroke="${color}"/><path d="M9.5 1.5v3h3" fill="none" stroke="${color}"/><rect x="5.2" y="9.6" width="5.6" height="2.4" rx=".6" fill="${color}"/></svg>`;
}

let toastTimer = 0;
function toast(message: string, isError = false): void {
  toastEl.textContent = message;
  toastEl.classList.toggle("error", isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), isError ? 6000 : 3000);
}

function fail(err: unknown): void {
  toast(String(err), true);
}

function saveState(): void {
  localStorage.setItem(
    "jc-state",
    JSON.stringify({ dual, showHidden, paths: panes.map((p) => p.path) }),
  );
}

// ---------- panes ----------

function createPane(index: number): Pane {
  const root = document.createElement("div");
  root.className = "pane";
  root.dataset.pane = String(index);
  root.innerHTML =
    '<div class="pane-path"></div><div class="cols"></div><div class="rows" tabindex="-1"></div>';
  panesEl.append(root);
  const pane: Pane = {
    index,
    path: "",
    history: [],
    hIndex: -1,
    entries: [],
    view: [],
    selected: new Set(),
    anchor: 0,
    cursor: 0,
    sortKey: "name",
    sortAsc: true,
    filter: "",
    root,
    pathEl: root.querySelector(".pane-path")!,
    colsEl: root.querySelector(".cols")!,
    rowsEl: root.querySelector(".rows")!,
  };

  pane.colsEl.addEventListener("click", (ev) => {
    const key = (ev.target as HTMLElement).closest<HTMLElement>("[data-sort]")?.dataset.sort;
    if (!key) return;
    if (pane.sortKey === key) pane.sortAsc = !pane.sortAsc;
    else {
      pane.sortKey = key as SortKey;
      pane.sortAsc = true;
    }
    computeView(pane);
    renderPane(pane);
  });

  pane.rowsEl.addEventListener("mousedown", (ev) => {
    if ((ev.target as HTMLElement).tagName === "INPUT") return;
    setActive(index);
    if (ev.button !== 0 || ev.ctrlKey) return; // the contextmenu handler takes these
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".row");
    if (!row) {
      if (!ev.metaKey && !ev.shiftKey) pane.selected.clear();
      paint(pane);
      return;
    }
    const i = Number(row.dataset.i);
    const path = pane.view[i].path;
    if (ev.shiftKey) {
      selectRange(pane, pane.anchor, i);
    } else if (ev.metaKey) {
      if (!pane.selected.delete(path)) pane.selected.add(path);
      pane.anchor = i;
    } else {
      pane.selected = new Set([path]);
      pane.anchor = i;
    }
    pane.cursor = i;
    paint(pane);
  });

  pane.rowsEl.addEventListener("dblclick", (ev) => {
    if ((ev.target as HTMLElement).tagName === "INPUT") return;
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".row");
    if (row) void openEntry(pane, pane.view[Number(row.dataset.i)]);
  });

  pane.rowsEl.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    if ((ev.target as HTMLElement).tagName === "INPUT") return;
    setActive(index);
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".row");
    if (row) {
      const i = Number(row.dataset.i);
      const path = pane.view[i].path;
      if (!pane.selected.has(path)) {
        pane.selected = new Set([path]);
        pane.anchor = i;
      }
      pane.cursor = i;
    } else {
      pane.selected.clear();
    }
    paint(pane);
    showMenu(ev.clientX, ev.clientY, row ? itemMenu(pane) : backgroundMenu(pane));
  });

  return pane;
}

function selectRange(pane: Pane, from: number, to: number): void {
  const [lo, hi] = from < to ? [from, to] : [to, from];
  pane.selected = new Set(pane.view.slice(lo, hi + 1).map((e) => e.path));
}

function computeView(pane: Pane): void {
  const needle = pane.filter.trim().toLowerCase();
  const dir = pane.sortAsc ? 1 : -1;
  const byName = (a: Entry, b: Entry) => collator.compare(a.name, b.name);
  pane.view = pane.entries
    .filter((e) => (showHidden || !e.hidden) && (!needle || e.name.toLowerCase().includes(needle)))
    .sort((a, b) => {
      // Folders first, whatever the sort column, like Explorer.
      const folders = Number(isFolder(b)) - Number(isFolder(a));
      if (folders) return folders;
      let cmp = 0;
      if (pane.sortKey === "modified") cmp = a.modified - b.modified;
      else if (pane.sortKey === "size") cmp = a.size - b.size;
      else if (pane.sortKey === "type") cmp = collator.compare(typeLabel(a), typeLabel(b));
      return (cmp || byName(a, b)) * dir;
    });
  const visible = new Set(pane.view.map((e) => e.path));
  for (const path of pane.selected) if (!visible.has(path)) pane.selected.delete(path);
  pane.cursor = Math.max(0, Math.min(pane.cursor, pane.view.length - 1));
}

const COLUMNS: [SortKey, string, string][] = [
  ["name", "Nombre", ""],
  ["modified", "Fecha de modificación", ""],
  ["type", "Tipo", "col-type"],
  ["size", "Tamaño", ""],
];

function renderPane(pane: Pane): void {
  pane.pathEl.innerHTML = `<bdi>${esc(pane.path)}</bdi>`;
  pane.colsEl.innerHTML = COLUMNS.map(([key, label, cls]) => {
    const mark = pane.sortKey === key ? `<span class="sort-mark">${pane.sortAsc ? "▲" : "▼"}</span>` : "";
    return `<div data-sort="${key}" class="${cls}">${label}${mark}</div>`;
  }).join("");

  if (pane.view.length === 0) {
    const why = pane.filter ? "Ningún elemento coincide con el filtro." : "Esta carpeta está vacía.";
    pane.rowsEl.innerHTML = `<div class="empty">${why}</div>`;
  } else {
    pane.rowsEl.innerHTML = pane.view
      .map((e, i) => {
        const date = e.modified ? dateFmt.format(e.modified) : "";
        const size = e.is_dir ? "" : formatSize(e.size);
        return `<div class="row${e.hidden ? " is-hidden" : ""}" data-i="${i}"><div class="cell-name">${iconFor(e)}<span class="name">${esc(e.name)}</span></div><div class="cell-muted">${date}</div><div class="cell-muted col-type">${esc(typeLabel(e))}</div><div class="cell-muted cell-size">${size}</div></div>`;
      })
      .join("");
  }
  paint(pane);
}

/** Applies selection, cursor and cut state to the rows already in the DOM. */
function paint(pane: Pane): void {
  const cut = clipboard?.cut ? new Set(clipboard.paths) : null;
  pane.rowsEl.querySelectorAll<HTMLElement>(".row").forEach((row, i) => {
    const path = pane.view[i].path;
    row.classList.toggle("selected", pane.selected.has(path));
    row.classList.toggle("cursor", i === pane.cursor && pane.selected.size > 0);
    row.classList.toggle("cut", cut?.has(path) ?? false);
  });
  if (pane.index === active) updateChrome();
}

function selectedEntries(pane: Pane): Entry[] {
  return pane.view.filter((e) => pane.selected.has(e.path));
}

/** Re-reads the pane's folder, keeping (or replacing) the selection. */
async function load(pane: Pane, select?: string[]): Promise<void> {
  try {
    pane.entries = await invoke<Entry[]>("list_dir", { path: pane.path });
  } catch (err) {
    // The folder is gone (deleted, unmounted): fall back to the nearest parent.
    const parent = parentOf(pane.path);
    if (parent) await navigate(pane, parent, false);
    else fail(err);
    return;
  }
  if (select) pane.selected = new Set(select);
  computeView(pane);
  if (select?.length) {
    const first = pane.view.findIndex((e) => pane.selected.has(e.path));
    if (first >= 0) pane.cursor = pane.anchor = first;
  }
  renderPane(pane);
  if (select?.length) scrollToCursor(pane);
}

async function navigate(pane: Pane, rawPath: string, push = true, select?: string): Promise<boolean> {
  let path = rawPath.trim();
  if (path === "~" || path.startsWith("~/")) path = home + path.slice(1);
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
  if (!path.startsWith("/")) {
    toast("Escribe una ruta absoluta, por ejemplo /Users o ~/Documents", true);
    return false;
  }
  let entries: Entry[];
  try {
    entries = await invoke<Entry[]>("list_dir", { path });
  } catch (err) {
    fail(err);
    return false;
  }
  if (push && path !== pane.path) {
    pane.history = pane.history.slice(0, pane.hIndex + 1);
    pane.history.push(path);
    pane.hIndex = pane.history.length - 1;
  }
  pane.path = path;
  pane.entries = entries;
  pane.filter = "";
  pane.selected = new Set(select ? [select] : []);
  pane.cursor = pane.anchor = 0;
  computeView(pane);
  if (select) {
    const i = pane.view.findIndex((e) => e.path === select);
    if (i >= 0) pane.cursor = pane.anchor = i;
  }
  renderPane(pane);
  pane.rowsEl.scrollTop = 0;
  if (select) scrollToCursor(pane);
  if (pane.index === active) {
    filterInput.value = "";
    renderCrumbs();
    renderTree();
  }
  saveState();
  return true;
}

function goHistory(pane: Pane, delta: number): void {
  const target = pane.hIndex + delta;
  if (target < 0 || target >= pane.history.length) return;
  const path = pane.history[target];
  void navigate(pane, path, false).then((ok) => {
    if (ok) {
      pane.hIndex = target;
      updateChrome();
    }
  });
}

function goUp(pane: Pane): void {
  const parent = parentOf(pane.path);
  if (parent) void navigate(pane, parent, true, pane.path);
}

async function openEntry(pane: Pane, e: Entry): Promise<void> {
  if (isFolder(e)) {
    await navigate(pane, e.path);
    return;
  }
  try {
    await invoke("open_path", { path: e.path });
  } catch (err) {
    fail(err);
  }
}

function scrollToCursor(pane: Pane): void {
  pane.rowsEl.querySelector(`.row[data-i="${pane.cursor}"]`)?.scrollIntoView({ block: "nearest" });
}

function moveCursor(pane: Pane, to: number, extend: boolean): void {
  if (pane.view.length === 0) return;
  const i = Math.max(0, Math.min(to, pane.view.length - 1));
  if (extend) selectRange(pane, pane.anchor, i);
  else {
    pane.selected = new Set([pane.view[i].path]);
    pane.anchor = i;
  }
  pane.cursor = i;
  paint(pane);
  scrollToCursor(pane);
}

function setActive(index: number): void {
  if (index === 1 && !dual) return;
  const changed = active !== index;
  active = index;
  panes.forEach((p) => p.root.classList.toggle("active", p.index === active));
  if (!changed) return;
  filterInput.value = panes[active].filter;
  panes.forEach(paint);
  renderCrumbs();
  renderTree();
}

async function reloadAll(select?: string[]): Promise<void> {
  const visible = dual ? panes : [panes[0]];
  await Promise.all(visible.map((p) => load(p, p.index === active ? select : undefined)));
  await refreshTree(visible.map((p) => p.path));
}

// ---------- chrome: address bar, commands, status ----------

function renderCrumbs(): void {
  const path = panes[active].path;
  const parts = path.split("/").filter(Boolean);
  let acc = "";
  const crumbs = [`<span class="crumb" data-path="/">Este Mac</span>`];
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push(`<span class="crumb" data-path="${esc(acc)}">${esc(part)}</span>`);
  }
  crumbsEl.innerHTML = crumbs.join('<span class="crumb-sep">›</span>');
  crumbsEl.scrollLeft = crumbsEl.scrollWidth; // keep the deepest folders in view
}

function editAddress(): void {
  crumbsEl.hidden = true;
  addressInput.hidden = false;
  addressInput.value = panes[active].path;
  addressInput.focus();
  addressInput.select();
}

function closeAddress(): void {
  if (addressInput.hidden) return;
  addressInput.hidden = true;
  crumbsEl.hidden = false;
  renderCrumbs();
}

function updateChrome(): void {
  const pane = panes[active];
  const selection = selectedEntries(pane);
  const setDisabled = (sel: string, off: boolean) => (($(sel) as HTMLButtonElement).disabled = off);
  setDisabled("#btn-back", pane.hIndex <= 0);
  setDisabled("#btn-forward", pane.hIndex >= pane.history.length - 1);
  setDisabled("#btn-up", pane.path === "/");
  for (const cmd of ["cut", "copy", "delete", "copy-other", "move-other"]) {
    setDisabled(`[data-cmd="${cmd}"]`, selection.length === 0);
  }
  setDisabled('[data-cmd="rename"]', selection.length !== 1);
  setDisabled('[data-cmd="paste"]', !clipboard);
  $("#btn-hidden").classList.toggle("on", showHidden);
  $("#btn-dual").classList.toggle("on", dual);

  const parts = [`${pane.view.length} ${pane.view.length === 1 ? "elemento" : "elementos"}`];
  if (selection.length) {
    const bytes = selection.reduce((sum, e) => sum + (e.is_dir ? 0 : e.size), 0);
    const files = selection.some((e) => !e.is_dir) ? ` · ${formatSize(bytes)}` : "";
    parts.push(`${selection.length} ${selection.length === 1 ? "seleccionado" : "seleccionados"}${files}`);
  }
  if (clipboard) {
    parts.push(`${clipboard.paths.length} en el portapapeles (${clipboard.cut ? "cortar" : "copiar"})`);
  }
  statusEl.innerHTML = parts.map((p) => `<span>${esc(p)}</span>`).join("");
}

// ---------- tree ----------

function makeNode(name: string, path: string, kind: Place["kind"], depth: number): TreeNode {
  const node: TreeNode = {
    id: nextNodeId++,
    name,
    path,
    kind,
    depth,
    expanded: false,
    children: null,
    gapBefore: false,
  };
  nodesById.set(node.id, node);
  return node;
}

async function loadChildren(node: TreeNode): Promise<void> {
  let entries: Entry[] = [];
  try {
    entries = await invoke<Entry[]>("list_dir", { path: node.path });
  } catch {
    // Unreadable folder: show it as empty rather than failing the tree.
  }
  const previous = new Map((node.children ?? []).map((c) => [c.path, c]));
  node.children = entries
    .filter((e) => isFolder(e) && (showHidden || !e.hidden))
    .sort((a, b) => collator.compare(a.name, b.name))
    .map((e) => previous.get(e.path) ?? makeNode(e.name, e.path, "folder", node.depth + 1));
}

function walkTree(visit: (node: TreeNode) => void, nodes = treeRoots): void {
  for (const node of nodes) {
    visit(node);
    if (node.children) walkTree(visit, node.children);
  }
}

async function refreshTree(paths?: string[]): Promise<void> {
  const stale: TreeNode[] = [];
  walkTree((node) => {
    if (node.children && (!paths || paths.includes(node.path))) stale.push(node);
  });
  await Promise.all(stale.map(loadChildren));
  renderTree();
}

function renderTree(): void {
  const current = panes[active]?.path;
  const html: string[] = [];
  const emit = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.gapBefore) html.push('<div class="tree-gap"></div>');
      const leaf = node.children?.length === 0;
      const icon = node.kind === "home" ? HOME_ICON : node.kind === "drive" ? DRIVE_ICON : FOLDER_ICON;
      html.push(
        `<div class="tree-row${node.path === current ? " current" : ""}" data-id="${node.id}" style="padding-left:${node.depth * 14}px" title="${esc(node.path)}"><span class="twisty${leaf ? " leaf" : ""}">${node.expanded ? "▼" : "▶"}</span>${icon}<span class="tree-label">${esc(node.name)}</span></div>`,
      );
      if (node.expanded && node.children) emit(node.children);
    }
  };
  emit(treeRoots);
  treeEl.innerHTML = html.join("");
}

treeEl.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement;
  const row = target.closest<HTMLElement>(".tree-row");
  const node = row && nodesById.get(Number(row.dataset.id));
  if (!node) return;
  if (target.closest(".twisty")) {
    node.expanded = !node.expanded;
    if (node.expanded && !node.children) void loadChildren(node).then(renderTree);
    else renderTree();
  } else {
    void navigate(panes[active], node.path);
  }
});

treeEl.addEventListener("dblclick", (ev) => {
  const row = (ev.target as HTMLElement).closest<HTMLElement>(".tree-row");
  const node = row && nodesById.get(Number(row.dataset.id));
  if (!node || (ev.target as HTMLElement).closest(".twisty")) return;
  node.expanded = !node.expanded;
  if (node.expanded && !node.children) void loadChildren(node).then(renderTree);
  else renderTree();
});

// ---------- file operations ----------

function copyToClipboard(cut: boolean): void {
  const pane = panes[active];
  const paths = selectedEntries(pane).map((e) => e.path);
  if (!paths.length) return;
  clipboard = { paths, cut };
  panes.forEach(paint);
}

async function transfer(sources: string[], destDir: string, move: boolean): Promise<void> {
  if (!sources.length) return;
  let created: string[] | undefined;
  try {
    created = await invoke<string[]>(move ? "move_items" : "copy_items", { sources, destDir });
  } catch (err) {
    fail(err);
  }
  // Reload even after an error: earlier items in the batch may have gone through.
  await reloadAll(panes[active].path === destDir ? created : undefined);
}

async function paste(): Promise<void> {
  if (!clipboard) return;
  const { paths, cut } = clipboard;
  if (cut) clipboard = null;
  await transfer(paths, panes[active].path, cut);
}

async function toOtherPane(move: boolean): Promise<void> {
  if (!dual) return;
  const from = panes[active];
  const to = panes[1 - active];
  await transfer(
    selectedEntries(from).map((e) => e.path),
    to.path,
    move,
  );
}

async function trashSelection(): Promise<void> {
  const paths = selectedEntries(panes[active]).map((e) => e.path);
  if (!paths.length) return;
  try {
    await invoke("trash_items", { paths });
    toast(paths.length === 1 ? "1 elemento movido a la papelera" : `${paths.length} elementos movidos a la papelera`);
  } catch (err) {
    fail(err);
  }
  if (clipboard) {
    const gone = new Set(paths);
    clipboard.paths = clipboard.paths.filter((p) => !gone.has(p));
    if (!clipboard.paths.length) clipboard = null;
  }
  await reloadAll();
}

async function newFolder(): Promise<void> {
  const pane = panes[active];
  try {
    const path = await invoke<string>("create_dir", { parent: pane.path, name: "Nueva carpeta" });
    if (pane.filter) {
      pane.filter = "";
      filterInput.value = "";
    }
    await reloadAll([path]);
    startRename();
  } catch (err) {
    fail(err);
  }
}

function startRename(): void {
  const pane = panes[active];
  const selection = selectedEntries(pane);
  if (selection.length !== 1 || renaming) return;
  const entry = selection[0];
  const i = pane.view.indexOf(entry);
  const label = pane.rowsEl.querySelector<HTMLElement>(`.row[data-i="${i}"] .name`);
  if (!label) return;
  renaming = true;
  const input = document.createElement("input");
  input.type = "text";
  input.spellcheck = false;
  input.value = entry.name;
  label.replaceWith(input);
  input.focus();
  const dot = entry.name.lastIndexOf(".");
  input.setSelectionRange(0, !entry.is_dir && dot > 0 ? dot : entry.name.length);

  let done = false;
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    renaming = false;
    const newName = input.value.trim();
    if (!commit || !newName || newName === entry.name) {
      renderPane(pane);
      pane.rowsEl.focus();
      return;
    }
    try {
      const path = await invoke<string>("rename_item", { path: entry.path, newName });
      await reloadAll([path]);
    } catch (err) {
      fail(err);
      renderPane(pane);
    }
    pane.rowsEl.focus();
  };
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") void finish(true);
    else if (ev.key === "Escape") void finish(false);
  });
  input.addEventListener("blur", () => void finish(true));
}

async function openSelection(): Promise<void> {
  const pane = panes[active];
  const selection = selectedEntries(pane);
  if (selection.length === 1) return openEntry(pane, selection[0]);
  // Several items: open the files; navigating into several folders at once means nothing.
  for (const e of selection.filter((e) => !isFolder(e)).slice(0, 20)) await openEntry(pane, e);
}

function toggleDual(): void {
  dual = !dual;
  document.body.classList.toggle("dual", dual);
  if (!dual) setActive(0);
  saveState();
  void reloadAll();
}

function toggleHidden(): void {
  showHidden = !showHidden;
  saveState();
  panes.forEach((p) => {
    computeView(p);
    renderPane(p);
  });
  void refreshTree();
}

function setFilter(value: string): void {
  const pane = panes[active];
  pane.filter = value;
  computeView(pane);
  renderPane(pane);
}

const COMMANDS: Record<string, () => void> = {
  "new-folder": () => void newFolder(),
  cut: () => copyToClipboard(true),
  copy: () => copyToClipboard(false),
  paste: () => void paste(),
  rename: startRename,
  delete: () => void trashSelection(),
  "copy-other": () => void toOtherPane(false),
  "move-other": () => void toOtherPane(true),
  "toggle-hidden": toggleHidden,
  "toggle-dual": toggleDual,
};

// ---------- context menu ----------

function shellAction(command: string, path: string): () => void {
  return () => void invoke(command, { path }).catch(fail);
}

function copyPaths(paths: string[]): void {
  navigator.clipboard.writeText(paths.join("\n")).then(
    () => toast("Ruta copiada"),
    () => toast("No se pudo copiar la ruta", true),
  );
}

function itemMenu(pane: Pane): (MenuItem | null)[] {
  const selection = selectedEntries(pane);
  const single = selection.length === 1 ? selection[0] : null;
  const items: (MenuItem | null)[] = [{ label: "Abrir", key: "Intro", action: () => void openSelection() }];
  if (single && isFolder(single)) {
    items.push({ label: "Abrir en Terminal", action: shellAction("open_in_terminal", single.path) });
  }
  if (single) items.push({ label: "Mostrar en Finder", action: shellAction("reveal_in_finder", single.path) });
  items.push(
    null,
    { label: "Cortar", key: "⌘X", action: COMMANDS.cut },
    { label: "Copiar", key: "⌘C", action: COMMANDS.copy },
    { label: "Pegar", key: "⌘V", disabled: !clipboard, action: COMMANDS.paste },
  );
  if (dual) {
    items.push(
      null,
      { label: "Copiar al otro panel", key: "F5", action: COMMANDS["copy-other"] },
      { label: "Mover al otro panel", key: "F6", action: COMMANDS["move-other"] },
    );
  }
  items.push(
    null,
    { label: "Copiar ruta", action: () => copyPaths(selection.map((e) => e.path)) },
    { label: "Cambiar nombre", key: "F2", disabled: !single, action: startRename },
    { label: "Eliminar", key: "⌘⌫", action: COMMANDS.delete },
  );
  return items;
}

function backgroundMenu(pane: Pane): (MenuItem | null)[] {
  return [
    { label: "Nueva carpeta", key: "⌘⇧N", action: COMMANDS["new-folder"] },
    { label: "Pegar", key: "⌘V", disabled: !clipboard, action: COMMANDS.paste },
    null,
    { label: "Actualizar", key: "⌘R", action: () => void reloadAll() },
    { label: "Abrir en Terminal", action: shellAction("open_in_terminal", pane.path) },
    { label: "Mostrar en Finder", action: shellAction("reveal_in_finder", pane.path) },
    { label: "Copiar ruta", action: () => copyPaths([pane.path]) },
  ];
}

let menuItems: (MenuItem | null)[] = [];

function showMenu(x: number, y: number, items: (MenuItem | null)[]): void {
  menuItems = items;
  menuEl.innerHTML = items
    .map((item, i) =>
      item
        ? `<div class="menu-item${item.disabled ? " disabled" : ""}" data-i="${i}"><span>${esc(item.label)}</span><span class="key">${item.key ?? ""}</span></div>`
        : '<div class="menu-sep"></div>',
    )
    .join("");
  menuEl.hidden = false;
  const { offsetWidth: w, offsetHeight: h } = menuEl;
  menuEl.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
  menuEl.style.top = `${Math.max(4, Math.min(y, window.innerHeight - h - 4))}px`;
}

function hideMenu(): void {
  menuEl.hidden = true;
}

menuEl.addEventListener("click", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>(".menu-item");
  if (!el) return;
  hideMenu();
  menuItems[Number(el.dataset.i)]?.action();
});
menuEl.addEventListener("contextmenu", (ev) => ev.preventDefault());
document.addEventListener("mousedown", (ev) => {
  if (!menuEl.hidden && !menuEl.contains(ev.target as Node)) hideMenu();
});
window.addEventListener("blur", hideMenu);

// ---------- toolbar wiring ----------

// Keep keyboard focus on the file list when clicking buttons.
for (const bar of [$("#toolbar"), $("#commands")]) {
  bar.addEventListener("mousedown", (ev) => {
    if ((ev.target as HTMLElement).closest("button")) ev.preventDefault();
  });
}

$("#btn-back").addEventListener("click", () => goHistory(panes[active], -1));
$("#btn-forward").addEventListener("click", () => goHistory(panes[active], 1));
$("#btn-up").addEventListener("click", () => goUp(panes[active]));
$("#btn-refresh").addEventListener("click", () => void reloadAll());

$("#commands").addEventListener("click", (ev) => {
  const cmd = (ev.target as HTMLElement).closest<HTMLElement>("[data-cmd]")?.dataset.cmd;
  if (cmd) COMMANDS[cmd]?.();
});

crumbsEl.addEventListener("click", (ev) => {
  const crumb = (ev.target as HTMLElement).closest<HTMLElement>(".crumb");
  if (crumb) void navigate(panes[active], crumb.dataset.path!);
  else editAddress();
});

addressInput.addEventListener("keydown", (ev) => {
  ev.stopPropagation();
  if (ev.key === "Enter") {
    const value = addressInput.value;
    closeAddress();
    void navigate(panes[active], value);
    panes[active].rowsEl.focus();
  } else if (ev.key === "Escape") {
    closeAddress();
    panes[active].rowsEl.focus();
  }
});
addressInput.addEventListener("blur", closeAddress);

filterInput.addEventListener("input", () => setFilter(filterInput.value));
filterInput.addEventListener("keydown", (ev) => {
  ev.stopPropagation();
  if (ev.key === "Escape") {
    filterInput.value = "";
    setFilter("");
    panes[active].rowsEl.focus();
  } else if (ev.key === "Enter" || ev.key === "ArrowDown") {
    ev.preventDefault();
    panes[active].rowsEl.focus();
    if (panes[active].view.length) moveCursor(panes[active], 0, false);
  }
});

// ---------- keyboard ----------

// Cmd+C/X/V can arrive as a keydown, as a native Edit-menu clipboard event, or both.
let lastClip = { kind: "", at: 0 };
function clipAction(kind: "cut" | "copy" | "paste"): void {
  const now = performance.now();
  if (lastClip.kind === kind && now - lastClip.at < 150) return;
  lastClip = { kind, at: now };
  COMMANDS[kind]();
}

for (const kind of ["cut", "copy", "paste"] as const) {
  document.addEventListener(kind, (ev) => {
    if (ev.target instanceof HTMLInputElement) return; // text editing keeps the real clipboard
    ev.preventDefault();
    clipAction(kind);
  });
}

let typed = "";
let typedTimer = 0;
function typeAhead(char: string): void {
  const pane = panes[active];
  typed += char.toLowerCase();
  clearTimeout(typedTimer);
  typedTimer = window.setTimeout(() => (typed = ""), 800);
  const i = pane.view.findIndex((e) => e.name.toLowerCase().startsWith(typed));
  if (i >= 0) moveCursor(pane, i, false);
}

document.addEventListener("keydown", (ev) => {
  const mod = ev.metaKey || ev.ctrlKey;
  if (ev.target instanceof HTMLInputElement) {
    if (mod && ev.key === "a") {
      ev.preventDefault();
      ev.target.select();
    }
    return;
  }
  if (ev.key === "Escape") {
    hideMenu();
    return;
  }
  const pane = panes[active];
  const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
  const page = Math.max(1, Math.floor(pane.rowsEl.clientHeight / 26) - 1);
  let handled = true;

  if (mod && ev.shiftKey && key === "n") void newFolder();
  else if (mod && ev.shiftKey && ev.code === "Period") toggleHidden();
  else if (mod && key === "a") {
    pane.selected = new Set(pane.view.map((e) => e.path));
    paint(pane);
  } else if (mod && (key === "c" || key === "x" || key === "v")) {
    clipAction(key === "c" ? "copy" : key === "x" ? "cut" : "paste");
  } else if (mod && key === "l") editAddress();
  else if (mod && key === "f") filterInput.focus();
  else if (mod && key === "r") void reloadAll();
  else if (mod && key === "d") toggleDual();
  else if (key === "Delete" || (mod && key === "Backspace")) void trashSelection();
  else if (key === "Backspace" || (ev.altKey && key === "ArrowLeft") || (mod && key === "[")) goHistory(pane, -1);
  else if ((ev.altKey && key === "ArrowRight") || (mod && key === "]")) goHistory(pane, 1);
  else if ((ev.altKey || mod) && key === "ArrowUp") goUp(pane);
  else if (key === "Enter" || (mod && key === "ArrowDown")) void openSelection();
  else if (key === "F2") startRename();
  else if (key === "F5") dual ? void toOtherPane(false) : void reloadAll();
  else if (key === "F6") void toOtherPane(true);
  else if (key === "Tab") {
    if (dual) setActive(1 - active);
  } else if (key === "ArrowDown") moveCursor(pane, pane.selected.size ? pane.cursor + 1 : 0, ev.shiftKey);
  else if (key === "ArrowUp") moveCursor(pane, pane.selected.size ? pane.cursor - 1 : 0, ev.shiftKey);
  else if (key === "PageDown") moveCursor(pane, pane.cursor + page, ev.shiftKey);
  else if (key === "PageUp") moveCursor(pane, pane.cursor - page, ev.shiftKey);
  else if (key === "Home") moveCursor(pane, 0, ev.shiftKey);
  else if (key === "End") moveCursor(pane, pane.view.length - 1, ev.shiftKey);
  else if (!mod && !ev.altKey && ev.key.length === 1 && ev.key !== " ") typeAhead(ev.key);
  else handled = false;

  if (handled) ev.preventDefault();
});

// Pick up changes made by other apps when the window comes back to the front.
window.addEventListener("focus", () => {
  if (!renaming && addressInput.hidden) void reloadAll();
});

// ---------- startup ----------

async function init(): Promise<void> {
  const places = await invoke<Place[]>("places");
  home = places.find((p) => p.kind === "home")?.path ?? "/";
  let firstDrive = true;
  treeRoots = places.map((p) => {
    const node = makeNode(p.name, p.path, p.kind, 0);
    if (p.kind === "drive" && firstDrive) {
      node.gapBefore = true;
      firstDrive = false;
    }
    return node;
  });

  let saved: { dual?: boolean; showHidden?: boolean; paths?: string[] } = {};
  try {
    saved = JSON.parse(localStorage.getItem("jc-state") ?? "{}");
  } catch {
    // Corrupt saved state: start fresh.
  }
  dual = saved.dual === true;
  showHidden = saved.showHidden === true;
  document.body.classList.toggle("dual", dual);

  panes.push(createPane(0), createPane(1));
  panes[0].root.classList.add("active");
  for (const pane of panes) {
    const wanted = saved.paths?.[pane.index];
    if (!wanted || !(await navigate(pane, wanted))) await navigate(pane, home);
  }
  renderCrumbs();
  renderTree();
  updateChrome();
  panes[0].rowsEl.focus();
}

void init().catch(fail);
