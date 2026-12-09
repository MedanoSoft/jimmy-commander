import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { fileIconUrl, onAppearanceChange } from "./icons";
import { count, getLang, setLang, t, type Key, type Lang } from "./i18n";
import { isMac, isWin, keys } from "./platform";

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
  kind: "home" | "folder" | "favorite" | "drive" | "volume";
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
  /** Set for the built-in places, whose label follows the language. */
  labelKey: Key | null;
  path: string;
  kind: Place["kind"];
  depth: number;
  expanded: boolean;
  /** False once the folder is known to hold no subfolders: no expand arrow. */
  hasChildren: boolean;
  children: TreeNode[] | null;
  gapBefore: boolean;
}

interface MenuItem {
  label: string;
  key?: string;
  disabled?: boolean;
  action?: () => void;
  children?: MenuItem[];
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const crumbsEl = $("#crumbs");
const addressInput = $<HTMLInputElement>("#address-input");
const filterInput = $<HTMLInputElement>("#filter");
const treeEl = $("#tree");
const panesEl = $("#panes");
const statusEl = $("#status");
const previewEl = $("#preview");
const menuEl = $("#menu");
const toastEl = $("#toast");

let collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
let dateFmt = new Intl.DateTimeFormat("en", { dateStyle: "short", timeStyle: "short" });
let numFmt = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

const panes: Pane[] = [];
let active = 0;
let dual = false;
let showHidden = false;
let preview = false;
/** Appearance theme: "windows" (default), "mac" or "ubuntu". */
let theme = "windows";
/** Panel sizes set by dragging the dividers; a missing key means the stylesheet default. */
let sizes: { tree?: number; preview?: number; split?: number } = {};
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

// Paths always use forward slashes here, on Windows too ("C:/Users/me"); the
// backend converts. A Windows drive root is written "C:/".

/** The top of a tree: "/" or a Windows drive such as "C:/". */
function isRoot(path: string): boolean {
  return path === "/" || /^[A-Za-z]:\/$/.test(path);
}

function parentOf(path: string): string | null {
  if (isRoot(path)) return null;
  const head = path.slice(0, path.lastIndexOf("/"));
  if (head === "") return "/";
  return /^[A-Za-z]:$/.test(head) ? `${head}/` : head;
}

/** Whether `path` is `dir` itself or somewhere inside it. */
function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
}

/** A path from outside the app (typed, or dropped from another program) in our form. */
function normalizePath(path: string): string {
  return isWin ? path.replace(/\\/g, "/") : path;
}

