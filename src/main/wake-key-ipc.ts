// Wires the 喚醒鍵來源 to the 夥伴核心, the settings JSON and the settings window.
import { app, ipcMain, type WebContents } from "electron";
import path from "node:path";
import type { BuddyCore } from "../core/buddy-core";
import { launchHelper } from "./helper-process";
import type { SettingsStore } from "./settings";
import { WakeKeySource } from "./wake-key";

export function wireWakeKey(root: string, buddy: BuddyCore, settings: SettingsStore): WakeKeySource {
  let detector: WebContents | null = null;
  const source = new WakeKeySource(launchHelper(path.join(root, "helpers", "wake-key.ps1")), {
    down: () => buddy.wakeKeyDown(),
    up: () => buddy.wakeKeyUp(),
    seen: (vk) => detector?.send("settings:key-seen", vk),
    exited: (code, error) => {
      console.error(`wake-key helper exited (${error?.message ?? code}); the 喚醒鍵 does not work until the 夥伴 restarts`);
      buddy.wakeKeyLost();
    },
  });
  source.start(settings.load().wakeKey);
  // Stop the hook when the 夥伴 ends, so the key works normally in other programs again.
  app.on("will-quit", () => source.stop());

  const stopDetect = () => {
    if (!detector) return;
    detector = null;
    source.detect(false);
  };
  ipcMain.handle("settings:wake-key", () => settings.load().wakeKey);
  ipcMain.on("settings:detect", (e, on: boolean) => {
    if (!on) return stopDetect();
    detector = e.sender;
    e.sender.once("destroyed", stopDetect);
    source.detect(true);
  });
  ipcMain.handle("settings:set-wake-key", (_e, vk: unknown) => {
    const key = settings.setWakeKey(vk);
    detector = null;
    source.setKey(key);
    return key;
  });
  return source;
}
