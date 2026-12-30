// A fake zh-TW Chrome on a fake desktop for the 夥伴分頁 tools (adopt_tab). It never runs the real program.
import assert from "node:assert/strict";
import type { DesktopCommand } from "../main/desktop-types";

export interface FakeWindow {
  id: string;
  /** The program of the window. Default: chrome.exe. */
  app?: string;
  /** The process of the program. Default: 11. */
  pid?: number;
  tabs: string[];
  /** The index of the selected tab. Default: 0. */
  selected?: number;
  /** The screen position of the window. Windows without it lie on top of each other at 0,0. */
  x?: number;
  y?: number;
}

export interface FakeChromeOptions {
  /**
   * The tab groups that the 「將分頁加入群組」 submenu lists after 「新群組」. Default: as real Chrome, the groups of
   * the tabs in the same window, in tab order. Give it to make the submenu differ from the tabs.
   */
  groups?: string[];
  /** How the 「將分頁移到其他視窗」 submenu names a window: its active tab title (default), or "N 個分頁". */
  windowItems?: "title" | "count";
  /** The focused window. Default: none, for example when the 夥伴 or another program is in front. */
  focused?: string;
  /** Chrome without the 「將分頁加入群組」 item (for example another UI language). */
  noAddToGroup?: boolean;
  /** A command that never answers, to test the time limit. */
  hang?: string;
  /** A command that waits until the test calls release(), and then does its work. */
  hold?: string;
  /**
   * The 「要移除分頁並刪除群組嗎？」 dialog: "uia" (default) answers find with its buttons; "slow" times out on every
   * find, as real Chrome did, so only a mouse click on the button works. "no-focus": as "slow", and focus-window on the
   * dialog also fails, as real Chrome did ("Target window did not become foreground"). A mouse click still works.
   */
  dialog?: "uia" | "slow" | "no-focus";
  /** The teacher's clipboard: text, or null for something that is not text (for example a picture). Default: "老師的文字". */
  clipboard?: string | null;
  /** A right-click on a group chip opens no editor (for example Chrome changed). */
  noEditor?: boolean;
}

/** The dialog that Chrome opens when 「從群組中移除」 takes the last tab out of its group. */
export const DELETE_GROUP_DIALOG = { id: "dlg-1", title: "要移除分頁並刪除群組嗎？", bounds: { x: 100, y: 200, width: 924, height: 422 } };

/** The name that Chrome gives a tab in a group. */
export const inGroup = (title: string, group: string) => `${title} - 屬於「${group}」群組`;

const GROUP_NOTE = / - 屬於「[^」]*」群組$/;

/** One open Chrome menu: the tab menu of a tab, and then its group submenu or its move submenu. */
interface OpenMenu {
  win: FakeWindow;
  tab: number;
  level: "tab" | "group" | "move";
}

/**
 * A fake desktop that answers agent-desktop commands like the real CLI (JSON `data`, or a thrown error).
 * A tab in a group has Chrome's note in its name: `<title> - 屬於「<group>」群組`.
 */
