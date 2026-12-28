// The 夥伴分頁 tools of the 夥伴 MCP (ADR-0004): fixed agent-desktop steps on Chrome, with no model turn between them.
// 顯示夥伴分頁 (show_buddy_tab, VC-13). 加入夥伴分頁 (adopt_tab, VC-14) uses the same command port.
// Tests give a fake command port and a fake clock. The real ones are AgentDesktop.command and the main clock.
import { z } from "zod";
import type { Clock } from "../core/ports";
import { defineTool, type BuddyTool } from "./buddy-mcp";
import { centreOf, untilStopped, type Bounds, type DesktopCommand, type WindowInfo } from "./desktop-types";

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
   * The name that Claude in Chrome gives the tab group of a new session. The extension changes a status mark in front
   * of it (「⌛Claude」 works, 「✅Claude」 done), and an old session's group can still be named exactly 「Claude」.
   * So the name cannot tell the live group; the 夥伴 renames the live group to its own per-對話 name (ADR-0004).
   */
  claudeGroup: "Claude",
  /** The status marks that the extension puts in front of a group name, for example ⌛ and ✅. */
  statusMarks: /^[^\p{L}\p{N}]*/u,
  /** The start of the 夥伴 tab group name, 「夥伴 時:分」 (one name for each 對話). */
  buddyGroupStart: "夥伴 ",
  /** The accessible name of the title field in the group editor that a right-click on a group chip opens. */
  groupTitleField: "分頁群組標題",
  /** The group chip sits this many pixels left of the first tab of the group (measured on real Chrome). */
  chipOffset: 25,
} as const;

