// The 夥伴分頁 tools of the 夥伴 MCP (ADR-0004): fixed agent-desktop steps on Chrome, with no model turn between them.
// 顯示夥伴分頁 (show_buddy_tab, VC-13). 加入夥伴分頁 (adopt_tab, VC-14) uses the same command port.
// Tests give a fake command port and a fake clock. The real ones are AgentDesktop.command and the main clock.
import { z } from "zod";
import type { Clock } from "../core/ports";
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
   * The item of the tab context menu that opens a submenu of the other Chrome windows. Only seen with more than one
   * window; the exact text is not checked on real Chrome yet, so match its start and leave out the new-window item.
   */
  moveToWindow: /^將分頁移到/,
  /** The tab menu item that moves the tab to a new window (the only move item with one Chrome window). */
  moveToNewWindow: "將分頁移到新視窗",
  /** The item of the move submenu that opens a new window. */
  newWindow: /新視窗/,
  /** The end of a Chrome window title: `<active tab title> - Google Chrome`. */
  windowTitleEnd: / - Google Chrome$/,
  /**
   * The dialog window that Chrome opens when 「從群組中移除」 takes the last tab out of its group. The tab stays in
   * the group until a button is chosen. The 夥伴 clicks 「刪除群組」 only for an old Claude group, and never checks
   * 「不再詢問這個問題」 (the teacher decided this on 2026-12-03, ADR-0004).
   */
  deleteGroupDialog: {
    title: "要移除分頁並刪除群組嗎？",
    deleteButton: "刪除群組",
    /**
     * The center of 「刪除群組」 as parts of the dialog size, from a screenshot of real Chrome (about 924×422).
     * The dialog's UI Automation tree was too slow to read there, so the tool can click this point instead.
     */
    deleteAt: { x: 0.61, y: 0.77 },
  },
  /**
   * The name of the 夥伴 tab group: the tab group of the live Claude in Chrome session, exactly 「Claude」.
   * A group with a mark in front (「✅Claude」 finished, 「⌛Claude」 waiting) belongs to an old session, and
   * Claude in Chrome does not see it. Every group name of Claude in Chrome ends in 「Claude」.
   */
  buddyGroup: "Claude",
} as const;

/** The failure reasons of the 夥伴分頁 tools. The model reads them and decides what to do next. */
export const REASON = {
  noChrome: "找不到 Chrome 視窗。",
  noTab: (title: string) => `Chrome 裡找不到標題有「${title}」的分頁。`,
  noSelectedTab: "Chrome 裡找不到目前的分頁。",
  noBuddyTab: (title: string) => `Chrome 裡找不到標題有「${title}」的夥伴分頁（在夥伴的分頁群組「${CHROME_TEXT.buddyGroup}」裡）。`,
  teacherGroup: (group: string) => `這個分頁在老師自己的分頁群組「${group}」裡，夥伴不把它移出來。先問老師。`,
  noBounds: "讀不到分頁在螢幕上的位置。",
  lostTab: "分頁移動後，找不到這個分頁。",
  stillInGroup: "分頁還在舊的群組裡，沒有移出來。",
  noDialogBounds: "讀不到「要移除分頁並刪除群組嗎？」視窗的位置。",
  noMove: "Chrome 的分頁選單裡沒有「將分頁移到其他視窗」。",
  noBuddyWindowItem: "「將分頁移到其他視窗」裡認不出夥伴的分頁群組所在的視窗。",
  noRemove: `Chrome 的分頁選單裡沒有「${CHROME_TEXT.removeFromGroup}」。`,
  noAddToGroup: `Chrome 的分頁選單裡沒有「${CHROME_TEXT.addToGroup}」。`,
  noBuddyGroup: `「${CHROME_TEXT.addToGroup}」裡沒有夥伴的分頁群組（${CHROME_TEXT.buddyGroup}）。先用 tabs_context_mcp 建立夥伴的分頁群組。`,
  tooLate: (limitMs: number) => `加入夥伴分頁超過 ${limitMs / 1000} 秒，放棄了。`,
} as const;

