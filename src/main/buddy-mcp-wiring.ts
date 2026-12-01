// Wires the 夥伴 MCP and the 捷徑清單 to the settings JSON and the settings window.
// #7 adds its tools (ask_teacher) to the list given to startBuddyMcp() here.
import { app, ipcMain } from "electron";
import { shortcutHint } from "../core/shortcuts";
import { startBuddyMcp, type BuddyMcp, type BuddyTool } from "./buddy-mcp";
import { createDeskActions } from "./desk-actions";
import { windowsDeskSystem } from "./desk-system";
import { deskTools } from "./desk-tools";
import type { SettingsStore } from "./settings";

export async function wireBuddyMcp(settings: SettingsStore, moreTools: BuddyTool[] = []): Promise<BuddyMcp> {
  const shortcuts = () => settings.load().shortcuts;
  const mcp = await startBuddyMcp([...deskTools(createDeskActions(windowsDeskSystem, shortcuts)), ...moreTools]);
  app.on("will-quit", () => void mcp.close());

  // Only the settings window writes the 捷徑清單. No MCP tool does.
  ipcMain.handle("settings:shortcuts", () => shortcuts());
  ipcMain.handle("settings:set-shortcuts", (_e, list: unknown) => settings.setShortcuts(list));
  return mcp;
}

/** The note for a 指令 that names shortcuts (AcpAgent promptContext). Reads the list at every 指令. */
export const shortcutContext = (settings: SettingsStore) => (text: string) => shortcutHint(text, settings.load().shortcuts);
