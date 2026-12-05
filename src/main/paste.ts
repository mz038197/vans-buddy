// Paste (聽寫): put text where the teacher's cursor is, in the window that has the focus now.
// It writes the text to the clipboard, sends Ctrl+V, then puts back the old clipboard content.
// Text, HTML, RTF and a picture come back. Other formats, such as copied files, can be lost.
// After the paste it presses the key of the 結尾口令 (Enter or Shift+Enter), if there is one.
// No automatic test: test it by hand in Word, Google 文件, a chat box and the AI 窗 (see VC-45, VC-61).
import { clipboard, ClipboardItem } from "electron";
import type { PasteEnd } from "../core/heard";

/** The agent-desktop key combo for each end action of a 結尾口令. */
const END_KEYS: Record<PasteEnd, string> = { enter: "return", "shift+enter": "shift+return" };

/** Sends one key combo to the window that has the focus, for example agent-desktop `press ctrl+v --headed`. */
export type PressKeys = (combo: string) => Promise<void>;

/**
 * The target app reads the clipboard after it gets Ctrl+V, a little later. Wait this long before the
 * old content comes back, or the target pastes the old content. A browser (Google 文件) is the slowest.
 */
export const RESTORE_AFTER_MS = 500;

/** The formats that must come back: plain text, formatted text (HTML, RTF from Word) and a picture. */
const KEPT_TYPES = ["text/plain", "text/html", "text/rtf", "image/png"];

/** The old clipboard content, one record of MIME type to data for each clipboard item. */
type Saved = Record<string, Blob>[];

async function save(): Promise<Saved> {
  const saved: Saved = [];
  for (const item of await clipboard.read().catch(() => [])) {
    const data: Record<string, Blob> = {};
    for (const type of item.types) {
      try {
        const value = await item.getType(type);
        if (value instanceof Blob) data[type] = value;
      } catch {
        // A format that the platform lists but cannot give: it is lost.
      }
    }
    if (Object.keys(data).length) saved.push(data);
  }
  return saved;
}

async function restore(saved: Saved): Promise<void> {
  if (!saved.length) return clipboard.clear();
  try {
    await clipboard.write(saved.map((data) => new ClipboardItem(data)));
  } catch {
    // A format that cannot be written back: keep only the formats that matter.
    const kept = saved
      .map((data) => Object.fromEntries(Object.entries(data).filter(([type]) => KEPT_TYPES.includes(type))))
      .filter((data) => Object.keys(data).length);
    if (kept.length) await clipboard.write(kept.map((data) => new ClipboardItem(data)));
    else clipboard.clear();
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The paste port of the 夥伴核心. Rejects when Ctrl+V could not be sent; the old clipboard comes back in every case.
 * With "" as the text it does not paste; it only presses the end key. A failed paste presses no end key.
 */
export function clipboardPaste(press: PressKeys): { paste(text: string, end?: PasteEnd): Promise<void> } {
  return {
    async paste(text, end) {
      if (text) await pasteText(press, text);
      if (end) await press(END_KEYS[end]);
    },
  };
}

async function pasteText(press: PressKeys, text: string): Promise<void> {
  const old = await save();
  await clipboard.writeText(text);
  try {
    await press("ctrl+v");
    await wait(RESTORE_AFTER_MS);
  } finally {
    await restore(old).catch(() => {});
  }
}