/** URL the webview can load a local file from. */
function assetUrl(path: string): string {
  return convertFileSrc(isWin ? path.replace(/\//g, "\\") : path);
}

/** The key that adds to or removes from a selection: ⌘ on macOS, Ctrl elsewhere. */
function toggleKey(ev: MouseEvent): boolean {
  return isMac ? ev.metaKey : ev.ctrlKey;
}

/** Ctrl+click is a secondary click on macOS only. */
function isSecondaryClick(ev: MouseEvent): boolean {
  return ev.button !== 0 || (isMac && ev.ctrlKey);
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
  if (isPackage(e)) return t("typeApp");
  if (e.is_dir) return t("typeFolder");
  const ext = extOf(e);
  return ext ? t("typeFileExt", { ext: ext.toUpperCase() }) : t("typeFile");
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
  '<svg class="icon" viewBox="0 0 16 16"><path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.4 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" style="fill:var(--folder-back)"/><path d="M1.5 6h13v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" style="fill:var(--folder-front)"/></svg>';
const DRIVE_ICON =
  '<svg class="icon" viewBox="0 0 16 16"><rect x="1.5" y="5" width="13" height="6.5" rx="1.5" fill="#8a94a3"/><circle cx="12" cy="8.25" r="1" fill="#7fe08a"/></svg>';
const HOME_ICON =
  '<svg class="icon" viewBox="0 0 16 16"><path d="M2 7.5 8 2.5l6 5V13a.8.8 0 0 1-.8.8H9.8V10H6.2v3.8H2.8A.8.8 0 0 1 2 13z" fill="#3b8fe0"/></svg>';

const APP_ICON =
  '<svg class="icon" viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="13" height="13" rx="3.2" fill="#3b8fe0"/><path d="M5 11.2 8 4.6l3 6.6M6.1 9h3.8" fill="none" stroke="#fff" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function iconFor(e: Entry): string {
  if (isFolder(e)) return FOLDER_ICON;
  if (isPackage(e)) return APP_ICON;
  return `<img class="icon" src="${esc(fileIconUrl(e.name))}" alt="" draggable="false" />`;
}

let toastTimer = 0;
function toast(message: string, isError = false, sticky = false): void {
  toastEl.textContent = message;
  toastEl.classList.toggle("error", isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = window.setTimeout(() => (toastEl.hidden = true), isError ? 6000 : 3000);
}

function fail(err: unknown): void {
  toast(String(err), true);
}

function saveState(): void {
  localStorage.setItem(
    "jc-state",
    JSON.stringify({ lang: getLang(), theme, columns: columnLayouts, dual, showHidden, preview, sizes, paths: panes.map((p) => p.path) }),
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

  pane.colsEl.addEventListener("mousedown", (ev) => {
    const handle = (ev.target as HTMLElement).closest<HTMLElement>(".col-resize");
    if (!handle || ev.button !== 0) return;
    ev.preventDefault();
    columnDrag = {
      key: handle.dataset.col as SortKey,
      startX: ev.clientX,
      startWidth: handle.parentElement!.offsetWidth,
    };
    document.body.classList.add("resizing");
  });

  pane.colsEl.addEventListener("dblclick", (ev) => {
    const handle = (ev.target as HTMLElement).closest<HTMLElement>(".col-resize");
    if (!handle) return;
    delete columnLayout().widths[handle.dataset.col as SortKey]; // back to the default width
    applyColumns();
    saveState();
  });

  pane.colsEl.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    showMenu(ev.clientX, ev.clientY, columnsMenu());
  });

  pane.colsEl.addEventListener("click", (ev) => {
    // The click that ends a column resize must not also sort.
    if ((ev.target as HTMLElement).closest(".col-resize") || performance.now() - columnDragEndedAt < 250) return;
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
    if (isSecondaryClick(ev)) return; // the contextmenu handler takes these
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".row");
    if (!row) {
      if (!toggleKey(ev) && !ev.shiftKey) pane.selected.clear();
      paint(pane);
      return;
    }
    const i = Number(row.dataset.i);
    const path = pane.view[i].path;
    if (ev.shiftKey) {
      selectRange(pane, pane.anchor, i);
    } else if (toggleKey(ev)) {
      if (!pane.selected.delete(path)) pane.selected.add(path);
      pane.anchor = i;
    } else {
      // Pressing an already selected row may start a drag of the whole selection,
      // so narrowing to this row waits for mouseup.
      const keep = pane.selected.has(path);
      if (!keep) pane.selected = new Set([path]);
      pane.anchor = i;
      press = { pane, x: ev.clientX, y: ev.clientY, collapseTo: keep ? i : null };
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

const COLUMNS: [SortKey, Key][] = [
  ["name", "colName"],
  ["modified", "colModified"],
  ["type", "colType"],
  ["size", "colSize"],
];

interface ColumnLayout {
  /** Widths in px the user set by dragging; a missing key means the default. */
  widths: Partial<Record<SortKey, number>>;
  hidden: Partial<Record<SortKey, boolean>>;
}

/** Single-pane and dual-pane mode each remember their own columns: dual has less room. */
const columnDefaults = (): { single: ColumnLayout; dual: ColumnLayout } => ({
  single: { widths: {}, hidden: {} },
  dual: { widths: { modified: 130, size: 80 }, hidden: { type: true } },
});
let columnLayouts = columnDefaults();
const DEFAULT_WIDTH: Record<SortKey, number | null> = { name: null, modified: 140, type: 150, size: 90 };
const MIN_COLUMN = 60;

function columnLayout(): ColumnLayout {
  return dual ? columnLayouts.dual : columnLayouts.single;
}

function visibleColumns(): [SortKey, Key][] {
  const { hidden } = columnLayout();
  return COLUMNS.filter(([key]) => key === "name" || !hidden[key]);
}

/** Pushes the column widths to CSS; header and rows share the same grid. */
function applyColumns(): void {
  const { widths } = columnLayout();
  const template = visibleColumns().map(([key]) => {
    const width = widths[key] ?? DEFAULT_WIDTH[key];
    // Until it is given a width, Name takes whatever room the other columns leave.
    return width === null ? "minmax(120px, 1fr)" : `${width}px`;
  });
  panesEl.style.setProperty("--cols", template.join(" "));
}

function renderPane(pane: Pane): void {
  const columns = visibleColumns();
  pane.pathEl.innerHTML = `<bdi>${esc(pane.path)}</bdi>`;
  pane.colsEl.title = t("columnsHint");
  pane.colsEl.innerHTML = columns
    .map(([key, label]) => {
      const mark = pane.sortKey === key ? `<span class="sort-mark">${pane.sortAsc ? "▲" : "▼"}</span>` : "";
      return `<div data-sort="${key}"><span class="col-label">${t(label)}</span>${mark}<span class="col-resize" data-col="${key}"></span></div>`;
    })
    .join("");

  if (pane.view.length === 0) {
    const why = pane.filter ? t("emptyFilter") : t("emptyFolder");
    pane.rowsEl.innerHTML = `<div class="empty">${why}</div>`;
  } else {
    pane.rowsEl.innerHTML = pane.view
      .map((e, i) => {
        const cells: Record<SortKey, () => string> = {
          name: () => `<div class="cell-name">${iconFor(e)}<span class="name">${esc(e.name)}</span></div>`,
          modified: () => `<div class="cell-muted">${e.modified ? dateFmt.format(e.modified) : ""}</div>`,
          type: () => `<div class="cell-muted">${esc(typeLabel(e))}</div>`,
          size: () => `<div class="cell-muted cell-size">${e.is_dir ? "" : formatSize(e.size)}</div>`,
        };
        return `<div class="row${e.hidden ? " is-hidden" : ""}" data-i="${i}">${columns.map(([key]) => cells[key]()).join("")}</div>`;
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
  let path = normalizePath(rawPath.trim());
  if (path === "~" || path.startsWith("~/")) path = home + path.slice(1);
  if (/^[A-Za-z]:$/.test(path)) path += "/";
  if (!isRoot(path)) path = path.replace(/\/+$/, "") || "/";
  if (!(isWin ? /^[A-Za-z]:\//.test(path) : path.startsWith("/"))) {
    toast(t("absPath"), true);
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
    void revealInTree(path);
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
  void revealInTree(panes[active].path);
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
  // On Windows the first crumb is the drive ("C:"); elsewhere it is the computer's root.
  const crumbs = isWin ? [] : [`<span class="crumb" data-path="/">${esc(t("thisMac"))}</span>`];
  parts.forEach((part, i) => {
    const isDrive = isWin && i === 0;
    acc += isDrive ? part : `/${part}`;
    crumbs.push(`<span class="crumb" data-path="${esc(isDrive ? `${acc}/` : acc)}">${esc(part)}</span>`);
  });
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
  setDisabled("#btn-up", isRoot(pane.path));
  for (const cmd of ["cut", "copy", "delete", "copy-other", "move-other"]) {
    setDisabled(`[data-cmd="${cmd}"]`, selection.length === 0);
  }
  setDisabled('[data-cmd="rename"]', selection.length !== 1);
  setDisabled('[data-cmd="paste"]', !clipboard);
  $("#btn-hidden").classList.toggle("on", showHidden);
  $("#btn-dual").classList.toggle("on", dual);
  $("#btn-preview").classList.toggle("on", preview);
  schedulePreview();

  const parts = [count(pane.view.length, "item1", "itemN")];
  if (selection.length) {
    const bytes = selection.reduce((sum, e) => sum + (e.is_dir ? 0 : e.size), 0);
    const files = selection.some((e) => !e.is_dir) ? ` · ${formatSize(bytes)}` : "";
    parts.push(count(selection.length, "selected1", "selectedN") + files);
  }
  if (clipboard) {
    parts.push(t(clipboard.cut ? "clipCut" : "clipCopy", { n: clipboard.paths.length }));
  }
  statusEl.innerHTML = parts.map((p) => `<span>${esc(p)}</span>`).join("");
}

// ---------- tree ----------

function makeNode(name: string, path: string, kind: Place["kind"], depth: number): TreeNode {
  const node: TreeNode = {
    id: nextNodeId++,
    name,
    labelKey: null,
    path,
    kind,
    depth,
    expanded: false,
    hasChildren: true,
    children: null,
    gapBefore: false,
  };
  nodesById.set(node.id, node);
  return node;
}

async function loadChildren(node: TreeNode): Promise<void> {
  let dirs: { name: string; path: string; has_children: boolean }[] = [];
  try {
    dirs = await invoke("list_subdirs", { path: node.path, showHidden });
  } catch {
    // Unreadable folder: show it as empty rather than failing the tree.
  }
  const previous = new Map((node.children ?? []).map((c) => [c.path, c]));
  node.children = dirs
    .sort((a, b) => collator.compare(a.name, b.name))
    .map((dir) => {
      const child = previous.get(dir.path) ?? makeNode(dir.name, dir.path, "folder", node.depth + 1);
      child.hasChildren = dir.has_children;
      return child;
    });
  node.hasChildren = node.children.length > 0;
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

let treeHint: TreeNode | null = null;
let revealToken = 0;

/** Expands the tree down to `path` (and `path` itself) so the tree follows the file list. */
async function revealInTree(path: string): Promise<void> {
  const token = ++revealToken;
  const hint = treeHint?.path === path ? treeHint : null;
  treeHint = null;
  const isWithin = (dir: string) => isInside(path, dir);
  // Start from the clicked node, or from the most specific root that contains the path
  // (Documents rather than Home rather than This Mac).
  let node =
    hint ??
    treeRoots.filter((root) => isWithin(root.path)).sort((a, b) => b.path.length - a.path.length)[0];
  while (node) {
    if (!node.children) await loadChildren(node);
    if (token !== revealToken) return; // a newer navigation took over
    node.expanded = node.hasChildren;
    if (node.path === path) break;
    // Stops early when the next folder is not in the tree (hidden, or inside an app).
    node = node.children?.find((child) => isWithin(child.path)) as TreeNode;
  }
  renderTree();
  if (!hint) treeEl.querySelector(".tree-row.current")?.scrollIntoView({ block: "nearest" });
}

function renderTree(): void {
  const current = panes[active]?.path;
  const html: string[] = [];
  const emit = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.gapBefore) html.push('<div class="tree-gap"></div>');
      const leaf = !node.hasChildren;
      const icon = node.kind === "home" ? HOME_ICON : node.kind === "drive" || node.kind === "volume" ? DRIVE_ICON : FOLDER_ICON;
      html.push(
        `<div class="tree-row${node.path === current ? " current" : ""}" data-id="${node.id}" style="padding-left:${node.depth * 14}px" title="${esc(node.path)}"><span class="twisty${leaf ? " leaf" : ""}">${node.expanded ? "▼" : "▶"}</span>${icon}<span class="tree-label">${esc(node.labelKey ? t(node.labelKey) : node.name)}</span></div>`,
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
    treeHint = node; // keep the tree where the user clicked, not at another copy of the folder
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
    created = await invoke<string[]>(move ? "move_items" : "copy_items", {
      sources,
      destDir,
      suffix: t("copySuffix"),
    });
  } catch (err) {
    fail(err);
  }
  // Reload even after an error: earlier items in the batch may have gone through.
  await reloadAll(panes[active].path === destDir ? created : undefined);
  // A drop can land on a tree folder that no pane is showing.
  await refreshTree();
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
  const pane = panes[active];
  const paths = selectedEntries(pane).map((e) => e.path);
  if (!paths.length) return;
  const firstIndex = pane.view.findIndex((e) => pane.selected.has(e.path));
  let deleted = false;
  try {
    await invoke("trash_items", { paths });
    deleted = true;
    toast(count(paths.length, "trashed1", "trashedN"));
  } catch (err) {
    fail(err);
  }
  if (clipboard) {
    const gone = new Set(paths);
    clipboard.paths = clipboard.paths.filter((p) => !gone.has(p));
    if (!clipboard.paths.length) clipboard = null;
  }
  await reloadAll();
  // Land on the item that took the deleted one's place, or the last one if it was at the end.
  if (deleted && panes[active] === pane) moveCursor(pane, firstIndex, false);
}

async function newFolder(): Promise<void> {
  const pane = panes[active];
  try {
    const path = await invoke<string>("create_dir", { parent: pane.path, name: t("newFolderName") });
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
  applyColumns(); // each mode has its own column layout
  panes.forEach(renderPane);
  if (!dual) setActive(0);
  if (dual && preview) togglePreview(); // the two layouts take turns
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
  "toggle-preview": togglePreview,
  settings: openSettings,
};

// ---------- preview pane ----------

const IMAGE_EXTS = new Set("png jpg jpeg gif webp svg bmp ico heic heif tif tiff avif".split(" "));
const VIDEO_EXTS = new Set("mp4 m4v mov webm".split(" "));
const AUDIO_EXTS = new Set("mp3 wav m4a aac flac ogg".split(" "));
/** Formats Quick Look renders better than a raw text dump. */
const QUICKLOOK_FIRST = new Set(
  "pdf doc docx xls xlsx ppt pptx pages numbers key rtf psd ai eps dmg zip epub".split(" "),
);

interface ArchiveNode {
  /** Path as the archive names it, without a trailing slash. */
  path: string;
  isDir: boolean;
  children: Map<string, ArchiveNode>;
}

/** Turns an archive's flat path list into an indented tree, folders first. */
function archiveTree(paths: string[], base: Entry): { html: string; order: string[] } {
  const root: ArchiveNode = { path: "", isDir: true, children: new Map() };
  for (const path of paths) {
    const prefix = path.startsWith("./") ? "./" : ""; // kept: tar matches members by exact name
    const parts = path.split("/").filter((part) => part && part !== ".");
    let node = root;
    parts.forEach((part, i) => {
      // Anything with something below it is a folder, even if the archive never lists it.
      const isDir = i < parts.length - 1 || path.endsWith("/");
      let child = node.children.get(part);
      if (!child) {
        child = { path: prefix + parts.slice(0, i + 1).join("/"), isDir, children: new Map() };
        node.children.set(part, child);
      } else if (isDir) child.isDir = true;
      node = child;
    });
  }
  const order: string[] = [];
  const emit = (node: ArchiveNode, depth: number): string =>
    [...node.children]
      .sort(([an, a], [bn, b]) => Number(b.isDir) - Number(a.isDir) || collator.compare(an, bn))
      .map(([name, child]) => {
        order.push(child.path);
        const icon = iconFor({ ...base, name, is_dir: child.isDir });
        return `<div class="arc-row" data-path="${esc(child.path)}" style="padding-left:${4 + depth * 16}px">${icon}<span>${esc(name)}</span></div>${emit(child, depth + 1)}`;
      })
      .join("");
  return { html: emit(root, 0), order };
}

/** The archive shown in the preview pane and which of its items are selected. */
let arc: { archive: string; order: string[]; selected: Set<string>; anchor: number } | null = null;
let arcPress: { x: number; y: number; collapseTo: string | null } | null = null;

function paintArc(): void {
  previewEl.querySelectorAll<HTMLElement>(".arc-row").forEach((row) => {
    row.classList.toggle("selected", arc?.selected.has(row.dataset.path!) ?? false);
  });
}

previewEl.addEventListener("mousedown", (ev) => {
  const row = (ev.target as HTMLElement).closest<HTMLElement>(".arc-row");
  if (!arc || !row || isSecondaryClick(ev)) return;
  ev.preventDefault();
  const path = row.dataset.path!;
  const i = arc.order.indexOf(path);
  if (ev.shiftKey) {
    const [lo, hi] = arc.anchor < i ? [arc.anchor, i] : [i, arc.anchor];
    arc.selected = new Set(arc.order.slice(lo, hi + 1));
  } else if (toggleKey(ev)) {
    if (!arc.selected.delete(path)) arc.selected.add(path);
    arc.anchor = i;
  } else {
    // As in the file list: a press on a selected row may start a drag of all of them.
    const keep = arc.selected.has(path);
    if (!keep) arc.selected = new Set([path]);
    arc.anchor = i;
    arcPress = { x: ev.clientX, y: ev.clientY, collapseTo: keep ? path : null };
  }
  paintArc();
});

/** Extracts the chosen items of an archive into `destDir` (a drop from the preview pane). */
async function extractEntries(archive: string, entries: string[], destDir: string): Promise<void> {
  // A folder already brings its contents: drop items picked inside a picked folder.
  const picked = entries.filter((e) => !entries.some((dir) => e !== dir && e.startsWith(`${dir}/`)));
  toast(t("extracting"), false, true);
  let created: string[] | undefined;
  let failure: unknown = null;
  try {
    created = await invoke<string[]>("extract_entries", { path: archive, entries: picked, destDir });
  } catch (err) {
    failure = err;
  }
  await reloadAll(panes[active].path === destDir ? created : undefined);
  await refreshTree();
  if (failure !== null) fail(failure);
  else toast(count(picked.length, "extractedItems1", "extractedItemsN"));
}

let previewKey = "";
let previewTimer = 0;
let previewToken = 0;

function schedulePreview(): void {
  if (!preview) return;
  clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => void renderPreview(), 120);
}

function previewInfo(e: Entry): string {
  const rows: [string, string][] = [[t("infoType"), typeLabel(e)]];
  if (!e.is_dir) rows.push([t("infoSize"), formatSize(e.size)]);
  if (e.modified) rows.push([t("infoModified"), dateFmt.format(e.modified)]);
  rows.push([t("infoLocation"), parentOf(e.path) ?? "/"]);
  return `<div class="preview-info"><div class="preview-name">${esc(e.name)}</div>${rows
    .map(([k, v]) => `<div class="preview-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`)
    .join("")}</div>`;
}

async function renderPreview(): Promise<void> {
  const selection = selectedEntries(panes[active]);
  const entry = selection.length === 1 ? selection[0] : null;
  const key = entry ? `${entry.path}|${entry.modified}|${entry.size}` : `#${selection.length}`;
  if (key === previewKey) return;
  previewKey = key;
  const token = ++previewToken;
  arc = null;
  if (!entry) {
    const message = selection.length
      ? t("previewSelected", { n: selection.length })
      : t("previewNone");
    previewEl.innerHTML = `<div class="preview-empty">${esc(message)}</div>`;
    return;
  }
  const info = previewInfo(entry);
  // A newer selection may have replaced this one while its preview was loading.
  const show = (body: string) => {
    if (token === previewToken) previewEl.innerHTML = `<div class="preview-body">${body}</div>${info}`;
  };
  const bigIcon = `<div class="preview-icon">${iconFor(entry)}</div>`;
  const ext = extOf(entry);
  const src = esc(assetUrl(entry.path));

  if (entry.is_dir) return show(bigIcon); // folders and app bundles: Quick Look hangs on apps
  if (isArchive(entry)) {
    show(bigIcon);
    try {
      const listing = await invoke<{ entries: string[]; truncated: boolean }>("list_archive", {
        path: entry.path,
      });
      const tree = archiveTree(listing.entries, entry);
      const n = tree.order.length;
      const head = listing.truncated ? t("archiveFirst", { n }) : count(n, "item1", "itemN");
      show(
        `<div class="arc"><div class="arc-head">${esc(head)} · ${esc(t("archiveHint"))}</div><div class="arc-list">${tree.html}</div></div>`,
      );
      if (token === previewToken) {
        arc = { archive: entry.path, order: tree.order, selected: new Set(), anchor: 0 };
      }
    } catch {
      // Unreadable archive (damaged, encrypted names): the icon and details stay.
    }
    return;
  }
  if (IMAGE_EXTS.has(ext)) return show(`<img src="${src}" alt="" />`);
  if (VIDEO_EXTS.has(ext)) return show(`<video src="${src}" controls preload="metadata"></video>`);
  if (AUDIO_EXTS.has(ext)) return show(`${bigIcon}<audio src="${src}" controls></audio>`);

  show(bigIcon);
  let text: string | null = null;
  if (!QUICKLOOK_FIRST.has(ext)) {
    text = await invoke<string | null>("preview_text", { path: entry.path }).catch(() => null);
  }
  if (text !== null) return show(`<pre>${esc(text)}</pre>`);
  try {
    const png = await invoke<string>("quicklook_thumbnail", { path: entry.path });
    show(`<img src="${esc(assetUrl(png))}" alt="" />`);
  } catch {
    // Nothing can render it: the icon and details stay.
  }
}

function togglePreview(): void {
  preview = !preview;
  document.body.classList.toggle("preview", preview);
  if (preview && dual) toggleDual(); // the two layouts take turns
  previewKey = "";
  if (!preview) previewEl.innerHTML = ""; // also stops any playing media
  saveState();
  updateChrome();
}

// ---------- resizable panels ----------

type SplitKind = "tree" | "preview" | "split";

function applySizes(): void {
  const set = (name: string, value: string | undefined) =>
    value === undefined
      ? document.documentElement.style.removeProperty(name)
      : document.documentElement.style.setProperty(name, value);
  set("--tree-w", sizes.tree === undefined ? undefined : `${sizes.tree}px`);
  set("--preview-w", sizes.preview === undefined ? undefined : `${sizes.preview}px`);
  set("--split", sizes.split === undefined ? undefined : String(sizes.split));
}

function resizeTo(kind: SplitKind, x: number): void {
  const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(value, hi));
  const main = $("main").getBoundingClientRect();
  // Side panels may grow only while the file list keeps a usable width.
  const MIN_LIST = 260;
  if (kind === "tree") {
    const max = main.width - (preview ? previewEl.offsetWidth : 0) - MIN_LIST;
    sizes.tree = Math.round(clamp(x - main.left, 120, Math.max(120, max)));
  } else if (kind === "preview") {
    const max = main.width - treeEl.offsetWidth - MIN_LIST;
    sizes.preview = Math.round(clamp(main.right - x, 180, Math.max(180, max)));
  }
  else {
    const box = panesEl.getBoundingClientRect();
    sizes.split = Number(clamp((x - box.left) / box.width, 0.15, 0.85).toFixed(3));
  }
  applySizes();
}

let resizing: { kind: SplitKind; el: HTMLElement } | null = null;

function endResize(): void {
  if (!resizing) return;
  resizing.el.classList.remove("active");
  resizing = null;
  document.body.classList.remove("resizing");
  saveState();
}

$("main").addEventListener("mousedown", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>(".splitter");
  if (!el || ev.button !== 0) return;
  ev.preventDefault();
  resizing = { kind: el.dataset.split as SplitKind, el };
  el.classList.add("active");
  document.body.classList.add("resizing");
});

$("main").addEventListener("dblclick", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>(".splitter");
  if (!el) return;
  delete sizes[el.dataset.split as SplitKind];
  applySizes();
  saveState();
});

document.addEventListener("mousemove", (ev) => {
  if (resizing) resizeTo(resizing.kind, ev.clientX);
});
document.addEventListener("mouseup", endResize);
window.addEventListener("blur", endResize);

// ---------- drag and drop ----------

interface DropTarget {
  path: string;
  el: HTMLElement;
}

let press: { pane: Pane; x: number; y: number; collapseTo: number | null } | null = null;
let drag: {
  paths: string[];
  ghost: HTMLElement;
  target: string | null;
  copy: boolean;
  /** Set when the items come from an archive's preview: `paths` are names inside it. */
  archive: string | null;
} | null = null;
let highlighted: HTMLElement | null = null;

function setDropHighlight(el: HTMLElement | null): void {
  if (highlighted === el) return;
  highlighted?.classList.remove("drop-target");
  highlighted = el;
  el?.classList.add("drop-target");
}

/** The folder a drop at this point would land in: a folder row, a tree node, or the pane itself. */
function dropTargetAt(x: number, y: number, dragged: string[]): DropTarget | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  const treeRow = el.closest<HTMLElement>(".tree-row");
  if (treeRow) {
    const node = nodesById.get(Number(treeRow.dataset.id));
    return node ? { path: node.path, el: treeRow } : null;
  }
  const paneEl = el.closest<HTMLElement>(".pane");
  if (!paneEl) return null;
  const pane = panes[Number(paneEl.dataset.pane)];
  const row = el.closest<HTMLElement>(".row");
  if (row) {
    const entry = pane.view[Number(row.dataset.i)];
    if (entry && isFolder(entry) && !dragged.includes(entry.path)) return { path: entry.path, el: row };
  }
  return { path: pane.path, el: pane.rowsEl };
}

/** The drive or mounted volume a path is on, to tell a move from a copy when dragging. */
function volumeOf(path: string): string {
  if (isWin) return path.slice(0, 3);
  const mount = isMac ? /^\/Volumes\/[^/]+/ : /^\/(media|run\/media)\/[^/]+\/[^/]+|^\/mnt\/[^/]+/;
  return mount.exec(path)?.[0] ?? "/";
}

function baseName(path: string): string {
  if (path === "/") return t("thisMac");
  return isRoot(path) ? path.slice(0, 2) : path.slice(path.lastIndexOf("/") + 1);
}

function autoScroll(x: number, y: number): void {
  const rows = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>(".rows, #tree");
  if (!rows) return;
  const box = rows.getBoundingClientRect();
  if (y < box.top + 28) rows.scrollTop -= 14;
  else if (y > box.bottom - 28) rows.scrollTop += 14;
}

function updateDrag(ev: MouseEvent): void {
  if (!drag) return;
  drag.ghost.style.left = `${ev.clientX + 14}px`;
  drag.ghost.style.top = `${ev.clientY + 16}px`;
  autoScroll(ev.clientX, ev.clientY);
  const what = drag.paths.length === 1 ? baseName(drag.paths[0]) : count(drag.paths.length, "item1", "itemN");
  const target = dropTargetAt(ev.clientX, ev.clientY, drag.archive ? [] : drag.paths);
  drag.target = null;
  if (target && drag.archive) {
    drag.target = target.path;
    setDropHighlight(target.el);
    drag.ghost.textContent = t("dragExtract", { what, dest: baseName(target.path) });
    return;
  }
  if (target) {
    // Like Explorer: move within a volume, copy across volumes; Option forces a copy.
    drag.copy = ev.altKey || volumeOf(target.path) !== volumeOf(drag.paths[0]);
    const intoItself = drag.paths.some((p) => isInside(target.path, p));
    const alreadyThere = !drag.copy && drag.paths.every((p) => parentOf(p) === target.path);
    if (!intoItself && !alreadyThere) {
      drag.target = target.path;
      setDropHighlight(target.el);
      drag.ghost.textContent = t(drag.copy ? "dragCopy" : "dragMove", { what, dest: baseName(target.path) });
      return;
    }
  }
  setDropHighlight(null);
  drag.ghost.textContent = what;
}

function endDrag(): void {
  press = null;
  arcPress = null;
  if (!drag) return;
  drag.ghost.remove();
  drag = null;
  setDropHighlight(null);
  document.body.classList.remove("dragging");
}

document.addEventListener("mousemove", (ev) => {
  const origin = press ?? arcPress;
  if (!origin) return;
  if (!drag) {
    if (Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) < 6) return;
    const archive = !press && arc ? arc.archive : null;
    const chosen = arc?.selected ?? new Set<string>();
    const paths = press
      ? selectedEntries(press.pane).map((e) => e.path)
      : (arc?.order.filter((path) => chosen.has(path)) ?? []);
    if (!paths.length || renaming) {
      press = null;
      arcPress = null;
      return;
    }
    const ghost = document.createElement("div");
    ghost.id = "drag-ghost";
    document.body.append(ghost);
    document.body.classList.add("dragging");
    drag = { paths, ghost, target: null, copy: archive !== null, archive };
  }
  updateDrag(ev);
});

document.addEventListener("mouseup", () => {
  if (drag) {
    const { paths, target, copy, archive } = drag;
    endDrag();
    if (target) void (archive ? extractEntries(archive, paths, target) : transfer(paths, target, !copy));
    return;
  }
  if (press && press.collapseTo !== null) {
    const { pane, collapseTo } = press;
    const entry = pane.view[collapseTo];
    if (entry) {
      pane.selected = new Set([entry.path]);
      paint(pane);
    }
  }
  if (arc && arcPress?.collapseTo) {
    arc.selected = new Set([arcPress.collapseTo]);
    paintArc();
  }
  press = null;
  arcPress = null;
});

window.addEventListener("blur", endDrag);

// Files dragged in from Finder or other apps: always a copy, never a move.
void getCurrentWebview().onDragDropEvent((event) => {
  const payload = event.payload;
  if (payload.type === "leave") {
    setDropHighlight(null);
    return;
  }
  const x = payload.position.x / window.devicePixelRatio;
  const y = payload.position.y / window.devicePixelRatio;
  const target = dropTargetAt(x, y, []);
  if (payload.type === "drop") {
    setDropHighlight(null);
    if (target && payload.paths.length) void transfer(payload.paths.map(normalizePath), target.path, false);
  } else {
    setDropHighlight(target?.el ?? null);
  }
});

// ---------- archives ----------

const ARCHIVE_RE = /\.(zip|tar|tgz|tbz2?|txz|7z|rar|gz|bz2|iso|cpio)$|\.tar\.(xz|zst)$/i;

function isArchive(e: Entry): boolean {
  return !e.is_dir && ARCHIVE_RE.test(e.name);
}

/** Archive name without its extension; mirrors `archive_stem` in the backend. */
function archiveStem(name: string): string {
  const double = /\.tar\.(gz|bz2|xz|zst)$/i.exec(name);
  if (double && double.index > 0) return name.slice(0, double.index);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

async function extractSelection(intoFolder: boolean): Promise<void> {
  const archives = selectedEntries(panes[active]).filter(isArchive);
  if (!archives.length) return;
  toast(t("extracting"), false, true);
  const created: string[] = [];
  let failure: unknown = null;
  for (const archive of archives) {
    try {
      created.push(...(await invoke<string[]>("extract_archive", { path: archive.path, intoFolder })));
    } catch (err) {
      failure = err;
      break;
    }
  }
  await reloadAll(created.length ? created : undefined);
  if (failure !== null) fail(failure);
  else toast(count(archives.length, "extracted1", "extractedN"));
}

// ---------- language and settings ----------

const settingsEl = $("#settings");
const langSelect = $<HTMLSelectElement>("#lang");
const themeSelect = $<HTMLSelectElement>("#theme");

/** Fills every static label, tooltip and placeholder from the current language. */
function applyLanguage(): void {
  const lang = getLang();
  document.documentElement.lang = lang;
  collator = new Intl.Collator(lang, { numeric: true, sensitivity: "base" });
  dateFmt = new Intl.DateTimeFormat(lang, { dateStyle: "short", timeStyle: "short" });
  numFmt = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n as Key);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle as Key);
  });
  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder as Key);
  });
  renderUpdate();
}

