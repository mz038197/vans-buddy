// 顯示夥伴分頁 (VC-13), tested with the fake Chrome. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buddyGroupName, buddyTabTools } from "../main/buddy-tab";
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
  return async (title: string, buddyTitles = [title]) => tool.run({ title, buddyTitles }, { signal: new AbortController().signal });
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
  const reply = await showBuddyTab(d.command)("法國鬥牛犬 - 维基百科，自由的百科全书");
  assert.equal(d.focused(), "w-2");
  assert.match(d.selectedTab("w-2")!, /法國鬥牛犬/);
  assert.match(reply, /法國鬥牛犬 - 维基百科/);
  assert.doesNotMatch(reply, /屬於/, "the reply leaves out Chrome's group note");
  assert.ok(!d.log.some((c) => c.startsWith("clipboard")), "the group has the name already: no rename");
});

test("顯示夥伴分頁：標題不分大小寫；有好幾個符合時，選最後一個（最新的夥伴分頁）", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: [inGroup("Wiki", "Claude"), "YouTube", inGroup("wiki", SESSION)] }]);
  await showBuddyTab(d.command)("WIKI");
  assert.equal(d.selectedTab("w-2"), inGroup("wiki", SESSION));
  assert.equal(d.focused(), "w-2");
});

test("顯示夥伴分頁：有兩個 Chrome 視窗時，拉到前面的是有這個夥伴分頁的視窗", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["Gmail"] },
    { id: "w-2", tabs: ["新分頁", inGroup("Google 搜尋 - CNN", LIVE)] },
  ]);
  await showBuddyTab(d.command)("Google 搜尋 - CNN");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.selectedTab("w-2"), inGroup("Google 搜尋 - CNN", LIVE));
});

test("顯示夥伴分頁：只選這個對話的夥伴分頁群組；舊的「Claude」群組和老師的分頁，標題相近也不選", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["CNN 首頁", inGroup("CNN 新聞", "工作"), inGroup("Google 搜尋 - CNN 舊的", "Claude"), inGroup("CNN 更舊的", "✅夥伴 13:00")] },
    { id: "w-2", tabs: ["新分頁", inGroup("Google 搜尋 - CNN", LIVE), "CNN 最新"] },
  ]);
  await showBuddyTab(d.command)("Google 搜尋 - CNN");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.selectedTab("w-2"), inGroup("Google 搜尋 - CNN", LIVE));
  assert.equal(d.selectedTab("w-1"), "CNN 首頁", "the teacher's window stays as it was");
});

test("顯示夥伴分頁：只查一次，選最後一個同名 Claude 分頁，不改名也不用剪貼簿", async () => {
  const d = fakeChrome([{ id: "w", tabs: [inGroup("Wiki", "Claude"), inGroup("Wiki", "⌛Claude"), "Wiki", inGroup("Wiki", "老師")] }]);
  await showBuddyTab(d.command)("Wiki");
  assert.equal(d.selectedTab("w"), inGroup("Wiki", "⌛Claude"));
  assert.deepEqual(d.log.map((line) => line.split(" ")[0]), ["list-windows", "find", "click", "focus-window"]);
});

test("顯示夥伴分頁：兩個視窗有同名分頁時，優先選清單符合本對話的群組", async () => {
  const d = fakeChrome([
    { id: "old", tabs: [inGroup("Wiki", "✅Claude")] },
    { id: "new", tabs: [inGroup("Mail", "Claude"), inGroup("Wiki", "Claude")] },
  ], { focused: "old" });
  await showBuddyTab(d.command)("Wiki", ["Wiki", "Mail"]);
  assert.equal(d.focused(), "new");
  assert.equal(d.selectedTab("new"), inGroup("Wiki", "Claude"));
  assert.equal(d.log.filter((line) => line.startsWith("find ")).length, 2);
});

test("顯示夥伴分頁：目標已在前景時不點擊也不切換視窗", async () => {
  const d = fakeChrome([{ id: "w", tabs: [inGroup("Wiki", "✅Claude"), inGroup("Wiki A", "Claude")] }], { focused: "w" });
  await showBuddyTab(d.command)("Wiki");
  assert.deepEqual(d.log.map((line) => line.split(" ")[0]), ["list-windows", "find"]);
});

test("顯示夥伴分頁：只有老師的分頁符合時，說明找不到夥伴分頁，不把 Chrome 拉到前面", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: ["法國鬥牛犬 - 维基百科", inGroup("法國鬥牛犬", "工作")] }]);
  await assert.rejects(showBuddyTab(d.command)("法國鬥牛犬"), /網頁開好了，但沒辦法切到前面.*不要重試/);
  assert.equal(d.focused(), null);
  assert.equal(d.selectedTab("w-2"), "法國鬥牛犬 - 维基百科");
});

test("顯示夥伴分頁：沒有 Chrome 視窗時，回傳簡短原因，什麼都不動", async () => {
  const d = fakeChrome([{ id: "w-1", app: "msedge.exe", tabs: ["CNN"] }]);
  await assert.rejects(showBuddyTab(d.command)("CNN"), /網頁開好了，但沒辦法切到前面.*不要重試/);
  assert.equal(d.focused(), null);
});

test("顯示夥伴分頁：找不到分頁時，回傳簡短原因，不把 Chrome 拉到前面", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: ["YouTube"] }]);
  await assert.rejects(showBuddyTab(d.command)("法國鬥牛犬"), /網頁開好了，但沒辦法切到前面.*不要重試/);
  assert.equal(d.focused(), null);
});

test("顯示夥伴分頁：查詢逾時只試一次，回報無法切換", async () => {
  let calls = 0;
  const d = fakeChrome([{ id: "w", tabs: ["Gmail"] }]);
  await assert.rejects(showBuddyTab(async (args) => {
    if (args[0] !== "find") return d.command(args);
    calls++;
    throw new Error("timeout");
  })("Wiki"), /網頁開好了，但沒辦法切到前面.*不要重試/);
  assert.equal(calls, 1);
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
  await assert.rejects(async () => tool.run({ title: "法國鬥牛犬", buddyTitles: ["法國鬥牛犬"] }, { signal: new AbortController().signal, stopped: stop.signal }));
  assert.ok(!d.log.some((c) => c.includes("click") || c.includes("focus-window")), JSON.stringify(d.log));
});