interface WindowInfo {
  id: string;
  title?: string;
  is_focused?: boolean;
  /** The screen bounds of the window, when agent-desktop gives them. */
  bounds?: Bounds;
}
interface TabMatch {
  name: string;
  ref_id: string;
}

/**
 * The Chrome windows, the focused one first. When no Chrome window is focused (for example the 夥伴 or another
 * program is in front), the list-windows order stays. We assume that this order is the Z order: agent-desktop
 * lists the windows with EnumWindows, which starts at the top window. So the first one is the Chrome window
 * nearest the front.
 */
async function chromeWindows(command: DesktopCommand): Promise<WindowInfo[]> {
  const list = ((await command(["list-windows", "--app", CHROME_TEXT.app])) ?? []) as WindowInfo[];
  // The delete-group dialog is a chrome.exe window too, but it has no tabs.
  return list.filter((w) => w.title !== CHROME_TEXT.deleteGroupDialog.title).sort((a, b) => Number(!!b.is_focused) - Number(!!a.is_focused));
}

/** The last tab (the newest) whose title has `title` in it, case ignored. */
async function findTab(command: DesktopCommand, windowId: string, title: string): Promise<TabMatch | null> {
  const data = (await command(["find", "--window-id", windowId, "--role", "tab", "--name", title, "--last"])) as { match?: TabMatch | null };
  return data?.match?.ref_id ? data.match : null;
}

/** The tab in the front of a window: the selected tab. */
async function selectedTab(command: DesktopCommand, windowId: string): Promise<TabMatch | null> {
  const data = (await command(["find", "--window-id", windowId, "--role", "tab", "--state", "selected", "--first"])) as { match?: TabMatch | null };
  return data?.match?.ref_id ? data.match : null;
}

/** The last 夥伴分頁 (the newest) whose title has `title` in it, case ignored. Teacher tabs do not count. */
async function findBuddyTab(command: DesktopCommand, windowId: string, title: string): Promise<TabMatch | null> {
  const data = (await command(["find", "--window-id", windowId, "--role", "tab", "--name", title, "--limit", "0"])) as {
    matches?: TabMatch[];
  };
  return (data?.matches ?? []).filter((t) => t.ref_id && groupOf(t.name) === CHROME_TEXT.buddyGroup).at(-1) ?? null;
}

/** The tab title without Chrome's group note. */
export const tabTitle = (name: string) => name.replace(CHROME_TEXT.groupNote, "");

/** The group in the name of a tab, or "" when the tab is in no group. */
const groupOf = (name: string) => CHROME_TEXT.groupNote.exec(name)?.[1] ?? "";

/** A group of a Claude in Chrome session, new or old: 「Claude」, 「✅Claude」, 「⌛Claude」. */
const isClaudeGroup = (group: string) => group.endsWith(CHROME_TEXT.buddyGroup);

/** Select the 夥伴分頁 and bring its Chrome window to the front, on the screen where it is. Returns the tab title. */
export async function showBuddyTab(command: DesktopCommand, title: string): Promise<string> {
  const windows = await chromeWindows(command);
  if (!windows.length) throw new Error(REASON.noChrome);
  for (const win of windows) {
    const tab = await findBuddyTab(command, win.id, title);
    if (!tab) continue;
    await command(["click", tab.ref_id]);
    // --headed permits the focus change. focus-window does not move or resize the window.
    await command(["focus-window", "--window-id", win.id, "--headed"]);
    return tabTitle(tab.name);
  }
  throw new Error(REASON.noBuddyTab(title));
}

/** adopt_tab gives up after this time when the tab and the 夥伴 tab group are in the same Chrome window. */
export const ADOPT_LIMIT_MS = 5_000;
/** adopt_tab gives up after this time when it must move the tab to the Chrome window of the 夥伴 tab group. */
export const ADOPT_MOVE_LIMIT_MS = 8_000;

