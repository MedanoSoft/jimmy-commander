// Which system the app is running on, and the wording that depends on it.

export const isMac = /mac/i.test(navigator.platform);
export const isWin = /win/i.test(navigator.platform);

/** Shortcut text is written for macOS ("⌘⇧N"); elsewhere it reads "Ctrl+Shift+N". */
export function keys(text: string): string {
  if (isMac) return text;
  return text.replace(/⌘⇧/g, "Ctrl+Shift+").replace(/⌘⌫/g, "Ctrl+Backspace").replace(/⌘/g, "Ctrl+");
}