function changeLanguage(lang: Lang): void {
  setLang(lang);
  applyLanguage();
  panes.forEach((p) => {
    computeView(p); // sort order and type names depend on the language
    renderPane(p);
  });
  renderCrumbs();
  renderTree();
  previewKey = "";
  updateChrome();
  saveState();
}

function applyTheme(value: string | undefined): void {
  theme = value === "mac" || value === "ubuntu" ? value : "windows";
  document.documentElement.dataset.theme = theme;
}

// ---------- updates ----------

const RELEASES_URL = "https://github.com/jimmyalcala/jimmy-commander/releases/latest";
const updateEl = $("#update");
const updateText = $("#update-text");
const updateInstall = $<HTMLButtonElement>("#update-install");
const updateLater = $<HTMLButtonElement>("#update-later");
const updateStatus = $("#update-status");
const versionLabel = $("#version-label");

let appVersion = "";
/** False when the system's package manager owns this copy (a .deb or .rpm install). */
let canSelfUpdate = true;
let pendingUpdate: Update | null = null;
/** What the settings dialog says about the last check; a key so it follows the language. */
let checkResult: Key | null = null;
/** While an update installs: the step shown, and how much has been downloaded. */
let updateStep: { key: Key; percent: number } | null = null;

function renderUpdate(): void {
  versionLabel.textContent = t("version", { v: appVersion });
  updateStatus.textContent = checkResult ? t(checkResult, { v: pendingUpdate?.version ?? "" }) : "";
  updateEl.hidden = !pendingUpdate;
  if (!pendingUpdate) return;
  updateText.textContent = updateStep
    ? t(updateStep.key, { p: updateStep.percent })
    : t("updateAvailable", { v: pendingUpdate.version });
  updateInstall.textContent = t(canSelfUpdate ? "updateNow" : "updateDownload");
  updateInstall.hidden = updateLater.hidden = updateStep !== null && updateStep.key !== "updateFailed";
}

