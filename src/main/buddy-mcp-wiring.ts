// Wires the 夥伴 MCP and the 捷徑清單 to the settings JSON and the settings window.
// main.ts passes the tools that reach the teacher as `moreTools`, and the 專用 Chrome as `openPage`.
import { app, ipcMain } from "electron";
import { commandNote } from "../core/command-note";
import type { BuddyLanguage } from "../core/language";
import { startBuddyMcp, type BuddyMcp, type BuddyTool, type StopSignal } from "./buddy-mcp";
import { createDeskActions } from "./desk-actions";
import { windowsDeskSystem } from "./desk-system";
import { deskTools } from "./desk-tools";
import type { SettingsStore } from "./settings";

export async function wireBuddyMcp(settings: SettingsStore, moreTools: BuddyTool[], openPage: (file: string, stopped?: AbortSignal) => Promise<unknown>, stopSignal?: StopSignal): Promise<BuddyMcp> {
  const shortcuts = () => settings.load().shortcuts;
  const mcp = await startBuddyMcp([...deskTools(createDeskActions(windowsDeskSystem, shortcuts, openPage)), ...moreTools], stopSignal);
  app.on("will-quit", () => void mcp.close());

  // Only the settings window writes the 捷徑清單. No MCP tool does.
  ipcMain.handle("settings:shortcuts", () => shortcuts());
  ipcMain.handle("settings:set-shortcuts", (_e, list: unknown) => settings.setShortcuts(list));
  return mcp;
}

/**
 * The note for every 指令 (AcpAgent promptContext): the 夥伴語言 rule of the 指令, then the 捷徑清單 note
 * when the 指令 names a shortcut. Reads the list at every 指令.
 */
export const commandContext = (settings: SettingsStore) => (text: string, language: BuddyLanguage) =>
  commandNote(text, language, settings.load().shortcuts);
