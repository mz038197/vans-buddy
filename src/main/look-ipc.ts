// Wires the look of the 夥伴, 隱私模式, the voice setting and the menu
// to the 夥伴核心, the settings JSON, the 夥伴 page and the settings window.
import { BrowserWindow, dialog, ipcMain, Menu, type Tray } from "electron";
import path from "node:path";
import type { BuddyCore } from "../core/buddy-core";
import type { CallBuddyPorts, VideoSource } from "../core/ports";
import { loadLook } from "./look";
import { TEXT } from "../core/text";
import { buddyMenu, type MenuActions } from "./menu";
import type { PictureClick } from "./picture-click";
import { PICTURE_STATES, type PictureState, type Settings, type SettingsStore } from "./settings";

/** "main" is the main picture; the other names are the states. */
type PictureSlot = "main" | PictureState;
const isSlot = (s: unknown): s is PictureSlot => s === "main" || (PICTURE_STATES as readonly unknown[]).includes(s);

export interface LookWiring {
  root: string;
  buddy: BuddyCore;
  settings: SettingsStore;
  /** For the 視訊 in the menu. */
  screens: CallBuddyPorts["screens"];
  buddyWindow: BrowserWindow;
  tray: Tray;
  /** Gets to know when the menu of the right click opens and closes. */
  picture: PictureClick;
  actions: Omit<MenuActions, "setPrivacyMode">;
}

/** The settings that the settings window shows in its 外觀 and 隱私 parts. */
const lookSettings = (s: Settings) => ({
  picture: s.picture,
  statePictures: s.statePictures,
  privacyMode: s.privacyMode,
  voiceReplies: s.voiceReplies,
});

export function wireLook({ root, buddy, settings, screens, buddyWindow, tray, picture, actions }: LookWiring): void {
  const defaults = {
    picture: path.join(root, "assets", "fadou-superhero.png"),
    blink: path.join(root, "assets", "fadou-superhero-blink.png"),
  };
  const sendLook = () => buddyWindow.webContents.send("buddy:look", loadLook(settings.load(), defaults));

  const { video } = buddy;
  const menu = (cameras: VideoSource[] = []) => {
    const sources = video ? [...screens.list(), ...cameras] : [];
    return Menu.buildFromTemplate(buddyMenu({ ...actions, setPrivacyMode }, settings.load().privacyMode, video && { sources, control: video }));
  };
  // With 視訊, the menu follows the 通話 and the screens of this moment, so the tray gets a new one at each right click.
  const refreshMenu = () => {
    if (!video) tray.setContextMenu(menu());
  };
  if (video) tray.on("right-click", async () => tray.popUpContextMenu(menu(await video.cameras())));

  // Tell the 夥伴核心, the tray and every open settings window about a change.
  const changed = (next: Settings) => {
    buddy.settingsChanged({ privacyMode: next.privacyMode, voiceReplies: next.voiceReplies });
    refreshMenu();
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send("settings:changed", lookSettings(next));
  };
  function setPrivacyMode(on: boolean) {
    changed(settings.update({ privacyMode: on }));
  }

  changed(settings.load());
  buddyWindow.webContents.on("did-finish-load", sendLook);
  ipcMain.on("buddy:menu", async () => {
    picture.menuOpened();
    menu(await video?.cameras()).popup({ window: buddyWindow, callback: () => picture.menuClosed() });
  });

  ipcMain.handle("settings:look", () => lookSettings(settings.load()));
  ipcMain.handle("settings:set-output", (_e, patch: { privacyMode?: unknown; voiceReplies?: unknown }) => {
    const clean: Partial<Settings> = {};
    if (typeof patch?.privacyMode === "boolean") clean.privacyMode = patch.privacyMode;
    if (typeof patch?.voiceReplies === "boolean") clean.voiceReplies = patch.voiceReplies;
    const next = settings.update(clean);
    changed(next);
    return lookSettings(next);
  });
  ipcMain.handle("settings:pick-picture", async (e, slot: unknown) => {
    if (!isSlot(slot)) return lookSettings(settings.load());
    const owner = BrowserWindow.fromWebContents(e.sender);
    const options = { title: TEXT.pickPicture, filters: [{ name: TEXT.pngPictures, extensions: ["png"] }], properties: ["openFile" as const] };
    const r = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (r.canceled || !r.filePaths[0]) return lookSettings(settings.load());
    return setPicture(slot, r.filePaths[0]);
  });
  ipcMain.handle("settings:clear-picture", (_e, slot: unknown) =>
    isSlot(slot) ? setPicture(slot, null) : lookSettings(settings.load()),
  );

  function setPicture(slot: PictureSlot, file: string | null) {
    const current = settings.load();
    const next =
      slot === "main"
        ? settings.update({ picture: file })
        : settings.update({ statePictures: withPicture(current.statePictures, slot, file) });
    sendLook();
    changed(next);
    return lookSettings(next);
  }
}

function withPicture(pictures: Settings["statePictures"], state: PictureState, file: string | null) {
  const next = { ...pictures };
  if (file) next[state] = file;
  else delete next[state];
  return next;
}