/** Looks for a newer release. A check made at startup stays quiet unless it finds one. */
async function checkForUpdates(manual: boolean): Promise<void> {
  if (updateStep && updateStep.key !== "updateFailed") return;
  if (manual) {
    checkResult = "checkingUpdates";
    renderUpdate();
  }
  try {
    pendingUpdate = await check();
    updateStep = null;
    if (manual) checkResult = pendingUpdate ? "updateAvailable" : "upToDate";
  } catch {
    if (manual) checkResult = "updateCheckFailed";
  }
  renderUpdate();
}

async function installUpdate(): Promise<void> {
  const update = pendingUpdate;
  if (!update) return;
  if (!canSelfUpdate) {
    void invoke("open_path", { path: RELEASES_URL }).catch(fail);
    return;
  }
  updateStep = { key: "updateDownloading", percent: 0 };
  renderUpdate();
  try {
    let total = 0;
    let received = 0;
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        received += ev.data.chunkLength;
        updateStep = { key: "updateDownloading", percent: total ? Math.round((received / total) * 100) : 0 };
      } else updateStep = { key: "updateInstalling", percent: 100 };
      renderUpdate();
    });
    updateStep = { key: "updateRestarting", percent: 100 };
    renderUpdate();
    await relaunch();
  } catch (err) {
    updateStep = { key: "updateFailed", percent: 0 };
    renderUpdate();
    fail(err);
  }
}

