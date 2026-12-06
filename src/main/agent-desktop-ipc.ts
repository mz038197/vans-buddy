// Wires agent-desktop (操作畫面, #5) to the app life cycle, the settings JSON and the settings window.
import { app, ipcMain } from "electron";
import { AgentDesktop, findAgentDesktop } from "./agent-desktop";
import type { SettingsStore } from "./settings";

export function wireAgentDesktop(settings: SettingsStore): AgentDesktop {
  const desktop = new AgentDesktop({
    exe: findAgentDesktop(),
    overlay: () => settings.load().cursorOverlay,
    language: () => settings.load().language,
  });

  // End the agent-desktop session before the app exits, so the cursor overlay goes away.
  let ended = false;
  app.on("will-quit", (e) => {
    if (ended) return;
    e.preventDefault();
    void desktop.close().catch(() => {}).finally(() => {
      ended = true;
      app.quit();
    });
  });

  ipcMain.handle("settings:cursor-overlay", () => settings.load().cursorOverlay);
  ipcMain.handle("settings:set-cursor-overlay", async (_e, on: boolean) => {
    const value = on === true;
    settings.update({ cursorOverlay: value });
    await desktop.setOverlay(value).catch((err) => console.error(`cursor overlay: ${err instanceof Error ? err.message : err}`));
    return value;
  });
  return desktop;
}
