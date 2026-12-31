// Wires the 夥伴 MCP and the 捷徑清單 to the settings JSON and the settings window.
// Each 組員 has its own server, so the 夥伴 knows who calls. main.ts passes the tools that reach the teacher as `moreTools`, and the 專用 Chrome as `openPage`.
import { app, ipcMain } from "electron";
import { commandNote } from "../core/command-note";
import type { BuddyLanguage } from "../core/language";
import { startBuddyMcp, type BuddyMcp, type BuddyTool, type StopSignal } from "./buddy-mcp";
import { createDeskActions } from "./desk-actions";
import { windowsDeskSystem } from "./desk-system";
import { deskTools } from "./desk-tools";
import { MEMBER_IDS, type MemberId } from "../core/things";
import type { McpServer } from "./acp";
import type { SettingsStore } from "./settings";

export async function wireBuddyMcp(settings: SettingsStore, moreTools: (member: MemberId) => BuddyTool[], openPage: (file: string, stopped?: AbortSignal) => Promise<unknown>, stopSignal?: StopSignal): Promise<(member: MemberId) => McpServer> {
  const shortcuts = () => settings.load().shortcuts;
  const desk = deskTools(createDeskActions(windowsDeskSystem, shortcuts, openPage));
  const servers = new Map<MemberId, BuddyMcp>();
  app.on("will-quit", () => servers.forEach((mcp) => void mcp.close()));
  for (const member of MEMBER_IDS) servers.set(member, await startBuddyMcp([...desk, ...moreTools(member)], stopSignal));

  // Only the settings window writes the 捷徑清單. No MCP tool does.
  ipcMain.handle("settings:shortcuts", () => shortcuts());
  ipcMain.handle("settings:set-shortcuts", (_e, list: unknown) => settings.setShortcuts(list));
  return (member) => servers.get(member)!.entry();
}

/**
 * The note for every text (AcpAgent promptContext): the 夥伴語言 rule of the 指令, then the 捷徑清單 note
 * when the 指令 names a shortcut. Reads the list at every 指令.
 */
export const commandContext = (settings: SettingsStore) => (text: string, language: BuddyLanguage) =>
  commandNote(text, language, settings.load().shortcuts);
