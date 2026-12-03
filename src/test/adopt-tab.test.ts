// 加入夥伴分頁 (VC-14), tested with a fake agent-desktop command port. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { adoptTab, buddyTabTools, type DesktopCommand } from "../main/buddy-tab";

interface FakeWindow {
  id: string;
  tabs: string[];
  /** The index of the selected tab. */
  selected: number;
  /** The screen position of the window. Windows without it lie on top of each other at 0,0. */
  x?: number;
  y?: number;
}

interface FakeOptions {
  /** The tab groups that the 「將分頁加入群組」 menu lists after 「新群組」, oldest first. */
  groups?: string[];
  /** The focused Chrome window. */
  focused?: string;
  /** Chrome without the 「將分頁加入群組」 item (for example another UI language). */
  noAddToGroup?: boolean;
  /** A command that never answers, to test the time limit. */
  hang?: string;
}

/**
 * A fake zh-TW Chrome on a fake desktop that answers agent-desktop commands like the real CLI
 * (JSON `data`, or a thrown error). A tab in a group has Chrome's note in its name: `<title> - 屬於「<group>」群組`.
 */
function fakeChrome(windows: FakeWindow[], opts: FakeOptions = {}) {
  const groups = opts.groups ?? ["✅Claude", "Claude"];
  let focused = opts.focused ?? windows[0]?.id ?? null;
  /** The open context menu: the tab menu, then the group submenu. */
  let menu: { win: FakeWindow; tab: number; level: "tab" | "group" } | null = null;
  const refs = new Map<string, () => void>();
  const log: string[] = [];
  /** The screen bounds of a tab in the tab strip. */
  const bounds = (win: FakeWindow, tab: number) => ({ x: (win.x ?? 0) + 10 + tab * 200, y: (win.y ?? 0) + 5, width: 180, height: 40 });
  const refTabs = new Map<string, { win: FakeWindow; tab: number }>();
  let snap = 0;
  const flag = (args: string[], name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const inGroup = (t: string) => / - 屬於「[^」]*」群組$/.test(t);
  const tabMenu = (t: string) => [
    "在右側新增分頁",
    ...(opts.noAddToGroup ? [] : inGroup(t) ? ["將分頁加入新群組", "從群組中移除"] : ["將分頁加入群組"]),
    "將分頁移到新視窗",
    "重新載入 Ctrl+R",
    "複製",
  ];
  const command: DesktopCommand = async (args) => {
    const [cmd] = args;
    log.push(args.join(" "));
    if (cmd === opts.hang) return new Promise(() => {});
    if (cmd === "list-windows") {
      assert.equal(flag(args, "--app"), "chrome.exe");
      return windows.map((w) => ({
        app_name: "chrome.exe",
        id: w.id,
        title: `${w.tabs[w.selected]} - Google Chrome`,
        is_focused: w.id === focused,
        minimized: false,
        visible: true,
      }));
    }
    if (cmd === "find" && flag(args, "--surface") === "menu") {
      if (!menu) throw new Error("No menu this surface can root was found for this application");
      assert.equal(flag(args, "--role"), "menuitem");
      const open = menu;
      const id = `s${++snap}`;
      const names = open.level === "tab" ? tabMenu(open.win.tabs[open.tab]!) : ["新群組", ...groups];
      const items = names.map((name, i) => {
        const ref = `@${id}:e${i + 1}`;
        refs.set(ref, () => {
          if (open.level === "tab") {
            if (name === "將分頁加入群組") open.level = "group";
            else {
              if (name === "從群組中移除") open.win.tabs[open.tab] = open.win.tabs[open.tab]!.replace(/ - 屬於「[^」]*」群組$/, "");
              menu = null;
            }
            return;
          }
          if (name !== "新群組") open.win.tabs[open.tab] = `${open.win.tabs[open.tab]} - 屬於「${name}」群組`;
          menu = null;
        });
        return { name, ref_id: ref, role: "menuitem", states: [] };
      });
      const name = flag(args, "--name")?.toLowerCase();
      const hits = name ? items.filter((m) => m.name.toLowerCase().includes(name)) : items;
      if (args.includes("--first")) return { match: hits[0] ?? null, snapshot_id: id };
      return { matches: hits, snapshot_id: id, total_matches: hits.length };
    }
    if (cmd === "find") {
      const win = windows.find((w) => w.id === flag(args, "--window-id"));
      if (!win) throw new Error(`No window with id ${flag(args, "--window-id")}`);
      assert.equal(flag(args, "--role"), "tab");
      const name = flag(args, "--name")?.toLowerCase();
      const selectedOnly = flag(args, "--state") === "selected";
      const hits = win.tabs
        .map((t, i) => ({ t, i }))
        .filter(({ t, i }) => (!name || t.toLowerCase().includes(name)) && (!selectedOnly || i === win.selected));
      const id = `s${++snap}`;
      const toMatch = ({ t, i }: { t: string; i: number }) => {
        const ref = `@${id}:e${i + 1}`;
        refs.set(ref, () => void (win.selected = i));
        refTabs.set(ref, { win, tab: i });
        return { name: t, ref_id: ref, role: "tab", states: i === win.selected ? ["selected"] : [] };
      };
      if (args.includes("--last")) return { match: hits.length ? toMatch(hits.at(-1)!) : null, snapshot_id: id };
      if (args.includes("--first")) return { match: hits.length ? toMatch(hits[0]!) : null, snapshot_id: id };
      return { matches: hits.map(toMatch), snapshot_id: id, total_matches: hits.length };
    }
    if (cmd === "right-click") {
      // Real Chrome: a tab in the tab strip does not take a right-click by ref.
      throw new Error("Target is not actionable: receives_events (occluded by group)");
    }
    if (cmd === "get") {
      const target = refTabs.get(args[1]!);
      if (!target) throw new Error("Stored ref does not match any live element");
      assert.equal(flag(args, "--property"), "bounds");
      return { property: "bounds", value: bounds(target.win, target.tab) };
    }
    if (cmd === "mouse-click") {
      assert.ok(args.includes("--headed"), "mouse-click needs --headed");
      assert.equal(flag(args, "--button"), "right");
      const xy = args.find((a) => a.startsWith("--xy="))?.slice(5);
      assert.ok(xy, "the point is given as --xy=<x>,<y>, so that a negative value works");
      const [px, py] = xy.split(",").map(Number) as [number, number];
      // The click lands on the window in front: the focused one, or the first one.
      const top = windows.find((w) => w.id === focused) ?? windows[0];
      const tab = top?.tabs.findIndex((_, i) => {
        const b = bounds(top, i);
        return px >= b.x && px < b.x + b.width && py >= b.y && py < b.y + b.height;
      });
      if (top && tab !== undefined && tab >= 0) menu = { win: top, tab, level: "tab" };
      return { action: "mouse-click" };
    }
    if (cmd === "click") {
      const target = refs.get(args[1]!);
      if (!target) throw new Error("Stored ref does not match any live element");
      target();
      return { effect: "observed" };
    }
    if (cmd === "focus-window") {
      const win = windows.find((w) => w.id === flag(args, "--window-id"));
      if (!win) throw new Error("window not found");
      focused = win.id;
      return { focused: true };
    }
    if (cmd === "press") {
      assert.equal(args[1], "escape");
      if (menu?.level === "group") menu.level = "tab";
      else menu = null;
      return { action: "press" };
    }
    throw new Error(`fake agent-desktop does not know ${args.join(" ")}`);
  };
  return {
    command,
    log,
    tabs: (id: string) => windows.find((w) => w.id === id)!.tabs,
    menuOpen: () => menu !== null,
    focused: () => focused,
  };
}

function adopt(command: DesktopCommand) {
  const tool = buddyTabTools(command).find((t) => t.name === "adopt_tab");
  assert.ok(tool, "adopt_tab exists");
  return async (title?: string) => tool.run(title === undefined ? {} : { title }, { signal: new AbortController().signal });
}

test("加入夥伴分頁：沒有給標題時，把前景 Chrome 視窗目前的分頁加進夥伴的群組", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", "Example Domain", "法國鬥牛犬 - 屬於「✅Claude」群組"], selected: 1 }]);
  const reply = await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], "Example Domain - 屬於「Claude」群組");
  assert.match(reply, /已加入夥伴分頁「Example Domain」/);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：給標題的一部分時，先找前景的 Chrome 視窗；找到就停，不再找別的視窗", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail"], selected: 0 },
      { id: "w-2", tabs: ["新分頁", "中央氣象署 - 天氣預報"], selected: 0 },
      { id: "w-3", tabs: ["中央氣象署 - 首頁"], selected: 0 },
    ],
    { focused: "w-2" },
  );
  const reply = await adopt(d.command)("氣象署");
  assert.equal(d.tabs("w-2")[1], "中央氣象署 - 天氣預報 - 屬於「Claude」群組");
  assert.equal(d.tabs("w-3")[0], "中央氣象署 - 首頁", "the other window stays as it was");
  assert.match(reply, /已加入夥伴分頁「中央氣象署 - 天氣預報」/);
  assert.ok(!d.log.some((c) => c.includes("w-3")), "no search in the other windows after the match");
});