updateInstall.addEventListener("click", () => void installUpdate());
updateLater.addEventListener("click", () => {
  pendingUpdate = null;
  renderUpdate();
});
$("#check-updates").addEventListener("click", () => void checkForUpdates(true));

function openSettings(): void {
  hideMenu();
  langSelect.value = getLang();
  themeSelect.value = theme;
  settingsEl.hidden = false;
  langSelect.focus();
}

function closeSettings(): void {
  settingsEl.hidden = true;
  checkResult = null;
  panes[active].rowsEl.focus();
}

langSelect.addEventListener("change", () => changeLanguage(langSelect.value as Lang));
themeSelect.addEventListener("change", () => {
  applyTheme(themeSelect.value);
  saveState();
});
$("#settings-close").addEventListener("click", closeSettings);
settingsEl.addEventListener("mousedown", (ev) => {
  if (ev.target === settingsEl) closeSettings();
});

// Some file icons have a separate variant for light backgrounds.
onAppearanceChange(() => {
  panes.forEach(renderPane);
  previewKey = "";
  updateChrome();
});

// ---------- columns ----------

let columnDrag: { key: SortKey; startX: number; startWidth: number } | null = null;
let columnDragEndedAt = 0;

document.addEventListener("mousemove", (ev) => {
  if (!columnDrag) return;
  const width = Math.round(columnDrag.startWidth + ev.clientX - columnDrag.startX);
  columnLayout().widths[columnDrag.key] = Math.max(MIN_COLUMN, width);
  applyColumns();
});

