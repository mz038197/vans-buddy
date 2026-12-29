// A gradient border at the edge of the screen that the 前台 starts to see, for a moment: the teacher sees which one it is (ADR 0011).
import { BrowserWindow, screen } from "electron";
import path from "node:path";
import { BUDDY_WINDOW_STYLE } from "./look";

const PAGE = path.join(__dirname, "..", "..", "renderer", "screen-flash.html");
/** The animation of the page is a little shorter. */
const FLASH_MS = 1500;

/** `id`: of the Electron Display. */
export function flashScreen(id: string): void {
  const display = screen.getAllDisplays().find((one) => String(one.id) === id);
  if (!display) return;
  const win = new BrowserWindow({ ...BUDDY_WINDOW_STYLE, ...display.bounds, show: false, enableLargerThanScreen: true });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setBounds(display.bounds); // Windows makes a new window smaller, so that it does not cover the taskbar.
  win.setIgnoreMouseEvents(true);
  win.once("ready-to-show", () => win.showInactive());
  setTimeout(() => win.destroy(), FLASH_MS);
  win.loadFile(PAGE).catch(() => {}); // It was destroyed before.
}
