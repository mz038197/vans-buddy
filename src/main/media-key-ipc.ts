// Wires the 耳機鍵來源 to the 夥伴核心 and the settings JSON.
// One press of the 耳機鍵 is the same as a click on the 夥伴圖案.
import { app } from "electron";
import path from "node:path";
import type { Buddy } from "../core/buddy";
import { launchHookHelper } from "./wake-key";
import { MediaKeySource } from "./media-key";
import type { SettingsStore } from "./settings";

export function wireEarphoneKey(root: string, buddy: Buddy, settings: SettingsStore): MediaKeySource {
  const source = new MediaKeySource(launchHookHelper(path.join(root, "helpers", "earphone-key.ps1")), {
    pressed: () => buddy.click(),
    exited: (code) => {
      console.error(`earphone-key helper exited (${code}); the 耳機鍵 does not work until the 夥伴 restarts`);
      buddy.earphoneKeyLost();
    },
  });
  if (settings.load().earphoneKey) source.start();
  // Stop the helper when the 夥伴 ends, so the earphone controls other players (YouTube) again.
  app.on("will-quit", () => source.stop());
  return source;
}