export interface AdoptResult {
  /** The tab title without Chrome's group note. */
  title: string;
  /** True when the tab was in the 夥伴 tab group before. */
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

/** A Chrome menu that adopt_tab opened: the tab context menu, and a submenu in it (the groups or the windows). */
type OpenMenu = "tab menu" | "submenu";

/** One run of adopt_tab: the steps, and the menus that are open now. */
class Adoption {
  /** True after the time limit. Then no new command starts. */
  late = false;
  /** Called once when the tab must move to another window, before the move. adoptTab gives more time then. */
  onMove: () => void = () => {};
  /** The Chrome menus that this run opened and that are still open, the outer one first. */
  private openMenus: OpenMenu[] = [];

  constructor(
    private readonly command: DesktopCommand,
    private readonly timer: Clock,
    private readonly title: string | undefined,
    public limitMs: number,
  ) {}

  tooLate = () => new Error(REASON.tooLate(this.limitMs));

  /** Run one command, but none after the time limit. */
  private step: DesktopCommand = (args) => (this.late ? Promise.reject(this.tooLate()) : this.command(args));

  async run(): Promise<AdoptResult> {
    const windows = await chromeWindows(this.step);
    if (!windows.length) throw new Error(REASON.noChrome);
    const { win, tab } = await this.findTarget(windows);
    const group = groupOf(tab.name);
    if (group === CHROME_TEXT.buddyGroup) return { title: tabTitle(tab.name), already: true };
    // Only an old group of Claude in Chrome may lose the tab. A group of the teacher's own stays as it is.
    if (group && !isClaudeGroup(group)) throw new Error(REASON.teacherGroup(group));
    // The 「將分頁加入群組」 submenu lists only the groups of the same window. Claude in Chrome can make the
    // 夥伴 tab group in a new window, so the tab may first have to move there.
    const buddyWin = await this.findBuddyWindow(windows, win);
    if (!buddyWin) throw new Error(REASON.noBuddyGroup);
    if (buddyWin !== win) this.onMove();
    let current = group ? await this.leaveOldGroup(win, tab) : tab;
    if (buddyWin !== win) current = await this.moveToWindow(win, current, buddyWin, windows.length);
    await this.joinBuddyGroup(buddyWin, current);
    return { title: tabTitle(current.name), already: false };
  }

  /** Press Escape once for each menu that is open. A failure here changes nothing for the teacher, so it is ignored. */
  async closeMenus(): Promise<void> {
    while (this.openMenus.length) {
      try {
        await this.command(["press", "escape", "--app", CHROME_TEXT.app]);
      } catch {
        return;
      }
      this.openMenus.pop();
    }
  }

  /** With a title: the first window that has the tab, the front one first. Without: the selected tab of the front window. */
  private async findTarget(windows: WindowInfo[]): Promise<{ win: WindowInfo; tab: TabMatch }> {
    for (const win of this.title ? windows : windows.slice(0, 1)) {
      const tab = await this.findTabIn(win);
      if (tab) return { win, tab };
    }
    throw new Error(this.title ? REASON.noTab(this.title) : REASON.noSelectedTab);
  }

  private findTabIn(win: WindowInfo): Promise<TabMatch | null> {
    return this.title ? findTab(this.step, win.id, this.title) : selectedTab(this.step, win.id);
  }

  /** The Chrome window that has the 夥伴 tab group (a tab with the 「Claude」 group note). `first` is searched first. */
  private async findBuddyWindow(windows: WindowInfo[], first: WindowInfo): Promise<WindowInfo | null> {
    const note = `屬於「${CHROME_TEXT.buddyGroup}」群組`;
    for (const win of [first, ...windows.filter((w) => w !== first)]) {
      const data = (await this.step(["find", "--window-id", win.id, "--role", "tab", "--name", note, "--first"])) as { match?: TabMatch | null };
      if (data?.match?.ref_id && groupOf(data.match.name) === CHROME_TEXT.buddyGroup) return win;
    }
    return null;
  }