function endColumnDrag(): void {
  if (!columnDrag) return;
  columnDrag = null;
  columnDragEndedAt = performance.now();
  document.body.classList.remove("resizing");
  saveState();
}
document.addEventListener("mouseup", endColumnDrag);
window.addEventListener("blur", endColumnDrag);

function refreshColumns(): void {
  applyColumns();
  panes.forEach(renderPane);
  saveState();
}

/** Header right-click menu: which columns show, and a reset. */
function columnsMenu(): (MenuItem | null)[] {
  const layout = columnLayout();
  const toggles = COLUMNS.filter(([key]) => key !== "name").map(([key, label]): MenuItem => ({
    label: `${layout.hidden[key] ? "\u2003" : "✓"} ${t(label)}`,
    action: () => {
      layout.hidden[key] = !layout.hidden[key];
      refreshColumns();
    },
  }));
  return [
    ...toggles,
    null,
    {
      label: t("resetColumns"),
      action: () => {
        const defaults = columnDefaults();
        if (dual) columnLayouts.dual = defaults.dual;
        else columnLayouts.single = defaults.single;
        refreshColumns();
      },
    },
  ];
}

// ---------- context menu ----------

function shellAction(command: string, path: string): () => void {
  return () => void invoke(command, { path }).catch(fail);
}

