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
  deleteGroupDialogTitle: "要移除分頁並刪除群組嗎？",
  /**
   * The name that Claude in Chrome gives the tab group of a new session. The extension changes a status mark in front
   * of it (「⌛Claude」 works, 「✅Claude」 done), and an old session's group can still be named exactly 「Claude」.
   * So the name cannot tell the live group; only adopt_tab names the verified group (ADR-0004).
   */
  claudeGroup: "Claude",
  /** The status marks that the extension puts in front of a group name, for example ⌛ and ✅. */
  statusMarks: /^(?:⌛|✅)\uFE0F?\s*/u,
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
  noLiveGroup: (name: string) => `無法確認這個對話的夥伴分頁群組「${name}」。`,
  ambiguous: "無法確認要加入的分頁。",
  noGroupEditor: "按右鍵後，分頁群組的名稱編輯框沒有打開，沒有改名。",
  teacherGroup: (group: string) => `分頁已在「${group}」群組裡，無法確認歸屬，不移出。`,
  noBounds: "讀不到分頁在螢幕上的位置。",
  lostTab: "分頁移動後，找不到這個分頁。",
  noMove: "Chrome 的分頁選單裡沒有「將分頁移到其他視窗」。",
  noBuddyWindowItem: "「將分頁移到其他視窗」裡認不出夥伴的分頁群組所在的視窗。",
  noAddToGroup: `Chrome 的分頁選單裡沒有「${CHROME_TEXT.addToGroup}」。`,
  noBuddyGroup: `「${CHROME_TEXT.addToGroup}」裡沒有這個對話的夥伴分頁群組。`,
  tooLate: (limitMs: number) => `加入夥伴分頁超過 ${limitMs / 1000} 秒，放棄了。`,
} as const;

interface TabMatch {
  states?: string[];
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
  return list.filter((w) => w.title !== CHROME_TEXT.deleteGroupDialogTitle).sort((a, b) => Number(!!b.is_focused) - Number(!!a.is_focused));
}

/** All tabs of a window whose name has `text` in it, case ignored, in tab order. */
async function findTabs(command: DesktopCommand, windowId: string, text?: string): Promise<TabMatch[]> {
  const data = (await command(["find", "--window-id", windowId, "--role", "tab", ...(text ? ["--name", text] : []), "--limit", "0"])) as {
    matches?: TabMatch[];
    total_matches?: number;
  };
  if (!data?.matches || data.matches.some((tab) => !tab.ref_id) ||
      (data.total_matches !== undefined && data.total_matches !== data.matches.length)) {
    throw new Error("分頁清單不完整。");
  }
  return data.matches;
}

/** The tab title without Chrome's group note. */
export const tabTitle = (name: string) => name.replace(CHROME_TEXT.groupNote, "");

/** The group in the name of a tab, or "" when the tab is in no group. */
const groupOf = (name: string) => CHROME_TEXT.groupNote.exec(name)?.[1] ?? "";

/** A group name without the status marks of the extension: 「⌛夥伴 14:05」 → 「夥伴 14:05」. */
export const baseName = (group: string) => group.replace(CHROME_TEXT.statusMarks, "");

interface LocatedTab {
  win: WindowInfo;
  tab: TabMatch;
}

/** Unlike display, joining a group needs a unique match for the whole list from tabs_context_mcp. */
function matchingGroups(all: LocatedTab[], titles: string[], name: string): LocatedTab[][] {
  const expected = [...titles].sort();
  const groups = new Map<string, LocatedTab[]>();
  for (const item of all) {
    const group = groupOf(item.tab.name);
    if (![name, CHROME_TEXT.claudeGroup].includes(baseName(group))) continue;
    const key = JSON.stringify([item.win.id, group]);
    const members = groups.get(key) ?? [];
    members.push(item);
    groups.set(key, members);
  }
  return [...groups.values()].filter((members) => {
    const actual = members.map(({ tab }) => tabTitle(tab.name)).sort();
    return actual.length === expected.length && actual.every((title, i) => title === expected[i]);
  });
}

function destination(all: LocatedTab[], titles: string[], name: string): LocatedTab {
  const candidates = matchingGroups(all, titles, name);
  const match = candidates[0]?.[0];
  if (!match || candidates.length !== 1 || all.some(({ win, tab }) =>
    baseName(groupOf(tab.name)) === name && (win !== match.win || groupOf(tab.name) !== groupOf(match.tab.name))
  )) throw new Error(REASON.noLiveGroup(name));
  return match;
}