  /** Move the tab to the window `to` with the tab menu. Returns the tab as it is in `to`. */
  private async moveToWindow(from: WindowInfo, tab: TabMatch, to: WindowInfo, windowCount: number): Promise<TabMatch> {
    const items = await this.openTabMenu(from, tab);
    const move = items.find((m) => CHROME_TEXT.moveToWindow.test(m.name) && m.name !== CHROME_TEXT.moveToNewWindow);
    if (!move) throw new Error(REASON.noMove);
    await this.step(["click", move.ref_id]);
    this.openMenus.push("submenu");
    // Until the submenu opens, the menu that agent-desktop reads is the tab menu.
    const targets = await this.menuItems((list) => list.length > 0 && !list.some((m) => m.name === move.name));
    const target = windowItem(targets, to, windowCount);
    if (!target) throw new Error(REASON.noBuddyWindowItem);
    await this.step(["click", target.ref_id]);
    this.openMenus = [];
    const moved = await findTab(this.step, to.id, tabTitle(tab.name));
    if (!moved) throw new Error(REASON.lostTab);
    return moved;
  }

  /** Take the tab out of an old Claude group (「✅Claude」, 「⌛Claude」). Returns the tab with its new name. */
  private async leaveOldGroup(win: WindowInfo, tab: TabMatch): Promise<TabMatch> {
    // Chrome asks before it takes the last tab out of a group, because the group then goes away.
    const last = (await this.tabsInGroup(win, groupOf(tab.name))) <= 1;
    const items = await this.openTabMenu(win, tab);
    const remove = items.find((m) => m.name === CHROME_TEXT.removeFromGroup);
    if (!remove) throw new Error(REASON.noRemove);
    await this.step(["click", remove.ref_id]);
    this.openMenus = [];
    if (last) await this.deleteOldGroup();
    return this.freedTab(win);
  }

  /** The number of tabs of a window in the group `group`. */
  private async tabsInGroup(win: WindowInfo, group: string): Promise<number> {
    const note = `屬於「${group}」群組`;
    const data = (await this.step(["find", "--window-id", win.id, "--role", "tab", "--name", note, "--limit", "0"])) as { matches?: TabMatch[] };
    return (data?.matches ?? []).filter((t) => groupOf(t.name) === group).length;
  }

  /**
   * Answer 「要移除分頁並刪除群組嗎？」 with 「刪除群組」. Only called for an old Claude group. When Chrome does not ask
   * (the question was turned off before), there is nothing to do.
   */
  private async deleteOldGroup(): Promise<void> {
    const dialog = await this.deleteGroupDialog();
    if (!dialog) return;
    if (await this.clickDeleteByName(dialog)) return;
    await this.clickDeleteByPosition(dialog);
  }

