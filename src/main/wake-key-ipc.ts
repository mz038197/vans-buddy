// Wires the 喚醒鍵來源 (the 喚醒鍵 and the 聽寫鍵) to the 夥伴核心, the settings JSON and the settings window.
import { app, ipcMain, type WebContents } from "electron";
import path from "node:path";
import type { Buddy } from "../core/buddy";
import { launchHelper } from "./helper-process";
import type { KeySetting, SettingsStore } from "./settings";
import { WakeKeySource } from "./wake-key";

export function wireWakeKey(root: string, buddy: Buddy, settings: SettingsStore): WakeKeySource {
  let detector: WebContents | null = null;
  const source = new WakeKeySource(launchHelper(path.join(root, "helpers", "wake-key.ps1")), {
    down: () => buddy.wakeKeyDown(),
    up: () => buddy.wakeKeyUp(),
    dictationDown: () => buddy.dictationKeyDown(),
    dictationUp: () => buddy.dictationKeyUp(),
    seen: (vk) => detector?.send("settings:key-seen", vk),
    exited: (code, error) => {
      console.error(`wake-key helper exited (${error?.message ?? code}); the 喚醒鍵 and the 聽寫鍵 do not work until the 夥伴 restarts`);
      buddy.wakeKeyLost(settings.load().dictationKey !== null);
    },
  });
  const saved = settings.load();
  source.start(saved.wakeKey, saved.dictationKey);
  // Stop the hook when the 夥伴 ends, so the keys work normally in other programs again.
  app.on("will-quit", () => source.stop());

  const stopDetect = () => {
    if (!detector) return;
    detector = null;
    source.detect(false);
  };
  ipcMain.handle("settings:wake-key", () => settings.load().wakeKey);
  ipcMain.handle("settings:dictation-key", () => settings.load().dictationKey);
  ipcMain.on("settings:detect", (e, on: boolean) => {
    if (!on) return stopDetect();
    detector = e.sender;
    e.sender.once("destroyed", stopDetect);
    source.detect(true);
  });
  const setKey = (which: KeySetting, vk: unknown) => {
    const result = settings.setKey(which, vk);
    if (!result.ok) return result; // refused: detect mode stays on, so the teacher can press another key
    detector = null;
    if (which === "wakeKey") source.setKey(result.key);
    else source.setDictationKey(result.key);
    return result;
  };
  ipcMain.handle("settings:set-wake-key", (_e, vk: unknown) => setKey("wakeKey", vk));
  ipcMain.handle("settings:set-dictation-key", (_e, vk: unknown) => setKey("dictationKey", vk));
  return source;
}