test("加入夥伴分頁：分頁在背後的視窗時，先把那個視窗拉到前面再按右鍵", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail"], selected: 0 },
      { id: "w-2", tabs: ["Example Domain"], selected: 0 },
    ],
    { focused: "w-1" },
  );
  await adopt(d.command)("example");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.tabs("w-2")[0], "Example Domain - 屬於「Claude」群組");
});

test("加入夥伴分頁：分頁已經在夥伴的群組（「Claude」）裡時，馬上成功，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["法國鬥牛犬 - 维基百科 - 屬於「Claude」群組"], selected: 0 }]);
  const reply = await adopt(d.command)("鬥牛犬");
  assert.match(reply, /「法國鬥牛犬 - 维基百科」已經是夥伴分頁/);
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：只加進名稱剛好是「Claude」的群組，不加進做完的「✅Claude」", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"], selected: 0 }], { groups: ["Claude", "工作", "✅Claude", "Claude Code"] });
  await adopt(d.command)();
  assert.equal(d.tabs("w-1")[0], "Example Domain - 屬於「Claude」群組");
});

test("加入夥伴分頁：沒有 Chrome 視窗時，回傳簡短原因", async () => {
  const d = fakeChrome([]);
  await assert.rejects(adopt(d.command)(), { message: "找不到 Chrome 視窗。" });
});