  /** The delete-group dialog. It opens a moment after the click, so look a few times. */
  private async deleteGroupDialog(): Promise<WindowInfo | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await this.pause(100);
      const list = ((await this.step(["list-windows", "--app", CHROME_TEXT.app])) ?? []) as WindowInfo[];
      const dialog = list.find((w) => w.title === CHROME_TEXT.deleteGroupDialog.title);
      if (dialog) return dialog;
    }
    return null;
  }

  /** Click 「刪除群組」 by its name. False when the dialog cannot be read in a short time. */
  private async clickDeleteByName(dialog: WindowInfo): Promise<boolean> {
    try {
      const data = (await this.step([
        "find", "--window-id", dialog.id, "--role", "button", "--name", CHROME_TEXT.deleteGroupDialog.deleteButton, "--first", "--timeout-ms", "1000",
      ])) as { match?: TabMatch | null };
      if (!data?.match?.ref_id) return false;
      await this.step(["click", data.match.ref_id]);
      return true;
    } catch (err) {
      if (this.late) throw err;
      return false;
    }
  }

  /** Click the 「刪除群組」 point of the dialog with the mouse. The point comes from CHROME_TEXT.deleteGroupDialog. */
  private async clickDeleteByPosition(dialog: WindowInfo): Promise<void> {
    const box = dialog.bounds;
    if (!box) throw new Error(REASON.noDialogBounds);
    const at = CHROME_TEXT.deleteGroupDialog.deleteAt;
    const x = Math.round(box.x + box.width * at.x);
    const y = Math.round(box.y + box.height * at.y);
    await this.step(["focus-window", "--window-id", dialog.id, "--headed"]);
    await this.step(["mouse-click", "--headed", "--button", "left", `--xy=${x},${y}`]);
  }

  /** The tab after 「從群組中移除」: its name loses the group note a moment later, so find it again until it has. */
  private async freedTab(win: WindowInfo): Promise<TabMatch> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await this.pause(100);
      const tab = await this.findTabIn(win);
      if (!tab) throw new Error(REASON.lostTab);
      if (!groupOf(tab.name)) return tab;
    }
    throw new Error(REASON.stillInGroup);
  }

  /** Click 「將分頁加入群組」 and then the 夥伴 tab group. */
  private async joinBuddyGroup(win: WindowInfo, tab: TabMatch): Promise<void> {
    const items = await this.openTabMenu(win, tab);
    const add = items.find((m) => m.name === CHROME_TEXT.addToGroup);
    if (!add) throw new Error(REASON.noAddToGroup);
    await this.step(["click", add.ref_id]);
    this.openMenus.push("submenu");
    // Until the submenu opens, the menu that agent-desktop reads is the tab menu.
    const groups = await this.menuItems((list) => list.length > 0 && !list.some((m) => m.name === CHROME_TEXT.addToGroup));
    // Only the group named exactly 「Claude」. If there are two, the newest is the last one.
    const group = groups.filter((m) => m.name === CHROME_TEXT.buddyGroup).at(-1);
    if (!group) throw new Error(REASON.noBuddyGroup);
    await this.step(["click", group.ref_id]);
    this.openMenus = [];
  }

  /** Right-click the tab and return the items of its context menu. */
  private async openTabMenu(win: WindowInfo, tab: TabMatch): Promise<MenuItem[]> {
    // A tab in the tab strip does not take a right-click by ref ("occluded by group"), so right-click its center
    // with the mouse. That is physical input on the screen, so the Chrome window must be in front.
    const box = ((await this.step(["get", tab.ref_id, "--property", "bounds"])) as { value?: Bounds } | null)?.value;
    if (!box) throw new Error(REASON.noBounds);
    await this.step(["focus-window", "--window-id", win.id, "--headed"]);
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    // The --xy= form, because a screen left of or above the main screen has negative coordinates.
    await this.step(["mouse-click", "--headed", "--button", "right", `--xy=${x},${y}`]);
    this.openMenus = ["tab menu"];
    return this.menuItems((list) => list.length > 0);
  }

  /**
   * The items of the open Chrome menu (the innermost one). A menu opens a moment after the click that opens it,
   * so read again a few times until `ready` says yes. After the last try, return what there is.
   */
  private async menuItems(ready: (items: MenuItem[]) => boolean): Promise<MenuItem[]> {
    let items: MenuItem[] = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await this.pause(100);
      try {
        const data = (await this.step(["find", "--app", CHROME_TEXT.app, "--surface", "menu", "--role", "menuitem", "--limit", "0"])) as {
          matches?: MenuItem[];
        };
        items = data?.matches ?? [];
      } catch (err) {
        if (this.late) throw err;
        // No menu yet: agent-desktop finds no menu surface.
        items = [];
      }
      if (ready(items)) break;
    }
    return items;
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => this.timer.setTimeout(resolve, ms));
  }
}

/**
 * The item of the move submenu for the window `to`. Chrome names a window by its active tab title (maybe cut with
 * 「…」), or maybe by its tab count. With only two Chrome windows, the one item that is not a new window is `to`.
 */
function windowItem(items: MenuItem[], to: WindowInfo, windowCount: number): MenuItem | null {
  const others = items.filter((m) => !CHROME_TEXT.newWindow.test(m.name));
  const active = tabTitle((to.title ?? "").replace(CHROME_TEXT.windowTitleEnd, "")).trim();
  const byTitle = others.find((m) => {
    const name = m.name.replace(/…$/, "").trim();
    return !!active && !!name && (name === active || name.includes(active) || active.startsWith(name));
  });
  if (byTitle) return byTitle;
  return windowCount === 2 && others.length === 1 ? others[0]! : null;
}

