// The 夥伴分頁 tools of the 夥伴 MCP (ADR-0004): fixed agent-desktop steps on Chrome, with no model turn between them.
// 顯示夥伴分頁 (show_buddy_tab, VC-13). 加入夥伴分頁 (adopt_tab, VC-14) uses the same command port.
// Tests give a fake command port. The real one is AgentDesktop.command().
import { z } from "zod";
import { defineTool, type BuddyTool } from "./buddy-mcp";

/**
 * The agent-desktop command port: runs one agent-desktop command (for example `["list-windows", "--app", "chrome.exe"]`)
 * and returns `data` of its JSON envelope. Rejects with a short reason when the command fails.
 */
export type DesktopCommand = (args: string[]) => Promise<unknown>;

/** The texts of zh-TW Chrome that the 夥伴分頁 tools read. Keep them in this one place. */
export const CHROME_TEXT = {
  app: "chrome.exe",
  /** The note that Chrome adds to the name of a tab in a group, for example ` - 屬於「✅Claude」群組`. */
  groupNote: /\s*-\s*屬於「[^」]*」群組$/,
} as const;

interface WindowInfo {
  id: string;
  title?: string;
}
interface TabMatch {
  name: string;
  ref_id: string;
}

/** The Chrome windows, the focused one first. */
async function chromeWindows(command: DesktopCommand): Promise<WindowInfo[]> {
  const list = ((await command(["list-windows", "--app", CHROME_TEXT.app])) ?? []) as (WindowInfo & { is_focused?: boolean })[];
  return [...list].sort((a, b) => Number(!!b.is_focused) - Number(!!a.is_focused));
}

/** The last tab (the newest) whose title has `title` in it, case ignored. */
async function findTab(command: DesktopCommand, windowId: string, title: string): Promise<TabMatch | null> {
  const data = (await command(["find", "--window-id", windowId, "--role", "tab", "--name", title, "--last"])) as { match?: TabMatch | null };
  return data?.match?.ref_id ? data.match : null;
}

/** The tab title without Chrome's group note. */
export const tabTitle = (name: string) => name.replace(CHROME_TEXT.groupNote, "");

/** Select the tab and bring its Chrome window to the front, on the screen where it is. Returns the tab title. */
export async function showBuddyTab(command: DesktopCommand, title: string): Promise<string> {
  const windows = await chromeWindows(command);
  if (!windows.length) throw new Error("找不到 Chrome 視窗。");
  for (const win of windows) {
    const tab = await findTab(command, win.id, title);
    if (!tab) continue;
    await command(["click", tab.ref_id]);
    // --headed permits the focus change. focus-window does not move or resize the window.
    await command(["focus-window", "--window-id", win.id, "--headed"]);
    return tabTitle(tab.name);
  }
  throw new Error(`Chrome 裡找不到標題有「${title}」的分頁。`);
}

export function buddyTabTools(command: DesktopCommand): BuddyTool[] {
  return [
    defineTool({
      name: "show_buddy_tab",
      description:
        "Show a 夥伴分頁 to the class: bring the Chrome window to the front (it stays on its screen) and select the tab. " +
        "Call it when web work starts, before the Claude in Chrome steps. The class sees each step on the projector.",
      inputSchema: {
        title: z.string().min(1).describe("A part of the 夥伴分頁 title, from tabs_context_mcp, for example 法國鬥牛犬"),
      },
      run: async ({ title }) => `已顯示夥伴分頁「${await showBuddyTab(command, title)}」`,
    }),
  ];
}
