// 顯示夥伴分頁 (VC-13), tested with a fake agent-desktop command port. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buddyTabTools, type DesktopCommand } from "../main/buddy-tab";

interface FakeWindow {
  id: string;
  app_name: string;
  title: string;
  tabs: string[];
  /** The index of the selected tab. */
  selected: number;
}

/** A fake desktop that answers agent-desktop commands like the real CLI (JSON `data`, or a thrown error). */
function fakeDesktop(windows: FakeWindow[]) {
  let front: string | null = null;
  const refs = new Map<string, { win: FakeWindow; tab: number }>();
  let snap = 0;
  const flag = (args: string[], name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const command: DesktopCommand = async (args) => {
    const [cmd] = args;
    if (cmd === "list-windows") {
      const app = flag(args, "--app");
      return windows
        .filter((w) => !app || w.app_name.toLowerCase() === app.toLowerCase())
        .map((w) => ({ app_name: w.app_name, id: w.id, title: w.title, is_focused: w.id === front, minimized: false, visible: true }));
    }
    if (cmd === "find") {
      const win = windows.find((w) => w.id === flag(args, "--window-id"));
      if (!win) throw new Error(`No window with id ${flag(args, "--window-id")}`);
      assert.equal(flag(args, "--role"), "tab");
      const name = (flag(args, "--name") ?? "").toLowerCase();
      const hits = win.tabs.map((t, i) => ({ t, i })).filter(({ t }) => t.toLowerCase().includes(name));
      const id = `s${++snap}`;
      const toMatch = ({ t, i }: { t: string; i: number }) => {
        const ref = `@${id}:e${i + 1}`;
        refs.set(ref, { win, tab: i });
        return { name: t, ref_id: ref, role: "tab", states: i === win.selected ? ["selected"] : [] };
      };
      if (args.includes("--last")) return { match: hits.length ? toMatch(hits.at(-1)!) : null, snapshot_id: id };
      return { matches: hits.map(toMatch), snapshot_id: id, total_matches: hits.length };
    }
    if (cmd === "click") {
      const target = refs.get(args[1]!);
      if (!target) throw new Error("Stored ref does not match any live element");
      target.win.selected = target.tab;
      return { effect: "observed" };
    }
    if (cmd === "focus-window") {
      const win = windows.find((w) => w.id === flag(args, "--window-id"));
      if (!win) throw new Error("window not found");
      front = win.id;
      return { focused: true };
    }
    throw new Error(`fake agent-desktop does not know ${args.join(" ")}`);
  };
  return {
    command,
    front: () => front,
    selectedTab: (id: string) => {
      const w = windows.find((x) => x.id === id)!;
      return w.tabs[w.selected];
    },
  };
}

const chrome = (id: string, tabs: string[], selected = 0): FakeWindow => ({
  id,
  app_name: "chrome.exe",
  title: `${tabs[selected]} - Google Chrome`,
  tabs,
  selected,
});

function showBuddyTab(command: DesktopCommand) {
  const tool = buddyTabTools(command).find((t) => t.name === "show_buddy_tab");
  assert.ok(tool, "show_buddy_tab exists");
  return async (title: string) => tool.run({ title }, { signal: new AbortController().signal });
}

test("顯示夥伴分頁：Chrome 被拉到前面，標題符合的夥伴分頁被選到", async () => {
  const d = fakeDesktop([
    { id: "w-1", app_name: "Code.exe", title: "vans-buddy - Visual Studio Code", tabs: [], selected: 0 },
    chrome("w-2", ["(180) YouTube", "法國鬥牛犬 - 维基百科，自由的百科全书 - 屬於「✅Claude」群組"]),
  ]);
  const reply = await showBuddyTab(d.command)("法國鬥牛犬");
  assert.equal(d.front(), "w-2");
  assert.match(d.selectedTab("w-2"), /法國鬥牛犬/);
  assert.match(reply, /法國鬥牛犬 - 维基百科/);
  assert.doesNotMatch(reply, /屬於/, "the reply leaves out Chrome's group note");
});

test("顯示夥伴分頁：標題不分大小寫；有好幾個符合時，選最後一個（最新的夥伴分頁）", async () => {
  const d = fakeDesktop([chrome("w-2", ["Wiki A - 屬於「✅Claude」群組", "YouTube", "wiki B - 屬於「✅Claude」群組"])]);
  await showBuddyTab(d.command)("WIKI");
  assert.equal(d.selectedTab("w-2"), "wiki B - 屬於「✅Claude」群組");
  assert.equal(d.front(), "w-2");
});

test("顯示夥伴分頁：有兩個 Chrome 視窗時，拉到前面的是有這個分頁的視窗", async () => {
  const d = fakeDesktop([chrome("w-1", ["Gmail"]), chrome("w-2", ["新分頁", "Google 搜尋 - CNN"])]);
  await showBuddyTab(d.command)("CNN");
  assert.equal(d.front(), "w-2");
  assert.equal(d.selectedTab("w-2"), "Google 搜尋 - CNN");
});

test("顯示夥伴分頁：沒有 Chrome 視窗時，回傳簡短原因，什麼都不動", async () => {
  const d = fakeDesktop([{ id: "w-1", app_name: "msedge.exe", title: "Edge", tabs: ["CNN"], selected: 0 }]);
  await assert.rejects(showBuddyTab(d.command)("CNN"), { message: "找不到 Chrome 視窗。" });
  assert.equal(d.front(), null);
});

test("顯示夥伴分頁：找不到分頁時，回傳簡短原因，不把 Chrome 拉到前面", async () => {
  const d = fakeDesktop([chrome("w-2", ["YouTube"])]);
  await assert.rejects(showBuddyTab(d.command)("法國鬥牛犬"), { message: "Chrome 裡找不到標題有「法國鬥牛犬」的分頁。" });
  assert.equal(d.front(), null);
});