test("加入夥伴分頁：找不到分頁時，回傳簡短原因，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail"], selected: 0 }]);
  await assert.rejects(adopt(d.command)("法國鬥牛犬"), { message: "Chrome 裡找不到標題有「法國鬥牛犬」的分頁。" });
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：選單裡沒有夥伴的群組時，說明原因，並關掉打開的選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"], selected: 0 }], { groups: ["工作"] });
  await assert.rejects(adopt(d.command)(), /「將分頁加入群組」裡沒有夥伴的群組（Claude）/);
  assert.equal(d.tabs("w-1")[0], "Example Domain", "the tab stays out of every group");
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：分頁選單裡沒有「將分頁加入群組」時，說明原因，並關掉選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"], selected: 0 }], { noAddToGroup: true });
  await assert.rejects(adopt(d.command)(), /分頁選單裡沒有「將分頁加入群組」/);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：agent-desktop 一直沒有回應時，在時限內放棄，並說明原因", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"], selected: 0 }], { hang: "mouse-click" });
  const start = Date.now();
  await assert.rejects(adoptTab(d.command, undefined, 50), { message: "加入夥伴分頁超過 0.05 秒，放棄了。" });
  assert.ok(Date.now() - start < 1_000);
});

test("加入夥伴分頁：工具的時限是 5 秒", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"], selected: 0 }], { hang: "list-windows" });
  const t = { setTimeout: globalThis.setTimeout };
  let limit = 0;
  globalThis.setTimeout = ((fn: () => void, ms: number) => {
    limit = ms;
    return t.setTimeout(fn, 0);
  }) as typeof setTimeout;
  try {
    await assert.rejects(adopt(d.command)(), { message: "加入夥伴分頁超過 5 秒，放棄了。" });
  } finally {
    globalThis.setTimeout = t.setTimeout;
  }
  assert.equal(limit, 5_000);
});

test("加入夥伴分頁：Chrome 在左邊的螢幕（座標是負的）時，也在分頁的中心按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", "Example Domain"], selected: 1, x: -2900, y: -300 }]);
  await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], "Example Domain - 屬於「Claude」群組");
  assert.ok(d.log.includes("mouse-click --headed --button right --xy=-2600,-275"), d.log.join("\n"));
});

test("加入夥伴分頁：選單裡只有做完的「✅Claude」群組時，說明原因，叫模型先用 tabs_context_mcp", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"], selected: 0 }], { groups: ["✅Claude"] });
  await assert.rejects(adopt(d.command)(), /沒有夥伴的群組（Claude）。先用 tabs_context_mcp/);
  assert.equal(d.tabs("w-1")[0], "Example Domain");
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：分頁在做完的「✅Claude」群組裡時，先從群組中移除，再加進「Claude」", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", "Example Domain - 屬於「✅Claude」群組"], selected: 1 }]);
  const reply = await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], "Example Domain - 屬於「Claude」群組");
  assert.match(reply, /已加入夥伴分頁「Example Domain」/);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：分頁在老師自己的群組裡時，也先移出再加進「Claude」（用標題找）", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", "成績單 - 屬於「工作」群組"], selected: 0 }]);
  await adopt(d.command)("成績單");
  assert.equal(d.tabs("w-1")[1], "成績單 - 屬於「Claude」群組");
});
