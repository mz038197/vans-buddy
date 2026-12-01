// The look of the 夥伴: which picture each state shows. No Electron here, so it can be tested.
import { readFileSync } from "node:fs";
import { PICTURE_STATES, type PictureState, type Settings } from "./settings";

/** The pictures that ship with the 夥伴. `blink` is the eyes-closed copy of `picture`. */
export interface DefaultPictures { picture: string; blink: string }

/** One picture (path or data URL) for the main picture, each state, and the idle blink. */
export interface Look {
  main: string;
  states: Record<PictureState, string>;
  /** The picture for a short blink while idle, or null when there is none. */
  blink: string | null;
}

/**
 * The window style of the 夥伴 (BrowserWindow options without size and position).
 * `focusable: false` makes the window non-activating on Windows: a click or a drag on the 夥伴
 * does not take the foreground from the app the teacher uses, so `press` still goes to PowerPoint.
 * Mouse events (click, drag, right-click menu) still reach the page.
 */
export const BUDDY_WINDOW_STYLE = {
  transparent: true,
  frame: false,
  resizable: false,
  alwaysOnTop: true,
  skipTaskbar: true,
  hasShadow: false,
  focusable: false,
  title: "夥伴",
} as const;

type LookSettings =Pick<Settings, "picture" | "statePictures">;

/** A state without its own picture uses the main picture. The default blink fits only the default picture. */
export function resolveLook(settings: LookSettings, defaults: DefaultPictures): Look {
  const main = settings.picture || defaults.picture;
  const states = {} as Record<PictureState, string>;
  for (const s of PICTURE_STATES) states[s] = settings.statePictures?.[s] || main;
  const blink = main === defaults.picture && states.idle === defaults.picture ? defaults.blink : null;
  return { main, states, blink };
}

/** Like resolveLook, but as data URLs for the 夥伴 page. A file that cannot be read becomes the default picture. */
export function loadLook(settings: LookSettings, defaults: DefaultPictures): Look {
  const look = resolveLook(settings, defaults);
  const fallback = dataUrl(defaults.picture) ?? "";
  const load = (file: string) => dataUrl(file) ?? fallback;
  const states = {} as Record<PictureState, string>;
  for (const s of PICTURE_STATES) states[s] = load(look.states[s]);
  return { main: load(look.main), states, blink: look.blink ? dataUrl(look.blink) : null };
}

function dataUrl(file: string): string | null {
  try {
    return `data:image/png;base64,${readFileSync(file).toString("base64")}`;
  } catch {
    return null;
  }
}
