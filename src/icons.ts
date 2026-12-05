// File-type icons from Material Icon Theme (MIT), the icon set many VS Code users install.
import { fileExtensions, fileNames, light } from "material-icon-theme/dist/material-icons.json";

// Folder icons are left out: folders keep the app's own yellow folder.
const files = import.meta.glob<string>(
  ["/node_modules/material-icon-theme/icons/*.svg", "!**/folder-*.svg"],
  { eager: true, query: "?url", import: "default" },
);

/** Icon name -> URL of its SVG. */
const urls: Record<string, string> = {};
for (const [path, url] of Object.entries(files)) {
  urls[path.slice(path.lastIndexOf("/") + 1, -".svg".length)] = url;
}

type Table = Record<string, string | undefined>;
const byName: Table = fileNames;
const byExt: Table = fileExtensions;
const lightByName: Table = light.fileNames;
const lightByExt: Table = light.fileExtensions;

/** Common extensions the theme has no icon for, mapped to the closest one it has. */
const EXTRA: Table = { pages: "word", numbers: "table", pkg: "disc", mobi: "epub", gcode: "3d" };

const darkMode = window.matchMedia("(prefers-color-scheme: dark)");

/** Calls `callback` when the system switches between light and dark appearance. */
export function onAppearanceChange(callback: () => void): void {
  darkMode.addEventListener("change", callback);
}

/** URL of the icon for a file, chosen by full name first and then by extension. */
export function fileIconUrl(fileName: string): string {
  const name = fileName.toLowerCase();
  // Some icons are too pale for a light background and have a darker variant.
  const isLight = !darkMode.matches;
  let icon = (isLight ? lightByName[name] : undefined) ?? byName[name];
  // Longest extension first, so "x.d.ts" finds "d.ts" before "ts".
  for (let dot = name.indexOf("."); !icon && dot >= 0; dot = name.indexOf(".", dot + 1)) {
    const ext = name.slice(dot + 1);
    icon = (isLight ? lightByExt[ext] : undefined) ?? byExt[ext] ?? EXTRA[ext];
  }
  return urls[icon ?? "file"] ?? urls.file;
}