/** Chrome exposes strip order, not creation time. Display may fall back to the last match in the frontmost matching window. */
export async function showBuddyTab(desktop: DesktopCommand, name: string, title: string, buddyTitles: string[], stopped?: AbortSignal): Promise<string> {
  const command = untilStopped(desktop, stopped);
  const windows = await chromeWindows(command);
  if (!windows.length) throw new Error(REASON.noChrome);
  let fallback: LocatedTab | undefined;
  for (const win of windows) {
    // Across windows, distinguish an old Claude group by the other titles in the current conversation.
    const tabs = await findTabs(command, win.id, windows.length === 1 ? title : undefined);
    const matches = tabs.filter((tab) => {
      const group = baseName(groupOf(tab.name));
      return tabTitle(tab.name).toLowerCase() === title.toLowerCase() && (group === name || group === CHROME_TEXT.claudeGroup);
    });
    const last = matches.at(-1);
    if (!last) continue;
    fallback ??= { win, tab: last };
    if (windows.length === 1) break;
    const groups = matchingGroups(tabs.map((tab) => ({ win, tab })), buddyTitles, name);
    const current = matches.filter((tab) => groups.some((group) => group.some((item) => item.tab === tab))).at(-1);
    if (current) {
      fallback = { win, tab: current };
      break;
    }
  }
  if (!fallback) throw new Error(REASON.noBuddyTab(title));
  const { win, tab } = fallback;
  if (!tab.states?.includes("selected")) await command(["click", tab.ref_id]);
  if (!win.is_focused) await command(["focus-window", "--window-id", win.id, "--headed"]);
  return tabTitle(tab.name);
}

/**
 * Rename a group of a window: right-click its chip, and in the editor (its title field has the focus at once) paste
 * the new name and press Enter. set-value does not keep the name and a click on the field closes the editor, so the
 * name goes through the clipboard. The teacher's clipboard text comes back afterwards.
 */
