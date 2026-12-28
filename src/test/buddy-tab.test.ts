// 顯示夥伴分頁 (VC-13), tested with the fake Chrome. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buddyGroupName, buddyTabTools, REASON } from "../main/buddy-tab";
import type { DesktopCommand } from "../main/desktop-types";
import { fakeChrome, inGroup } from "./fake-chrome";
import { FakeClock } from "./fakes";

/** The name of the 夥伴 tab group of this 對話. */
const SESSION = "夥伴 14:05";
/** The same group as Chrome shows it while Claude in Chrome works: with a status mark in front. */
const LIVE = "⌛夥伴 14:05";

function showBuddyTab(command: DesktopCommand) {
  const tool = buddyTabTools(command, new FakeClock(), () => SESSION).find((t) => t.name === "show_buddy_tab");
  assert.ok(tool, "show_buddy_tab exists");
  return async (title: string) => tool.run({ title }, { signal: new AbortController().signal });
}

test("夥伴的分頁群組名稱：每個對話一個，「夥伴 時:分」，用對話開始的時間", () => {
  assert.equal(buddyGroupName(new Date(2026, 11, 3, 9, 5).getTime()), "夥伴 09:05");
  assert.equal(buddyGroupName(new Date(2026, 11, 3, 14, 30).getTime()), "夥伴 14:30");
});

test("顯示夥伴分頁：Chrome 被拉到前面，標題符合的夥伴分頁被選到", async () => {
  const d = fakeChrome([
    { id: "w-1", app: "Code.exe", tabs: ["vans-buddy - Visual Studio Code"] },
    { id: "w-2", tabs: ["(180) YouTube", inGroup("法國鬥牛犬 - 维基百科，自由的百科全书", LIVE)] },
  ]);
  const reply = await showBuddyTab(d.command)("法國鬥牛犬");
  assert.equal(d.focused(), "w-2");
  assert.match(d.selectedTab("w-2")!, /法國鬥牛犬/);
  assert.match(reply, /法國鬥牛犬 - 维基百科/);
  assert.doesNotMatch(reply, /屬於/, "the reply leaves out Chrome's group note");
  assert.ok(!d.log.some((c) => c.startsWith("clipboard")), "the group has the name already: no rename");
});

test("顯示夥伴分頁：標題不分大小寫；有好幾個符合時，選最後一個（最新的夥伴分頁）", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: [inGroup("Wiki A", SESSION), "YouTube", inGroup("wiki B", SESSION)] }]);
  await showBuddyTab(d.command)("WIKI");
  assert.equal(d.selectedTab("w-2"), inGroup("wiki B", SESSION));
  assert.equal(d.focused(), "w-2");
});

test("顯示夥伴分頁：有兩個 Chrome 視窗時，拉到前面的是有這個夥伴分頁的視窗", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["Gmail"] },
    { id: "w-2", tabs: ["新分頁", inGroup("Google 搜尋 - CNN", LIVE)] },
  ]);
  await showBuddyTab(d.command)("CNN");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.selectedTab("w-2"), inGroup("Google 搜尋 - CNN", LIVE));
});

test("顯示夥伴分頁：只選這個對話的夥伴分頁群組；舊的「Claude」群組和老師的分頁，標題相近也不選", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["CNN 首頁", inGroup("CNN 新聞", "工作"), inGroup("CNN 舊的", "Claude"), inGroup("CNN 更舊的", "✅夥伴 13:00")] },
    { id: "w-2", tabs: ["新分頁", inGroup("Google 搜尋 - CNN", LIVE), "CNN 最新"] },
  ]);
  await showBuddyTab(d.command)("CNN");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.selectedTab("w-2"), inGroup("Google 搜尋 - CNN", LIVE));
  assert.equal(d.selectedTab("w-1"), "CNN 首頁", "the teacher's window stays as it was");
});

test("顯示夥伴分頁：還沒有這個對話的群組時，把 Claude in Chrome 的「Claude」群組改名成「夥伴 時:分」，老師的剪貼簿不變", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("新分頁", "Claude"), inGroup("法國鬥牛犬", "Claude")] }], { clipboard: "老師的筆記" });
  const reply = await showBuddyTab(d.command)("法國鬥牛犬");
  assert.deepEqual(d.tabs("w-1"), ["Gmail", inGroup("新分頁", SESSION), inGroup("法國鬥牛犬", SESSION)]);
  assert.equal(d.selectedTab("w-1"), inGroup("法國鬥牛犬", SESSION));
  assert.equal(d.focused(), "w-1");
  assert.match(reply, /法國鬥牛犬/);
  assert.equal(d.clipboard(), "老師的筆記", "the teacher's clipboard is back");
  assert.equal(d.editorOpen(), false);
  assert.deepEqual(d.pageKeys, [], "no key went to the web page");
  // The chip is just left of the first tab of the group (tab 1: x 210–390, y 5–45).
  assert.ok(d.log.includes("mouse-click --headed --button right --xy=185,25"), d.log.join(" | "));
});