function copyPaths(paths: string[]): void {
  navigator.clipboard.writeText(paths.join("\n")).then(
    () => toast(t("pathCopied")),
    () => toast(t("pathCopyFailed"), true),
  );
}

function itemMenu(pane: Pane): (MenuItem | null)[] {
  const selection = selectedEntries(pane);
  const single = selection.length === 1 ? selection[0] : null;
  const items: (MenuItem | null)[] = [{ label: t("open"), key: t("keyEnter"), action: () => void openSelection() }];
  if (single && isFolder(single)) {
    items.push({ label: t("openTerminal"), action: shellAction("open_in_terminal", single.path) });
  }
  if (single) items.push({ label: t("revealFinder"), action: shellAction("reveal_in_finder", single.path) });
  const archives = selection.filter(isArchive);
  if (archives.length && archives.length === selection.length) {
    const toFolder =
      archives.length === 1
        ? t("extractTo", { name: `${archiveStem(archives[0].name)}/` })
        : t("extractToEach");
    items.push(null, {
      label: t("extract"),
      children: [
        { label: t("extractHere"), action: () => void extractSelection(false) },
        { label: toFolder, action: () => void extractSelection(true) },
      ],
    });
  }
  items.push(
    null,
    { label: t("cut"), key: keys("⌘X"), action: COMMANDS.cut },
    { label: t("copy"), key: keys("⌘C"), action: COMMANDS.copy },
    { label: t("paste"), key: keys("⌘V"), disabled: !clipboard, action: COMMANDS.paste },
  );
  if (dual) {
    items.push(
      null,
      { label: t("copyToOther"), key: "F5", action: COMMANDS["copy-other"] },
      { label: t("moveToOther"), key: "F6", action: COMMANDS["move-other"] },
    );
  }
  items.push(
    null,
    { label: t("copyPath"), action: () => copyPaths(selection.map((e) => e.path)) },
    { label: t("rename"), key: "F2", disabled: !single, action: startRename },
    { label: t("delete"), key: keys("⌘⌫"), action: COMMANDS.delete },
  );
  return items;
}