async function renameGroup(command: DesktopCommand, cleanup: DesktopCommand, win: WindowInfo, first: TabMatch, name: string): Promise<void> {
  // The two tablist elements of a group have the same name (AMBIGUOUS_TARGET), so use the first tab of the group.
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
  if (!field?.match?.states?.includes("focused")) {
    await cleanup(["press", "escape", "--app", CHROME_TEXT.app]).catch(() => {});
    throw new Error(REASON.noGroupEditor);
  }
  const saved = await clipboardText(command);
  try {
    await setClipboard(command, name);
    for (const key of ["ctrl+a", "ctrl+v", "return"]) await command(["press", key, "--app", CHROME_TEXT.app]);
  } catch (err) {
    await cleanup(["press", "escape", "--app", CHROME_TEXT.app]).catch(() => {});
    throw err;
  } finally {
    if (saved !== null) await setClipboard(cleanup, saved);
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
/** adopt_tab gives up after this time when the tab must rename the group or move to the Chrome window of the 夥伴 tab group. */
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
  /** Called once when the tab must rename the group or move to another window. adoptTab gives more time then. */
  onMove: () => void = () => {};
  /** The Chrome menus that this run opened and that are still open, the outer one first. */
  private openMenus: OpenMenu[] = [];

  constructor(
    private readonly command: DesktopCommand,
    private readonly timer: Clock,
    /** The 夥伴 tab group name of this 對話. */
    private readonly name: string,
    private readonly buddyTitles: string[],
    private readonly title: string | undefined,
    public limitMs: number,
  ) {}

  tooLate = () => new Error(REASON.tooLate(this.limitMs));

  /** Run one command, but none after the time limit. */
  private step: DesktopCommand = (args) => (this.late ? Promise.reject(this.tooLate()) : this.command(args));

  async run(): Promise<AdoptResult> {
    const windows = await chromeWindows(this.step);
    if (!windows.length) throw new Error(REASON.noChrome);
    const all: LocatedTab[] = [];
    for (const win of windows) {
      for (const tab of await findTabs(this.step, win.id)) all.push({ win, tab });
    }
    const targets = all.filter(({ win, tab }) => this.title
      ? tabTitle(tab.name) === this.title
      : win.is_focused && tab.states?.includes("selected"));
    const target = targets[0];
    if (!target) throw new Error(this.title ? REASON.noTab(this.title) : REASON.noSelectedTab);
    if (targets.length !== 1) throw new Error(REASON.ambiguous);
    const { win, tab } = target;
    const group = groupOf(tab.name);
    if (group && ![this.name, CHROME_TEXT.claudeGroup].includes(baseName(group))) throw new Error(REASON.teacherGroup(group));
    const { win: buddyWin, tab: first } = destination(all, this.buddyTitles, this.name);
    if (group && win === buddyWin && group === groupOf(first.name)) return { title: tabTitle(tab.name), already: true };
    if (group || CHROME_TEXT.groupNote.test(tab.name)) throw new Error(REASON.teacherGroup(group));
    const title = tabTitle(tab.name);
    if (all.some((item) => item !== target && item.win === buddyWin && tabTitle(item.tab.name) === title)) {
      throw new Error(REASON.ambiguous);
    }
    let current = tab;
    const rename = baseName(groupOf(first.name)) !== this.name;
    if (buddyWin !== win || rename) this.onMove();
    if (rename) {
      await renameGroup(this.step, this.command, buddyWin, first, this.name);
      const renamed = await findTabs(this.step, buddyWin.id);
      const verified = destination(renamed.map((tab) => ({ win: buddyWin, tab })), this.buddyTitles, this.name);
      if (baseName(groupOf(verified.tab.name)) !== this.name) throw new Error(REASON.noLiveGroup(this.name));
      if (win === buddyWin) current = this.uniqueSource(renamed, title);
    }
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

  private uniqueSource(tabs: TabMatch[], title: string): TabMatch {
    const hits = tabs.filter((tab) => tab.name === title && !CHROME_TEXT.groupNote.test(tab.name));
    if (hits.length !== 1) throw new Error(REASON.lostTab);
    return hits[0]!;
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
    return this.uniqueSource(await findTabs(this.step, to.id, tabTitle(tab.name)), tabTitle(tab.name));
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
    const matches = groups.filter((m) => baseName(m.name) === this.name);
    if (matches.length !== 1) throw new Error(REASON.noBuddyGroup);
    await this.step(["click", matches[0]!.ref_id]);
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
  const byTitle = others.filter((m) => {
    const name = m.name.replace(/…$/, "").trim();
    return !!active && !!name && (name === active || name.includes(active) || active.startsWith(name));
  });
  if (byTitle.length === 1) return byTitle[0]!;
  return windowCount === 2 && others.length === 1 ? others[0]! : null;
}

/** Add one ungrouped tab to the verified group. Allow extra time for a rename or a move. */
export async function adoptTab(
  command: DesktopCommand,
  clock: Clock,
  name: string,
  buddyTitles: string[],
  title?: string,
  limitMs = ADOPT_LIMIT_MS,
  moveLimitMs = ADOPT_MOVE_LIMIT_MS,
  stopped?: AbortSignal,
): Promise<AdoptResult> {
  stopped?.throwIfAborted();
  const adoption = new Adoption(command, clock, name, buddyTitles, title, limitMs);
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
  const buddyTitles = z.array(z.string().min(1)).min(1).describe("All full tab titles from this conversation's tabs_context_mcp, including duplicates.");
  return [
    defineTool({
      name: "show_buddy_tab",
      description: "Show a buddy or Claude tab without renaming. Call once after navigate for a new tab, " +
        "or once before work on an existing tab. Stop on failure. Never retry.",
      inputSchema: {
        buddyTitles,
        title: z.string().min(1).describe("Full current title for the target tabId from the latest tabs_context_mcp."),
      },
      run: async ({ title, buddyTitles }, { stopped }) => {
        try {
          return `已顯示夥伴分頁「${await showBuddyTab(command, groupName(), title, buddyTitles, stopped)}」`;
        } catch (err) {
          stopped?.throwIfAborted();
          throw new Error("網頁開好了，但沒辦法切到前面。不要重試。", { cause: err });
        }
      },
    }),
    defineTool({
      name: "adopt_tab",
      description: "Only when the teacher asks: add one ungrouped tab to the verified group. " +
        "Use the latest tabs_context_mcp list. No show_buddy_tab needed. Stop on failure. Never retry.",
      inputSchema: {
        title: z.string().min(1).optional().describe("Exact teacher tab title. Omit only if the original tab is still selected in front."),
        buddyTitles,
      },
      run: async ({ title, buddyTitles }, { stopped }) => {
        try {
          const tab = await adoptTab(command, clock, groupName(), buddyTitles, title, undefined, undefined, stopped);
          return tab.already ? `「${tab.title}」已經是夥伴分頁。` : `已加入夥伴分頁「${tab.title}」。`;
        } catch (err) {
          stopped?.throwIfAborted();
          throw new Error(`${err instanceof Error ? err.message : String(err)}不要重試。`);
        }
      },
    }),
  ];
}