test("顯示夥伴分頁：改名時，狀態符號不同的「⌛Claude」也算 Claude in Chrome 的群組", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("法國鬥牛犬", "⌛Claude")] }]);
  await showBuddyTab(d.command)("法國鬥牛犬");
  assert.deepEqual(d.tabs("w-1"), [inGroup("法國鬥牛犬", SESSION)]);
});

test("顯示夥伴分頁：有好幾個 Chrome 視窗時，也能把「Claude」群組改名", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["氣象署", inGroup("Example Domain", "⌛Claude")] },
    { id: "w-2", tabs: ["卷積神經網路逐步拆解"] },
    { id: "w-3", tabs: ["Jira Board"] },
  ]);
  const reply = await showBuddyTab(d.command)("Example Domain");
  assert.deepEqual(d.tabs("w-1"), ["氣象署", inGroup("Example Domain", SESSION)]);
  assert.match(reply, /Example Domain/);
  assert.deepEqual(d.pageKeys, [], "no key went to the web page");
});

test("顯示夥伴分頁：老師的剪貼簿不是文字時，改名後不還原，也不說什麼", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("法國鬥牛犬", "Claude")] }], { clipboard: null });
  const reply = await showBuddyTab(d.command)("法國鬥牛犬");
  assert.deepEqual(d.tabs("w-1"), [inGroup("法國鬥牛犬", SESSION)]);
  assert.doesNotMatch(reply, /剪貼簿/);
});

test("顯示夥伴分頁：群組名稱的編輯框沒有打開時，不按任何鍵，說明原因，剪貼簿不變", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("法國鬥牛犬", "Claude")] }], { noEditor: true, clipboard: "老師的筆記" });
  await assert.rejects(showBuddyTab(d.command)("法國鬥牛犬"), { message: REASON.noGroupEditor });
  assert.deepEqual(d.pageKeys, []);
  assert.equal(d.clipboard(), "老師的筆記");
  assert.deepEqual(d.tabs("w-1"), [inGroup("法國鬥牛犬", "Claude")]);
});

test("顯示夥伴分頁：已經有這個對話的群組、但分頁不在裡面時，說明找不到夥伴分頁，不選舊的「Claude」分頁", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("Wiki", LIVE), inGroup("法國鬥牛犬", "Claude")] }]);
  await assert.rejects(showBuddyTab(d.command)("法國鬥牛犬"), { message: REASON.noBuddyTab("法國鬥牛犬") });
  assert.equal(d.focused(), null);
  assert.deepEqual(d.tabs("w-1"), [inGroup("Wiki", LIVE), inGroup("法國鬥牛犬", "Claude")]);
});

test("顯示夥伴分頁：只有老師的分頁符合時，說明找不到夥伴分頁，不把 Chrome 拉到前面", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: ["法國鬥牛犬 - 维基百科", inGroup("法國鬥牛犬", "工作")] }]);
  await assert.rejects(showBuddyTab(d.command)("法國鬥牛犬"), { message: REASON.noBuddyTab("法國鬥牛犬") });
  assert.equal(d.focused(), null);
  assert.equal(d.selectedTab("w-2"), "法國鬥牛犬 - 维基百科");
});

test("顯示夥伴分頁：沒有 Chrome 視窗時，回傳簡短原因，什麼都不動", async () => {
  const d = fakeChrome([{ id: "w-1", app: "msedge.exe", tabs: ["CNN"] }]);
  await assert.rejects(showBuddyTab(d.command)("CNN"), { message: REASON.noChrome });
  assert.equal(d.focused(), null);
});

test("顯示夥伴分頁：找不到分頁時，回傳簡短原因，不把 Chrome 拉到前面", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: ["YouTube"] }]);
  await assert.rejects(showBuddyTab(d.command)("法國鬥牛犬"), { message: REASON.noBuddyTab("法國鬥牛犬") });
  assert.equal(d.focused(), null);
});

test("顯示夥伴分頁：找到分頁以後組員被停掉時，不切換分頁，也不把 Chrome 拉到前面", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("法國鬥牛犬", LIVE)] }]);
  const stop = new AbortController();
  const command: DesktopCommand = async (args) => {
    const result = await d.command(args);
    if (args[0] === "find") stop.abort();
    return result;
  };
  const tool = buddyTabTools(command, new FakeClock(), () => SESSION).find((t) => t.name === "show_buddy_tab")!;
  await assert.rejects(async () => tool.run({ title: "法國鬥牛犬" }, { signal: new AbortController().signal, stopped: stop.signal }));
  assert.ok(!d.log.some((c) => c.includes("click") || c.includes("focus-window")), JSON.stringify(d.log));
});