/** The 夥伴 tab group name of a 對話 that started at `startMs`: 「夥伴 時:分」, for example 「夥伴 09:05」. */
export function buddyGroupName(startMs: number): string {
  const at = new Date(startMs);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${CHROME_TEXT.buddyGroupStart}${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** The failure reasons of the 夥伴分頁 tools. The model reads them and decides what to do next. */
export const REASON = {
  noChrome: "找不到 Chrome 視窗。",
  noTab: (title: string) => `Chrome 裡找不到標題有「${title}」的分頁。`,
  noSelectedTab: "Chrome 裡找不到目前的分頁。",
  noBuddyTab: (title: string) => `Chrome 裡找不到標題有「${title}」的夥伴分頁。`,
  noLiveGroup: (name: string) =>
    `還沒有這個對話的夥伴分頁群組（「${name}」）。先用 tabs_context_mcp 和 navigate 打開一個夥伴分頁，再呼叫 show_buddy_tab，然後再呼叫 adopt_tab。`,
  noGroupEditor: "按右鍵後，分頁群組的名稱編輯框沒有打開，沒有改名。",
  teacherGroup: (group: string) => `這個分頁在老師自己的分頁群組「${group}」裡，夥伴不把它移出來。先問老師。`,
  noBounds: "讀不到分頁在螢幕上的位置。",
  lostTab: "分頁移動後，找不到這個分頁。",
  stillInGroup: "分頁還在舊的群組裡，沒有移出來。",
  noDialogBounds: "讀不到「要移除分頁並刪除群組嗎？」視窗的位置。",
  noMove: "Chrome 的分頁選單裡沒有「將分頁移到其他視窗」。",
  noBuddyWindowItem: "「將分頁移到其他視窗」裡認不出夥伴的分頁群組所在的視窗。",
  noRemove: `Chrome 的分頁選單裡沒有「${CHROME_TEXT.removeFromGroup}」。`,
  noAddToGroup: `Chrome 的分頁選單裡沒有「${CHROME_TEXT.addToGroup}」。`,
  noBuddyGroup: `「${CHROME_TEXT.addToGroup}」裡沒有這個對話的夥伴分頁群組。先呼叫 show_buddy_tab。`,
  tooLate: (limitMs: number) => `加入夥伴分頁超過 ${limitMs / 1000} 秒，放棄了。`,
} as const;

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

/** All tabs of a window whose name has `text` in it, case ignored, in tab order. */
async function findTabs(command: DesktopCommand, windowId: string, text: string): Promise<TabMatch[]> {
  const data = (await command(["find", "--window-id", windowId, "--role", "tab", "--name", text, "--limit", "0"])) as {
    matches?: TabMatch[];
  };
  return (data?.matches ?? []).filter((t) => t.ref_id);
}

/** The first Chrome window, `first` first, that has a tab in a group whose base name is `name`. */
async function windowWithGroup(command: DesktopCommand, windows: WindowInfo[], name: string, first?: WindowInfo): Promise<WindowInfo | null> {
  for (const win of first ? [first, ...windows.filter((w) => w !== first)] : windows) {
    // Any status mark may stand before the name, so search for the end of the group note.
    const tabs = await findTabs(command, win.id, `${name}」群組`);
    if (tabs.some((t) => baseName(groupOf(t.name)) === name)) return win;
  }
  return null;
}

/** The tab title without Chrome's group note. */
export const tabTitle = (name: string) => name.replace(CHROME_TEXT.groupNote, "");

/** The group in the name of a tab, or "" when the tab is in no group. */
const groupOf = (name: string) => CHROME_TEXT.groupNote.exec(name)?.[1] ?? "";

/** A group name without the status marks of the extension: 「⌛夥伴 14:05」 → 「夥伴 14:05」. */
export const baseName = (group: string) => group.replace(CHROME_TEXT.statusMarks, "");

/**
 * A group that the 夥伴 may empty or delete: a Claude in Chrome group (「Claude」) or the 夥伴 tab group of an old
 * 對話 (「夥伴 …」), but not the one of this 對話. Every other group is the teacher's.
 */
const isOldBuddyGroup = (group: string, name: string) => {
  const base = baseName(group);
  return base !== name && (base === CHROME_TEXT.claudeGroup || base.startsWith(CHROME_TEXT.buddyGroupStart));
};

interface FoundTab {
  win: WindowInfo;
  tab: TabMatch;
}

/** The newest tab (the last one of the first window that has one) whose group base name is `base`. */
const newestIn = (found: FoundTab[], base: string) => {
  const hits = found.filter((f) => baseName(groupOf(f.tab.name)) === base);
  return hits.filter((f) => f.win === hits[0]?.win).at(-1) ?? null;
};

/**
 * Select the 夥伴分頁 and bring its Chrome window to the front, on the screen where it is. Returns the tab title.
 * A 夥伴分頁 is in the 夥伴 tab group of this 對話 (base name `name`). Before that group exists, the tab is in the
 * new Claude in Chrome group (「Claude」), and this tool renames that group to `name`.
 */
export async function showBuddyTab(desktop: DesktopCommand, name: string, title: string, stopped?: AbortSignal): Promise<string> {
  const command = untilStopped(desktop, stopped);
  const windows = await chromeWindows(command);
  if (!windows.length) throw new Error(REASON.noChrome);
  const found: FoundTab[] = [];
  for (const win of windows) for (const tab of await findTabs(command, win.id, title)) found.push({ win, tab });
  let pick = newestIn(found, name);
  if (!pick) {
    // Once this 對話 has its group, a tab outside it is not a 夥伴分頁, even in a group named 「Claude」.
    if (await windowWithGroup(command, windows, name)) throw new Error(REASON.noBuddyTab(title));
    const claude = newestIn(found, CHROME_TEXT.claudeGroup);
    if (!claude) throw new Error(REASON.noBuddyTab(title));
    // To its end, also after a stop: it uses the clipboard of the teacher and gives it back.
    await renameGroup(desktop, claude.win, groupOf(claude.tab.name), name);
    const renamed = (await findTabs(command, claude.win.id, title)).map((tab) => ({ win: claude.win, tab }));
    pick = newestIn(renamed, name);
    if (!pick) throw new Error(REASON.lostTab);
  }
  await command(["click", pick.tab.ref_id]);
  // --headed permits the focus change. focus-window does not move or resize the window.
  await command(["focus-window", "--window-id", pick.win.id, "--headed"]);
  return tabTitle(pick.tab.name);
}

/**
 * Rename a group of a window: right-click its chip, and in the editor (its title field has the focus at once) paste
 * the new name and press Enter. set-value does not keep the name and a click on the field closes the editor, so the
 * name goes through the clipboard. The teacher's clipboard text comes back afterwards.
 */
async function renameGroup(command: DesktopCommand, win: WindowInfo, group: string, name: string): Promise<void> {
  // The two tablist elements of a group have the same name (AMBIGUOUS_TARGET), so use the first tab of the group.
  const [first] = await findTabs(command, win.id, `屬於「${group}」群組`);
  if (!first) throw new Error(REASON.lostTab);
  const box = ((await command(["get", first.ref_id, "--property", "bounds"])) as { value?: Bounds } | null)?.value;
  if (!box) throw new Error(REASON.noBounds);
  await command(["focus-window", "--window-id", win.id, "--headed"]);
  const x = Math.round(box.x - CHROME_TEXT.chipOffset);
  const y = Math.round(box.y + box.height / 2);
  await command(["mouse-click", "--headed", "--button", "right", `--xy=${x},${y}`]);
  // Keys go to the focused element. Without the editor they would go to the web page, so stop here.
  // The editor opens in the same window. Look only there: with more than one Chrome window (a minimized one counts),
  // a find by --app alone fails with "More than one window matches the target".
  const field = (await command(["find", "--window-id", win.id, "--role", "textfield", "--name", CHROME_TEXT.groupTitleField, "--first"]).catch(
    () => null,
  )) as { match?: TabMatch | null } | null;
  if (!field?.match) {
    await command(["press", "escape", "--app", CHROME_TEXT.app]).catch(() => {});
    throw new Error(REASON.noGroupEditor);
  }
  const saved = await clipboardText(command);
  try {
    await setClipboard(command, name);
    for (const key of ["ctrl+a", "ctrl+v", "return"]) await command(["press", key, "--app", CHROME_TEXT.app]);
  } finally {
    if (saved !== null) await setClipboard(command, saved);
  }
}

/** The clipboard text, or null when the clipboard holds no plain text (then it is not put back). */
async function clipboardText(command: DesktopCommand): Promise<string | null> {
  try {
    const data = (await command(["clipboard-get"])) as { text?: unknown } | string | null;
    const text = typeof data === "string" ? data : data?.text;
    return typeof text === "string" && text !== "" ? text : null;
  } catch {
    return null;
  }
}

/** Put text on the clipboard. Without --headed agent-desktop denies it (POLICY_DENIED). */
function setClipboard(command: DesktopCommand, text: string): Promise<unknown> {
  // "--" keeps a text that starts with "-" from being read as an option.
  return command(["clipboard-set", "--headed", ...(text.startsWith("-") ? ["--"] : []), text]);
}

/** adopt_tab gives up after this time when the tab only joins the 夥伴 tab group in the same Chrome window. */
export const ADOPT_LIMIT_MS = 5_000;
/** adopt_tab gives up after this time when the tab must leave an old group or move to the Chrome window of the 夥伴 tab group. */
export const ADOPT_MOVE_LIMIT_MS = 10_000;

export interface AdoptResult {
  /** The tab title without Chrome's group note. */
  title: string;
  /** True when the tab was in the 夥伴 tab group before. */
  already: boolean;
}

interface MenuItem {
  name: string;
  ref_id: string;
}

/** A Chrome menu that adopt_tab opened: the tab context menu, and a submenu in it (the groups or the windows). */
type OpenMenu = "tab menu" | "submenu";

/** One run of adopt_tab: the steps, and the menus that are open now. */
class Adoption {
  /** True after the time limit, or when the 組員 was stopped. Then no new command starts. */
  late = false;
  /** Called once when the tab must leave an old group or move to another window. adoptTab gives more time then. */
  onMove: () => void = () => {};
  /** The Chrome menus that this run opened and that are still open, the outer one first. */
  private openMenus: OpenMenu[] = [];

  constructor(
    private readonly command: DesktopCommand,
    private readonly timer: Clock,
    /** The 夥伴 tab group name of this 對話. */
    private readonly name: string,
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
    if (group && baseName(group) === this.name) return { title: tabTitle(tab.name), already: true };
    // Only an old group of Claude in Chrome or of the 夥伴 may lose the tab. A group of the teacher's own stays.
    if (group && !isOldBuddyGroup(group, this.name)) throw new Error(REASON.teacherGroup(group));
    // The 「將分頁加入群組」 submenu lists only the groups of the same window. Claude in Chrome can make the
    // 夥伴 tab group in a new window, so the tab may first have to move there.
    const buddyWin = await windowWithGroup(this.step, windows, this.name, win);
    if (!buddyWin) throw new Error(REASON.noLiveGroup(this.name));
    // Leaving an old group or moving to another window takes more steps, so give more time.
    if (buddyWin !== win || group) this.onMove();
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

  /** Take the tab out of an old group of Claude in Chrome or of the 夥伴. Returns the tab with its new name. */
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
    // Real Chrome sometimes does not let the dialog come to the front, but the dialog is on top and takes the click.
    try {
      await this.step(["focus-window", "--window-id", dialog.id, "--headed"]);
    } catch (err) {
      if (this.late) throw err;
    }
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
    // Only the group of this 對話, with any status mark. Never 「新群組」 or another group.
    const group = groups.filter((m) => baseName(m.name) === this.name).at(-1);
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
    const { x, y } = centreOf(box);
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
        // --surface menu finds the open menu by --app also with several Chrome windows (checked on real Chrome).
        // A find by --app without --surface fails then, see renameGroup.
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
 * After `stopped`, it does no more step and closes the menu that it opened.
 * Rejects with a short reason, and gives up after `limitMs` (`moveLimitMs` when the tab must leave an old group or move).
 */
export async function adoptTab(
  command: DesktopCommand,
  clock: Clock,
  name: string,
  title?: string,
  limitMs = ADOPT_LIMIT_MS,
  moveLimitMs = ADOPT_MOVE_LIMIT_MS,
  stopped?: AbortSignal,
): Promise<AdoptResult> {
  const adoption = new Adoption(command, clock, name, title, limitMs);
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
  stopped?.addEventListener("abort", () => {
    adoption.late = true;
    fail(stopped.reason);
  }, { once: true });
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

/** `groupName` gives the 夥伴 tab group name of the current 對話 (buddyGroupName of the session start). */
export function buddyTabTools(command: DesktopCommand, clock: Clock, groupName: () => string): BuddyTool[] {
  return [
    defineTool({
      name: "show_buddy_tab",
      description:
        "Show a 夥伴分頁 to the class: bring the Chrome window to the front (it stays on its screen) and select the tab. " +
        "Only tabs in the 夥伴 tab group count. The first call in a 對話 names that group 「夥伴 時:分」 (the new Claude " +
        "group of Claude in Chrome gets this name). Call it after the first navigate of a 對話, and when web work starts, " +
        "before the Claude in Chrome steps. The class sees each step on the projector.",
      inputSchema: {
        title: z.string().min(1).describe("A part of the 夥伴分頁 title, from tabs_context_mcp, for example 法國鬥牛犬"),
      },
      run: async ({ title }, { stopped }) => `已顯示夥伴分頁「${await showBuddyTab(command, groupName(), title, stopped)}」`,
    }),
    defineTool({
      name: "adopt_tab",
      description:
        "Make a tab that the teacher opened a 夥伴分頁: add it to the 夥伴 tab group (「夥伴 時:分」), so that the Claude " +
        "in Chrome tools can use it. The login and the half-filled forms of the tab stay. Before it, the group must exist: " +
        "tabs_context_mcp (createIfEmpty: true), navigate, and show_buddy_tab. Without a title it takes the selected " +
        "tab of the front Chrome window. When the 夥伴 tab group is in another Chrome window, it moves the tab there first. " +
        "It does not take a tab out of a group of the teacher's own. Done or given up within 5 seconds (8 with a move).",
      inputSchema: {
        title: z.string().min(1).optional().describe("A part of the tab title, for example 法國鬥牛犬. Leave it out for the tab in front"),
      },
      run: async ({ title }, { stopped }) => {
        const tab = await adoptTab(command, clock, groupName(), title, undefined, undefined, stopped);
        return tab.already ? `「${tab.title}」已經是夥伴分頁。` : `已加入夥伴分頁「${tab.title}」。`;
      },
    }),
  ];
}