function backgroundMenu(pane: Pane): (MenuItem | null)[] {
  return [
    { label: t("newFolder"), key: keys("⌘⇧N"), action: COMMANDS["new-folder"] },
    { label: t("paste"), key: keys("⌘V"), disabled: !clipboard, action: COMMANDS.paste },
    null,
    { label: t("refresh"), key: keys("⌘R"), action: () => void reloadAll() },
    { label: t("openTerminal"), action: shellAction("open_in_terminal", pane.path) },
    { label: t("revealFinder"), action: shellAction("reveal_in_finder", pane.path) },
    { label: t("copyPath"), action: () => copyPaths([pane.path]) },
  ];
}

let menuItems: (MenuItem | null)[] = [];

function showMenu(x: number, y: number, items: (MenuItem | null)[]): void {
  menuItems = items;
  // `id` is the item's index, or "parent.child" inside a submenu.
  const itemHtml = (item: MenuItem, id: string): string =>
    item.children
      ? `<div class="menu-item has-sub"><span>${esc(item.label)}</span><span class="key">›</span><div class="submenu">${item.children
          .map((child, j) => itemHtml(child, `${id}.${j}`))
          .join("")}</div></div>`
      : `<div class="menu-item${item.disabled ? " disabled" : ""}" data-i="${id}"><span class="label">${esc(item.label)}</span><span class="key">${item.key ?? ""}</span></div>`;
  menuEl.innerHTML = items
    .map((item, i) => (item ? itemHtml(item, String(i)) : '<div class="menu-sep"></div>'))
    .join("");
  menuEl.hidden = false;
  const { offsetWidth: w, offsetHeight: h } = menuEl;
  // Open submenus to the left when there is no room on the right.
  menuEl.classList.toggle("flip", x + w + 300 > window.innerWidth);
  menuEl.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
  menuEl.style.top = `${Math.max(4, Math.min(y, window.innerHeight - h - 4))}px`;
}

function hideMenu(): void {
  menuEl.hidden = true;
}

menuEl.addEventListener("click", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>(".menu-item[data-i]");
  if (!el) return;
  hideMenu();
  const [top, sub] = el.dataset.i!.split(".").map(Number);
  const item = menuItems[top];
  (sub === undefined ? item : item?.children?.[sub])?.action?.();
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
  if (!settingsEl.hidden) {
    if (ev.key === "Escape") closeSettings();
    return;
  }
  if (ev.target instanceof HTMLInputElement) {
    if (mod && ev.key === "a") {
      ev.preventDefault();
      ev.target.select();
    }
    return;
  }
  if (ev.key === "Escape") {
    hideMenu();
    endDrag();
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
  else if (mod && key === "p") togglePreview();
  else if (mod && key === ",") openSettings();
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
  } else if (key === "ArrowDown") moveCursor(pane, pane.selected.size ? pane.cursor + 1 : pane.cursor, ev.shiftKey);
  else if (key === "ArrowUp") moveCursor(pane, pane.selected.size ? pane.cursor - 1 : pane.cursor, ev.shiftKey);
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
    // Volumes and Finder favorites keep their own name; the other places send a key to translate.
    if (p.kind !== "volume" && p.kind !== "favorite") node.labelKey = `place.${p.name}` as Key;
    if ((p.kind === "drive" || p.kind === "volume") && firstDrive) {
      node.gapBefore = true;
      firstDrive = false;
    }
    return node;
  });

  let saved: { dual?: boolean; showHidden?: boolean; preview?: boolean; sizes?: typeof sizes; lang?: string; theme?: string; columns?: unknown; paths?: string[] } =
    {};
  try {
    saved = JSON.parse(localStorage.getItem("jc-state") ?? "{}");
  } catch {
    // Corrupt saved state: start fresh.
  }
  setLang(saved.lang);
  applyTheme(saved.theme);
  dual = saved.dual === true;
  showHidden = saved.showHidden === true;
  document.body.classList.toggle("dual", dual);
  preview = saved.preview === true && !dual;
  document.body.classList.toggle("preview", preview);

  if (saved.sizes && typeof saved.sizes === "object") {
    for (const key of ["tree", "preview", "split"] as const) {
      const value = saved.sizes[key];
      if (typeof value === "number" && Number.isFinite(value)) sizes[key] = value;
    }
  }
  applySizes();

  // Saved column layouts: keep only well-formed widths and flags.
  const savedColumns = saved.columns as Partial<Record<"single" | "dual", Partial<ColumnLayout>>> | undefined;
  for (const mode of ["single", "dual"] as const) {
    const from = savedColumns?.[mode];
    if (!from || typeof from !== "object") continue;
    const layout: ColumnLayout = { widths: {}, hidden: {} };
    for (const [key] of COLUMNS) {
      const width = from.widths?.[key];
      if (typeof width === "number" && Number.isFinite(width)) layout.widths[key] = Math.max(MIN_COLUMN, width);
      if (key !== "name" && from.hidden?.[key] === true) layout.hidden[key] = true;
    }
    columnLayouts[mode] = layout;
  }
  applyColumns();

  panes.push(createPane(0), createPane(1));
  const divider = document.createElement("div");
  divider.className = "splitter dual-only";
  divider.dataset.split = "split";
  divider.dataset.i18nTitle = "splitterTitle";
  panes[0].root.after(divider);
  applyLanguage();
  panes[0].root.classList.add("active");
  for (const pane of panes) {
    const wanted = saved.paths?.[pane.index];
    if (!wanted || !(await navigate(pane, wanted))) await navigate(pane, home);
  }
  renderCrumbs();
  renderTree();
  updateChrome();
  panes[0].rowsEl.focus();

  appVersion = await getVersion().catch(() => "");
  canSelfUpdate = await invoke<boolean>("can_self_update").catch(() => true);
  renderUpdate();
  // Look for a newer version once the window has settled.
  window.setTimeout(() => void checkForUpdates(false), 3000);
}

void init().catch(fail);
