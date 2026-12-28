// Wires the 耳機鍵來源 to the 夥伴核心 and the settings JSON.
// One press of the 耳機鍵 is the same as a click on the 夥伴圖案. A double press starts a 聽寫 in the 新版 (ADR 0009),
// and does nothing in the old core (一種聽取, ADR 0006).
import { app, ipcMain } from "electron";
import path from "node:path";
import type { BuddyCore } from "../core/buddy-core";
import { launchHelper } from "./helper-process";
import { EarphoneKeySource } from "./earphone-key";
import type { SettingsStore } from "./settings";

export function wireEarphoneKey(root: string, buddy: BuddyCore, settings: SettingsStore): EarphoneKeySource {
  const source = new EarphoneKeySource(launchHelper(path.join(root, "helpers", "earphone-key.ps1")), {
    pressed: () => buddy.click("earphone key"),
    doublePressed: () => buddy.dictate?.(),
    exited: (code, error) => {
      console.error(`earphone-key helper exited (${error?.message ?? code}); the 耳機鍵 does not work until the 夥伴 restarts`);
      buddy.earphoneKeyLost();
    },
  });
  if (settings.load().earphoneKey) source.start();
  // Stop the helper when the 夥伴 ends, so the earphone controls other players (YouTube) again.
  app.on("will-quit", () => source.stop());

  // The switch in the settings window: save it, then start or stop the helper at once (no restart).
  // stop() is not an unexpected exit, so it does not report the 耳機鍵 as lost.
  ipcMain.handle("settings:earphone-key", () => settings.load().earphoneKey);
  ipcMain.handle("settings:set-earphone-key", (_e, on: unknown) => {
    const next = settings.update({ earphoneKey: on === true }).earphoneKey;
    if (next) source.start();
    else source.stop();
    return next;
  });
  return source;
}