/**
 * Add a Chrome tab to the 夥伴 tab group, so that Claude in Chrome can use it: right-click the tab, click
 * 「將分頁加入群組」, click the 夥伴 tab group. `title` is a part of the tab title; without it, the selected tab of the
 * front Chrome window. Searches the front Chrome window first and stops at the first match.
 * A tab in an old Claude group leaves it first. A tab in a group of the teacher's own is not taken out.
 * When the 夥伴 tab group is in another Chrome window, the tab moves there first.
 * Rejects with a short reason, and gives up after `limitMs` (`moveLimitMs` when the tab must move).
 */
export async function adoptTab(
  command: DesktopCommand,
  clock: Clock,
  title?: string,
  limitMs = ADOPT_LIMIT_MS,
  moveLimitMs = ADOPT_MOVE_LIMIT_MS,
): Promise<AdoptResult> {
  const adoption = new Adoption(command, clock, title, limitMs);
  const start = clock.now();
  let handle: unknown;
  let fail: (err: Error) => void = () => {};
  const limit = new Promise<never>((_, reject) => (fail = reject));
  /** Give up `ms` after the start. */
  const giveUpAt = (ms: number) => {
    clock.clearTimeout(handle);
    adoption.limitMs = ms;
    handle = clock.setTimeout(() => {
      adoption.late = true;
      fail(adoption.tooLate());
    }, ms - (clock.now() - start));
  };
  giveUpAt(limitMs);
  adoption.onMove = () => {
    if (!adoption.late) giveUpAt(moveLimitMs);
  };
  const run = adoption.run();
  try {
    return await Promise.race([run, limit]);
  } catch (err) {
    // Close the menus that this run opened, so that Chrome is as before. Wait for the command in flight first:
    // a right-click that ends after the time limit still opens a menu. Do not make the teacher wait after the limit.
    const close = run.then(
      () => adoption.closeMenus(),
      () => adoption.closeMenus(),
    );
    if (!adoption.late) await close;
    throw err;
  } finally {
    clock.clearTimeout(handle);
  }
}

export function buddyTabTools(command: DesktopCommand, clock: Clock): BuddyTool[] {
  return [
    defineTool({
      name: "show_buddy_tab",
      description:
        "Show a 夥伴分頁 to the class: bring the Chrome window to the front (it stays on its screen) and select the tab. " +
        "Only tabs in the 夥伴 tab group (the group named exactly Claude) count. " +
        "Call it when web work starts, before the Claude in Chrome steps. The class sees each step on the projector.",
      inputSchema: {
        title: z.string().min(1).describe("A part of the 夥伴分頁 title, from tabs_context_mcp, for example 法國鬥牛犬"),
      },
      run: async ({ title }) => `已顯示夥伴分頁「${await showBuddyTab(command, title)}」`,
    }),
    defineTool({
      name: "adopt_tab",
      description:
        "Make a tab that the teacher opened a 夥伴分頁: add it to the 夥伴 tab group (the group named exactly Claude), so " +
        "that the Claude in Chrome tools can use it. The login and the half-filled forms of the tab stay. Call " +
        "tabs_context_mcp (createIfEmpty: true) before it, so that the group exists. Without a title it takes the selected " +
        "tab of the front Chrome window. When the 夥伴 tab group is in another Chrome window, it moves the tab there first. " +
        "It does not take a tab out of a group of the teacher's own. Done or given up within 5 seconds (8 with a move).",
      inputSchema: {
        title: z.string().min(1).optional().describe("A part of the tab title, for example 法國鬥牛犬. Leave it out for the tab in front"),
      },
      run: async ({ title }) => {
        const tab = await adoptTab(command, clock, title);
        return tab.already ? `「${tab.title}」已經是夥伴分頁。` : `已加入夥伴分頁「${tab.title}」。`;
      },
    }),
  ];
}
