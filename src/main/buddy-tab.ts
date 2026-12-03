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
  groupNote: /\s*-\s*屬於「([^」]*)」群組$/,
  /** The item of the tab context menu that opens the group submenu. Only a tab in no group has it. */
  addToGroup: "將分頁加入群組",
  /** The item of the tab context menu of a tab in a group that takes the tab out of the group. */
  removeFromGroup: "從群組中移除",
  /**
   * The name of the 夥伴 group: the tab group of the live Claude in Chrome session, exactly 「Claude」.
   * A group with a mark in front (「✅Claude」) belongs to a finished session, and Claude in Chrome does not see it.
   */
  buddyGroup: "Claude",
} as const;

interface WindowInfo {
  id: string;
  title?: string;
  is_focused?: boolean;
}
interface TabMatch {
  name: string;
  ref_id: string;
}

/** The Chrome windows, the focused one first. */
async function chromeWindows(command: DesktopCommand): Promise<WindowInfo[]> {
  const list = ((await command(["list-windows", "--app", CHROME_TEXT.app])) ?? []) as WindowInfo[];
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

/** adopt_tab gives up after this time. */
export const ADOPT_LIMIT_MS = 5_000;

export interface AdoptResult {
  /** The tab title without Chrome's group note. */
  title: string;
  /** True when the tab was in the 夥伴 group before. */
  already: boolean;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MenuItem {
  name: string;
  ref_id: string;
}

/** The tab in the front of a window: the selected tab. */
async function selectedTab(command: DesktopCommand, windowId: string): Promise<TabMatch | null> {
  const data = (await command(["find", "--window-id", windowId, "--role", "tab", "--state", "selected", "--first"])) as { match?: TabMatch | null };
  return data?.match?.ref_id ? data.match : null;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The items of the open Chrome menu (the innermost one). A menu opens a moment after the click that opens it,
 * so read again a few times until `ready` says yes. After the last try, return what there is.
 */
async function menuItems(command: DesktopCommand, ready: (items: MenuItem[]) => boolean): Promise<MenuItem[]> {
  let items: MenuItem[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt) await pause(100);
    try {
      const data = (await command(["find", "--app", CHROME_TEXT.app, "--surface", "menu", "--role", "menuitem", "--limit", "0"])) as {
        matches?: MenuItem[];
      };
      items = data?.matches ?? [];
    } catch {
      // No menu yet: agent-desktop finds no menu surface.
      items = [];
    }
    if (ready(items)) break;
  }
  return items;
}

/** The group in the name of a tab, or "" when the tab is in no group. */
const groupOf = (name: string) => CHROME_TEXT.groupNote.exec(name)?.[1] ?? "";

/**
 * Add a Chrome tab to the 夥伴 group, so that Claude in Chrome can use it: right-click the tab, click
 * 「將分頁加入群組」, click the 夥伴 group. `title` is a part of the tab title; without it, the selected tab of the
 * front Chrome window. Searches the focused Chrome window first and stops at the first match.
 * Rejects with a short reason, and gives up after `limitMs`.
 */
export async function adoptTab(command: DesktopCommand, title?: string, limitMs = ADOPT_LIMIT_MS): Promise<AdoptResult> {
  const tooLate = () => new Error(`加入夥伴分頁超過 ${limitMs / 1000} 秒，放棄了。`);
  let late = false;
  /** The number of open Chrome menus that this call opened. */
  let menus = 0;
  // After the time limit, no new command starts.
  const step: DesktopCommand = (args) => (late ? Promise.reject(tooLate()) : command(args));

  const steps = async (): Promise<AdoptResult> => {
    const windows = await chromeWindows(step);
    if (!windows.length) throw new Error("找不到 Chrome 視窗。");
    let found: { win: WindowInfo; tab: TabMatch } | null = null;
    for (const win of title ? windows : windows.slice(0, 1)) {
      const tab = title ? await findTab(step, win.id, title) : await selectedTab(step, win.id);
      if (tab) {
        found = { win, tab };
        break;
      }
    }
    if (!found) throw new Error(title ? `Chrome 裡找不到標題有「${title}」的分頁。` : "Chrome 裡找不到目前的分頁。");
    const { win } = found;
    let { tab } = found;
    if (groupOf(tab.name) === CHROME_TEXT.buddyGroup) return { title: tabTitle(tab.name), already: true };

    /** Right-click the tab and return the items of its context menu. */
    const openTabMenu = async (): Promise<MenuItem[]> => {
      // A tab in the tab strip does not take a right-click by ref ("occluded by group"), so right-click its center
      // with the mouse. That is physical input on the screen, so the Chrome window must be in front.
      const box = ((await step(["get", tab.ref_id, "--property", "bounds"])) as { value?: Bounds } | null)?.value;
      if (!box) throw new Error("讀不到分頁在螢幕上的位置。");
      await step(["focus-window", "--window-id", win.id, "--headed"]);
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height / 2);
      // The --xy= form, because a screen left of or above the main screen has negative coordinates.
      await step(["mouse-click", "--headed", "--button", "right", `--xy=${x},${y}`]);
      menus = 1;
      return menuItems(step, (list) => list.length > 0);
    };

    let items = await openTabMenu();
    const remove = items.find((m) => m.name === CHROME_TEXT.removeFromGroup);
    if (remove && !items.some((m) => m.name === CHROME_TEXT.addToGroup)) {
      // A tab in another group (for example 「✅Claude」 of a finished session) leaves that group first.
      await step(["click", remove.ref_id]);
      menus = 0;
      // The tab name loses its group note, so find the tab again.
      const again = title ? await findTab(step, win.id, title) : await selectedTab(step, win.id);
      if (!again) throw new Error("分頁移出群組後，找不到這個分頁。");
      tab = again;
      items = await openTabMenu();
    }
    const add = items.find((m) => m.name === CHROME_TEXT.addToGroup);
    if (!add) throw new Error(`Chrome 的分頁選單裡沒有「${CHROME_TEXT.addToGroup}」。`);
    await step(["click", add.ref_id]);
    menus = 2;
    // Until the submenu opens, the menu that agent-desktop reads is the tab menu.
    const groups = await menuItems(step, (list) => list.length > 0 && !list.some((m) => m.name === CHROME_TEXT.addToGroup));
    // Only the group named exactly 「Claude」. If there are two, the newest is the last one.
    const group = groups.filter((m) => m.name === CHROME_TEXT.buddyGroup).at(-1);
    if (!group) throw new Error(`「${CHROME_TEXT.addToGroup}」裡沒有夥伴的群組（Claude）。先用 tabs_context_mcp 建立夥伴的群組。`);
    await step(["click", group.ref_id]);
    menus = 0;
    return { title: tabTitle(tab.name), already: false };
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late = true;
      reject(tooLate());
    }, limitMs);
  });
  try {
    return await Promise.race([steps(), limit]);
  } catch (err) {
    // Close the menus that this call opened, so that Chrome is as before. Do not wait after the time limit.
    const close = closeMenus(command, menus);
    if (!late) await close;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Press Escape once for each open menu. A failure here changes nothing for the teacher, so it is ignored. */
async function closeMenus(command: DesktopCommand, menus: number): Promise<void> {
  for (let i = 0; i < menus; i++) {
    try {
      await command(["press", "escape", "--app", CHROME_TEXT.app]);
    } catch {
      return;
    }
  }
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
    defineTool({
      name: "adopt_tab",
      description:
        "Make a tab that the teacher opened a 夥伴分頁: add it to the Claude tab group, so that the Claude in Chrome tools " +
        "can use it. The login and the half-filled forms of the tab stay. Call tabs_context_mcp before it, so that the group " +
        "exists. Without a title it takes the selected tab of the front Chrome window. Done or given up within 5 seconds.",
      inputSchema: {
        title: z.string().min(1).optional().describe("A part of the tab title, for example 法國鬥牛犬. Leave it out for the tab in front"),
      },
      run: async ({ title }) => {
        const tab = await adoptTab(command, title);
        return tab.already ? `「${tab.title}」已經是夥伴分頁。` : `已加入夥伴分頁「${tab.title}」。`;
      },
    }),
  ];
}