export function fakeChrome(windows: FakeWindow[], opts: FakeChromeOptions = {}) {
  let focused: string | null = opts.focused ?? null;
  let menu: OpenMenu | null = null;
  /** What a click on a ref does. */
  const refs = new Map<string, () => void>();
  /** The tab of a tab ref. */
  const refTabs = new Map<string, { win: FakeWindow; tab: number }>();
  const log: string[] = [];
  let snap = 0;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  /** The open delete-group dialog: the tab that leaves its group when the teacher (or the tool) clicks 「刪除群組」. */
  let dialog: { win: FakeWindow; tab: number } | null = null;
  /** What was clicked in the dialog, for example 「刪除群組」. */
  const dialogClicks: string[] = [];
  const answerDialog = (button: string) => {
    dialogClicks.push(button);
    if (button === "刪除群組" && dialog) dialog.win.tabs[dialog.tab] = dialog.win.tabs[dialog.tab]!.replace(GROUP_NOTE, "");
    if (button !== "不再詢問這個問題") dialog = null;
  };
  /** The dialog area of each control, as parts of the dialog size (from a screenshot of real Chrome). */
  let clipboard: string | null = opts.clipboard === undefined ? "老師的文字" : opts.clipboard;
  /**
   * The group title editor that a right-click on a group chip opens. Its title field has the focus at once, as in
   * real Chrome. `text` is the field text; Enter gives the group this name.
   */
  let editor: { win: FakeWindow; group: string; text: string; all: boolean } | null = null;
  /** Keys that went to a web page because no editor or menu was open. They must never happen. */
  const pageKeys: string[] = [];
  const dialogAreas = [
    { name: "不再詢問這個問題", x: [0.03, 0.4], y: [0.55, 0.65] },
    { name: "刪除群組", x: [0.52, 0.72], y: [0.7, 0.85] },
    { name: "取消", x: [0.76, 0.94], y: [0.7, 0.85] },
  ];

  const selectedOf = (win: FakeWindow) => win.selected ?? 0;
  const isChrome = (win: FakeWindow) => (win.app ?? "chrome.exe") === "chrome.exe";
  /** The screen bounds of a tab in the tab strip. */
  const bounds = (win: FakeWindow, tab: number) => ({ x: (win.x ?? 0) + 10 + tab * 200, y: (win.y ?? 0) + 5, width: 180, height: 40 });
  const flag = (args: string[], name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const chromeWindows = () => windows.filter(isChrome);
  const plain = (t: string) => t.replace(GROUP_NOTE, "");
  /** The groups of the tabs of a window, in tab order. */
  const groupsOf = (win: FakeWindow) => [...new Set(win.tabs.map((t) => /「([^」]*)」群組$/.exec(t)?.[1]).filter((g): g is string => !!g))];
  const tabMenu = (t: string) => [
    "在右側新增分頁",
    ...(opts.noAddToGroup ? [] : GROUP_NOTE.test(t) ? ["將分頁加入新群組", "從群組中移除"] : ["將分頁加入群組"]),
    // With one Chrome window, Chrome offers only a new window; with more, a submenu of the windows.
    chromeWindows().length > 1 ? "將分頁移到其他視窗" : "將分頁移到新視窗",
    "重新載入 Ctrl+R",
    "複製",
  ];
  /** The other Chrome windows, as the move submenu lists them. */
  const moveTargets = (from: FakeWindow) =>
    chromeWindows()
      .filter((w) => w !== from)
      .map((w) => ({ win: w, name: opts.windowItems === "count" ? `${w.tabs.length} 個分頁` : plain(w.tabs[selectedOf(w)] ?? "") }));
  /** Move a tab to the end of another window and select it there. It leaves its group. */
  const moveTab = (from: FakeWindow, tab: number, to: FakeWindow) => {
    const [name] = from.tabs.splice(tab, 1);
    if (selectedOf(from) >= from.tabs.length) from.selected = Math.max(0, from.tabs.length - 1);
    to.tabs.push(plain(name!));
    to.selected = to.tabs.length - 1;
  };
  /** Return all matches, or only the first or the last one, as the real find does. */
  const answer = <T>(args: string[], hits: T[], id: string) => {
    if (args.includes("--last")) return { match: hits.at(-1) ?? null, snapshot_id: id };
    if (args.includes("--first")) return { match: hits[0] ?? null, snapshot_id: id };
    assert.equal(flag(args, "--limit"), "0", "find without --first or --last gives all matches only with --limit 0");
    return { matches: hits, snapshot_id: id, total_matches: hits.length };
  };

  const findMenuItems = (args: string[]) => {
    if (!menu) throw new Error("No menu this surface can root was found for this application");
    assert.equal(flag(args, "--role"), "menuitem");
    const open = menu;
    const id = `s${++snap}`;
    const targets = moveTargets(open.win);
    const names =
      open.level === "tab"
        ? tabMenu(open.win.tabs[open.tab]!)
        : open.level === "move"
          ? ["新視窗", ...targets.map((t) => t.name)]
          : ["新群組", ...(opts.groups ?? groupsOf(open.win))];
    const items = names.map((name, i) => {
      const ref = `@${id}:e${i + 1}`;
      refs.set(ref, () => {
        if (open.level === "tab" && (name === "將分頁加入群組" || name === "將分頁移到其他視窗")) {
          open.level = name === "將分頁加入群組" ? "group" : "move";
          return;
        }
        if (open.level === "move") {
          // Real Chrome: 「新視窗」 opens a window that agent-desktop cannot read at once.
          if (name === "新視窗") throw new Error("UI Automation could not resolve a window root");
          moveTab(open.win, open.tab, targets[i - 1]!.win);
          menu = null;
          return;
        }
        if (open.level === "group" && name === "新群組") throw new Error("UI Automation could not resolve a window root");
        if (open.level === "tab" && name === "從群組中移除") {
          const group = /「([^」]*)」群組$/.exec(open.win.tabs[open.tab]!)?.[1];
          const inSameGroup = open.win.tabs.filter((t) => t.endsWith(`「${group}」群組`)).length;
          // The last tab of a group: Chrome asks first, and the tab stays until the dialog is answered.
          if (inSameGroup === 1) dialog = { win: open.win, tab: open.tab };
          else open.win.tabs[open.tab] = open.win.tabs[open.tab]!.replace(GROUP_NOTE, "");
        }
        if (open.level === "group" && name !== "新群組") open.win.tabs[open.tab] = inGroup(open.win.tabs[open.tab]!, name);
        menu = null;
      });
      return { name, ref_id: ref, role: "menuitem", states: [] };
    });
    return answer(args, items, id);
  };

  const findTabs = (args: string[]) => {
    const win = windows.find((w) => w.id === flag(args, "--window-id"));
    if (!win) throw new Error(`No window with id ${flag(args, "--window-id")}`);
    assert.equal(flag(args, "--role"), "tab");
    const name = flag(args, "--name")?.toLowerCase();
    const selectedOnly = flag(args, "--state") === "selected";
    const id = `s${++snap}`;
    const hits = win.tabs
      .map((t, i) => ({ t, i }))
      .filter(({ t, i }) => (!name || t.toLowerCase().includes(name)) && (!selectedOnly || i === selectedOf(win)))
      .map(({ t, i }) => {
        const ref = `@${id}:e${i + 1}`;
        refs.set(ref, () => void (win.selected = i));
        refTabs.set(ref, { win, tab: i });
        return { name: t, ref_id: ref, role: "tab", states: i === selectedOf(win) ? ["selected"] : [] };
      });
    return answer(args, hits, id);
  };

  const mouseClick = (args: string[]) => {
    assert.ok(args.includes("--headed"), "mouse-click needs --headed");
    const xy = args.find((a) => a.startsWith("--xy="))?.slice(5);
    assert.ok(xy, "the point is given as --xy=<x>,<y>, so that a negative value works");
    const [px, py] = xy.split(",").map(Number) as [number, number];
    if (flag(args, "--button") === "left") {
      assert.ok(dialog, "a left click only on the delete-group dialog");
      // The dialog is always on top, so it takes the click even when focus-window on it failed (real Chrome).
      if (opts.dialog !== "no-focus") assert.equal(focused, DELETE_GROUP_DIALOG.id, "the tool brings the dialog to the front first");
      const b = DELETE_GROUP_DIALOG.bounds;
      const [rx, ry] = [(px - b.x) / b.width, (py - b.y) / b.height];
      const hit = dialogAreas.find((a) => rx >= a.x[0] && rx < a.x[1] && ry >= a.y[0] && ry < a.y[1]);
      if (hit) answerDialog(hit.name);
      return { action: "mouse-click" };
    }
    assert.equal(flag(args, "--button"), "right");
    // The click lands on the window in front: the focused one, or the first one.
    const top = windows.find((w) => w.id === focused) ?? windows[0];
    // A group chip sits just left of the first tab of its group.
    for (const group of top ? groupsOf(top) : []) {
      const first = top!.tabs.findIndex((t) => t.endsWith(`「${group}」群組`));
      const b = bounds(top!, first);
      if (px >= b.x - 40 && px < b.x - 10 && py >= b.y && py < b.y + b.height) {
        if (!opts.noEditor) editor = { win: top!, group, text: group, all: false };
        return { action: "mouse-click" };
      }
    }
    const tab = top?.tabs.findIndex((_, i) => {
      const b = bounds(top, i);
      return px >= b.x && px < b.x + b.width && py >= b.y && py < b.y + b.height;
    });
    if (top && tab !== undefined && tab >= 0) menu = { win: top, tab, level: "tab" };
    return { action: "mouse-click" };
  };

  const command: DesktopCommand = async (args) => {
    const [cmd] = args;
    log.push(args.join(" "));
    if (cmd === opts.hang) return new Promise(() => {});
    if (cmd === opts.hold) await held;
    switch (cmd) {
      case "list-windows": {
        const app = flag(args, "--app");
        const extra = dialog && (!app || app === "chrome.exe")
          ? [{ app_name: "chrome.exe", id: DELETE_GROUP_DIALOG.id, title: DELETE_GROUP_DIALOG.title, bounds: DELETE_GROUP_DIALOG.bounds, is_focused: focused === DELETE_GROUP_DIALOG.id, minimized: false, visible: true }]
          : [];
        return windows
          .filter((w) => !app || (w.app ?? "chrome.exe").toLowerCase() === app.toLowerCase())
          .map((w) => ({
            app_name: w.app ?? "chrome.exe",
            id: w.id,
            pid: w.pid ?? 11,
            title: isChrome(w) ? `${plain(w.tabs[selectedOf(w)] ?? "")} - Google Chrome` : w.tabs[0] ?? "",
            is_focused: w.id === focused,
            minimized: false,
            visible: true,
          }))
          .concat(extra as never[]);
      }
      case "find":
        if (flag(args, "--role") === "textfield") {
          assert.equal(flag(args, "--name"), "分頁群組標題");
          const windowId = flag(args, "--window-id");
          // Real agent-desktop: a find by --app alone fails when the app has more than one window. The fake counts
          // only the Chrome windows with tabs; the delete-group dialog is never open during a rename.
          if (flag(args, "--app") && !windowId && chromeWindows().length > 1) {
            throw new Error("More than one window matches the target");
          }
          const id = `s${++snap}`;
          const field = editor && (!windowId || windowId === editor.win.id) ? [{ name: "分頁群組標題", ref_id: `@${id}:e1`, role: "textfield", states: ["focused"] }] : [];
          return answer(args, field, id);
        }
        if (flag(args, "--window-id") === DELETE_GROUP_DIALOG.id) {
          if (!dialog) throw new Error("window not found");
          if (opts.dialog === "slow" || opts.dialog === "no-focus") throw new Error("UI Automation timed out");
          assert.equal(flag(args, "--role"), "button");
          const id = `s${++snap}`;
          const name = flag(args, "--name");
          const buttons = ["刪除群組", "取消"].filter((b) => !name || b.includes(name)).map((b, i) => {
            const ref = `@${id}:e${i + 1}`;
            refs.set(ref, () => answerDialog(b));
            return { name: b, ref_id: ref, role: "button", states: [] };
          });
          return answer(args, buttons, id);
        }
        return flag(args, "--surface") === "menu" ? findMenuItems(args) : findTabs(args);
      case "right-click":
        // Real Chrome: a tab in the tab strip does not take a right-click by ref.
        throw new Error("Target is not actionable: receives_events (occluded by group)");
      case "get": {
        const target = refTabs.get(args[1]!);
        if (!target) throw new Error("Stored ref does not match any live element");
        assert.equal(flag(args, "--property"), "bounds");
        return { property: "bounds", value: bounds(target.win, target.tab) };
      }
      case "mouse-click":
        return mouseClick(args);
      case "click": {
        const target = refs.get(args[1]!);
        if (!target) throw new Error("Stored ref does not match any live element");
        target();
        return { effect: "observed" };
      }
      case "focus-window": {
        if (flag(args, "--window-id") === DELETE_GROUP_DIALOG.id && dialog) {
          if (opts.dialog === "no-focus") throw new Error("Target window did not become foreground before headed delivery");
          focused = DELETE_GROUP_DIALOG.id;
          return { focused: true };
        }
        const win = windows.find((w) => w.id === flag(args, "--window-id"));
        if (!win) throw new Error("window not found");
        focused = win.id;
        return { focused: true };
      }
      case "press": {
        const key = args[1]!;
        if (key === "escape") {
          if (editor) editor = null;
          else if (menu?.level === "group" || menu?.level === "move") menu.level = "tab";
          else menu = null;
          return { action: "press" };
        }
        if (!editor) {
          pageKeys.push(key);
          return { action: "press" };
        }
        if (key === "ctrl+a") editor.all = true;
        else if (key === "ctrl+v") {
          editor.text = (editor.all ? "" : editor.text) + (clipboard ?? "");
          editor.all = false;
        } else if (key === "return") {
          const { win, group, text } = editor;
          win.tabs = win.tabs.map((t) => (t.endsWith(`「${group}」群組`) ? inGroup(plain(t), text) : t));
          editor = null;
        } else throw new Error(`fake editor does not know ${key}`);
        return { action: "press" };
      }
      case "clipboard-get":
        if (clipboard === null) throw new Error("The clipboard has no text");
        return { format: "text", text: clipboard };
      case "clipboard-set":
        if (!args.includes("--headed")) throw new Error("POLICY_DENIED: clipboard-set needs --headed");
        clipboard = args.at(-1)!;
        return { action: "clipboard-set" };
    }
    throw new Error(`fake agent-desktop does not know ${args.join(" ")}`);
  };

  return {
    command,
    log,
    tabs: (id: string) => windows.find((w) => w.id === id)!.tabs,
    selectedTab: (id: string) => {
      const w = windows.find((x) => x.id === id)!;
      return w.tabs[selectedOf(w)];
    },
    menuOpen: () => menu !== null,
    dialogOpen: () => dialog !== null,
    editorOpen: () => editor !== null,
    clipboard: () => clipboard,
    pageKeys,
    dialogClicks,
    focused: () => focused,
    /** Let the held command go on. */
    release: () => release(),
  };
}
