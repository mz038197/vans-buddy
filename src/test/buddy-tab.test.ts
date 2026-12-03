// 顯示夥伴分頁 (VC-13), tested with the fake Chrome. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buddyTabTools, REASON, type DesktopCommand } from "../main/buddy-tab";
import { fakeChrome, inGroup } from "./fake-chrome";
import { FakeClock } from "./fakes";

function showBuddyTab(command: DesktopCommand) {
  const tool = buddyTabTools(command, new FakeClock()).find((t) => t.name === "show_buddy_tab");
  assert.ok(tool, "show_buddy_tab exists");
  return async (title: string) => tool.run({ title }, { signal: new AbortController().signal });
}

test("顯示夥伴分頁：Chrome 被拉到前面，標題符合的夥伴分頁被選到", async () => {
  const d = fakeChrome([
    { id: "w-1", app: "Code.exe", tabs: ["vans-buddy - Visual Studio Code"] },
    { id: "w-2", tabs: ["(180) YouTube", inGroup("法國鬥牛犬 - 维基百科，自由的百科全书", "Claude")] },
  ]);
  const reply = await showBuddyTab(d.command)("法國鬥牛犬");
  assert.equal(d.focused(), "w-2");
  assert.match(d.selectedTab("w-2")!, /法國鬥牛犬/);
  assert.match(reply, /法國鬥牛犬 - 维基百科/);
  assert.doesNotMatch(reply, /屬於/, "the reply leaves out Chrome's group note");
});

test("顯示夥伴分頁：標題不分大小寫；有好幾個符合時，選最後一個（最新的夥伴分頁）", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: [inGroup("Wiki A", "Claude"), "YouTube", inGroup("wiki B", "Claude")] }]);
  await showBuddyTab(d.command)("WIKI");
  assert.equal(d.selectedTab("w-2"), inGroup("wiki B", "Claude"));
  assert.equal(d.focused(), "w-2");
});

test("顯示夥伴分頁：有兩個 Chrome 視窗時，拉到前面的是有這個夥伴分頁的視窗", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["Gmail"] },
    { id: "w-2", tabs: ["新分頁", inGroup("Google 搜尋 - CNN", "Claude")] },
  ]);
  await showBuddyTab(d.command)("CNN");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.selectedTab("w-2"), inGroup("Google 搜尋 - CNN", "Claude"));
});

test("顯示夥伴分頁：只選夥伴的分頁群組（「Claude」）裡的分頁，不選標題相近的老師分頁", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["CNN 首頁", inGroup("CNN 新聞", "工作"), inGroup("CNN 舊的", "✅Claude")] },
    { id: "w-2", tabs: ["新分頁", inGroup("Google 搜尋 - CNN", "Claude"), "CNN 最新"] },
  ]);
  await showBuddyTab(d.command)("CNN");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.selectedTab("w-2"), inGroup("Google 搜尋 - CNN", "Claude"));
  assert.equal(d.selectedTab("w-1"), "CNN 首頁", "the teacher's window stays as it was");
});

test("顯示夥伴分頁：只有老師的分頁符合時，說明找不到夥伴分頁，不把 Chrome 拉到前面", async () => {
  const d = fakeChrome([{ id: "w-2", tabs: ["法國鬥牛犬 - 维基百科", inGroup("法國鬥牛犬", "✅Claude")] }]);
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
