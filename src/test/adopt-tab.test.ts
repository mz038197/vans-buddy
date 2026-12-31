// 加入夥伴分頁 (VC-14), tested with the fake Chrome and a fake clock. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { adoptTab, buddyTabTools, REASON } from "../main/buddy-tab";
import type { DesktopCommand } from "../main/desktop-types";
import { fakeChrome, inGroup } from "./fake-chrome";
import { FakeClock } from "./fakes";

/** The name of the 夥伴 tab group of this 對話. */
const SESSION = "夥伴 14:05";
/** The same group as Chrome shows it while Claude in Chrome works: with a status mark in front. */
const LIVE = "⌛夥伴 14:05";

/** The 專用 Chrome is not open. */
const noPages = { chromePid: async () => null, usesTeacherTab: () => {} };

function adopt(command: DesktopCommand, clock = new FakeClock(), pages: Parameters<typeof buddyTabTools>[3] = noPages) {
  const tool = buddyTabTools(command, clock, () => SESSION, pages).find((t) => t.name === "adopt_tab");
  assert.ok(tool, "adopt_tab exists");
  return async (title?: string, buddyTabs = [BLANK]) => tool.run({ title, buddyTabs }, { signal: new AbortController().signal });
}

/** The empty tab of a new group, as tabs_context_mcp gives it (real Chrome, 2026-12-31). Its title is English, but zh-TW Chrome shows 「新分頁」. */
const BLANK = { title: "New Tab", url: "chrome://newtab/" };
/** A tab with a web page, as tabs_context_mcp gives it. */
const web = (title: string) => ({ title, url: "https://example.com/" });

/** A 夥伴分頁 of this 對話: the 夥伴 tab group is in its window. */
const BUDDY = inGroup("新分頁", LIVE);

/** Let the fake commands that are ready run to their end. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

test("加入夥伴分頁：用本對話完整分頁清單確認 Claude 群組，再改名並加入原先選取的分頁", async () => {
  const d = fakeChrome([{ id: "w", tabs: ["Gmail", inGroup("舊的", "✅Claude"), inGroup("清單", "⌛Claude")] }]);
  await adopt(d.command)("Gmail", [web("清單")]);
  assert.deepEqual(d.tabs("w"), [inGroup("Gmail", SESSION), inGroup("舊的", "✅Claude"), inGroup("清單", SESSION)]);
  assert.equal(d.clipboard(), "老師的文字");
  assert.deepEqual(d.pageKeys, []);
});

for (const url of ["chrome://newtab/", "chrome://new-tab-page/"]) {
  test(`加入夥伴分頁：新對話的群組只有空白分頁時，用網址 ${url} 認出它，不管擴充功能給的標題`, async () => {
    for (const title of ["New Tab", "新分頁", ""]) {
      const d = fakeChrome([{ id: "w", tabs: ["Notion", "维基百科，自由的百科全书", inGroup("新分頁", "Claude")], selected: 1 }], { focused: "w" });
      const reply = await adopt(d.command)("维基百科，自由的百科全书", [{ title, url }]);
      assert.match(reply, /已把「维基百科，自由的百科全书」加入群組/);
      assert.deepEqual(d.tabs("w"), ["Notion", inGroup("维基百科，自由的百科全书", SESSION), inGroup("新分頁", SESSION)]);
      assert.equal(d.clipboard(), "老師的文字");
      assert.deepEqual(d.pageKeys, []);
    }
  });
}

test("加入夥伴分頁：同一個對話再加入一頁時，空白分頁和先前加入的分頁都認得，不再改名", async () => {
  const d = fakeChrome([{ id: "w", tabs: ["Gmail", inGroup("Wiki", LIVE), BUDDY] }]);
  await adopt(d.command)("Gmail", [web("Wiki"), BLANK]);
  assert.equal(d.tabs("w")[0], inGroup("Gmail", LIVE));
  assert.ok(!d.log.some((line) => line.startsWith("clipboard-set")));
});

test("加入夥伴分頁：網頁的標題剛好是「New Tab」時，不當成空白分頁", async () => {
  const d = fakeChrome([{ id: "w", tabs: ["Gmail", inGroup("新分頁", "Claude")] }]);
  await assert.rejects(adopt(d.command)("Gmail", [web("New Tab")]), { message: REASON.noLiveGroup(SESSION) + "不要重試。" });
  assert.ok(!d.log.some((line) => line.startsWith("mouse-click")));
});

test("加入夥伴分頁：改名中止時還原剪貼簿，不再送出改名", async () => {
  const d = fakeChrome([{ id: "w", tabs: ["Gmail", inGroup("Wiki", "Claude")] }]);
  const stop = new AbortController();
  const command: DesktopCommand = async (args) => {
    const result = await d.command(args);
    if (args[0] === "clipboard-set") stop.abort();
    return result;
  };
  const tool = buddyTabTools(command, new FakeClock(), () => SESSION, noPages).find((t) => t.name === "adopt_tab")!;
  await assert.rejects(async () => tool.run({ title: "Gmail", buddyTabs: [web("Wiki")] }, { signal: stop.signal, stopped: stop.signal }));
  await settle();
  assert.equal(d.clipboard(), "老師的文字");
  assert.equal(d.editorOpen(), false);
  assert.deepEqual(d.tabs("w"), ["Gmail", inGroup("Wiki", "Claude")]);
});

test("加入夥伴分頁：不接受名稱只有末尾相同的老師群組或缺少分頁的清單", async () => {
  for (const tabs of [[inGroup("Wiki", "★Claude")], [inGroup("Wiki", "Claude"), inGroup("Mail", "Claude")]]) {
    const d = fakeChrome([{ id: "w", tabs: ["Gmail", ...tabs] }]);
    await assert.rejects(adopt(d.command)("Gmail", [web("Wiki")]), /無法確認.*不要重試/);
    assert.ok(!d.log.some((line) => line.startsWith("mouse-click")));
  }
});

test("加入夥伴分頁：沒有給標題時，把前景 Chrome 視窗目前的分頁加進夥伴的分頁群組", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", "Example Domain", inGroup("法國鬥牛犬", "✅Claude"), BUDDY], selected: 1 }], { focused: "w-1" });
  const reply = await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.match(reply, /已把「Example Domain」加入群組/);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：沒有給標題、也沒有 Chrome 視窗在前景時，不猜要加入哪一頁", async () => {
  const d = fakeChrome([
    { id: "w-1", app: "Code.exe", tabs: ["vans-buddy - Visual Studio Code"] },
    { id: "w-2", tabs: ["Example Domain", BUDDY] },
    { id: "w-3", tabs: ["Gmail"] },
  ]);
  await assert.rejects(adopt(d.command)(), /找不到目前的分頁.*不要重試/);
  assert.equal(d.tabs("w-2")[0], "Example Domain");
  assert.equal(d.tabs("w-3")[0], "Gmail");
});

test("加入夥伴分頁：給完整標題時，不選其他視窗的相似標題", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail"] },
      { id: "w-2", tabs: ["新分頁", "中央氣象署 - 天氣預報", BUDDY] },
      { id: "w-3", tabs: ["中央氣象署 - 首頁"] },
    ],
    { focused: "w-2" },
  );
  const reply = await adopt(d.command)("中央氣象署 - 天氣預報");
  assert.equal(d.tabs("w-2")[1], inGroup("中央氣象署 - 天氣預報", LIVE));
  assert.equal(d.tabs("w-3")[0], "中央氣象署 - 首頁", "the other window stays as it was");
  assert.match(reply, /已把「中央氣象署 - 天氣預報」加入群組/);
});

test("加入夥伴分頁：分頁在背後的視窗時，先把那個視窗拉到前面再按右鍵", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail"] },
      { id: "w-2", tabs: ["Example Domain", BUDDY] },
    ],
    { focused: "w-1" },
  );
  await adopt(d.command)("Example Domain");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.tabs("w-2")[0], inGroup("Example Domain", LIVE));
});

test("加入夥伴分頁：分頁已經在這個對話的夥伴分頁群組裡時（不管狀態符號），馬上成功，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("法國鬥牛犬 - 维基百科", "✅夥伴 14:05")] }]);
  const reply = await adopt(d.command)("法國鬥牛犬 - 维基百科", [web("法國鬥牛犬 - 维基百科")]);
  assert.match(reply, /「法國鬥牛犬 - 维基百科」已經在群組裡/);
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

for (const group of ["Claude", "✅Claude", "⌛Claude", "夥伴 13:00", "工作"]) {
  test(`加入夥伴分頁：不能只靠「${group}」認定舊群組歸屬，保留原分頁和群組`, async () => {
    const d = fakeChrome([{ id: "w", tabs: [inGroup("成績單", group), BUDDY] }]);
    await assert.rejects(adopt(d.command)("成績單"), /不要重試/);
    assert.deepEqual(d.tabs("w"), [inGroup("成績單", group), BUDDY]);
    assert.deepEqual(d.dialogClicks, []);
    assert.ok(!d.log.some((line) => line.startsWith("mouse-click")));
  });
}

test("加入夥伴分頁：來源同名或目的群組有兩種可能時，不移動也不改名", async () => {
  for (const other of ["Gmail", inGroup("新分頁", "Claude"), inGroup("新分頁", LIVE)]) {
    const d = fakeChrome([{ id: "w", tabs: ["Gmail", BUDDY] }, { id: "v", tabs: [other] }]);
    await assert.rejects(adopt(d.command)("Gmail"), /不要重試/);
    assert.ok(!d.log.some((line) => line.startsWith("mouse-click")));
  }
});

test("加入夥伴分頁：編輯框沒打開時不送鍵也不加入", async () => {
  const d = fakeChrome([{ id: "w", tabs: ["Gmail", inGroup("新分頁", "Claude")] }], { noEditor: true });
  await assert.rejects(adopt(d.command)("Gmail"), /編輯框.*不要重試/);
  assert.deepEqual(d.pageKeys, []);
  assert.equal(d.clipboard(), "老師的文字");
  assert.equal(d.tabs("w")[0], "Gmail");
});

test("加入夥伴分頁：只加進這個對話的群組，不加進夥伴的分頁群組「✅Claude」「Claude Code」或舊的「夥伴」群組", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["Example Domain", inGroup("A", "Claude"), inGroup("B", "工作"), inGroup("C", "✅Claude"), inGroup("D", "Claude Code"), inGroup("E", "夥伴 13:00"), BUDDY] },
  ]);
  await adopt(d.command)("Example Domain");
  assert.equal(d.tabs("w-1")[0], inGroup("Example Domain", LIVE));
});

test("加入夥伴分頁：分頁在「Claude Code」這種老師自己的群組裡時，不移出來", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("成績單", "Claude Code"), BUDDY] }]);
  await assert.rejects(adopt(d.command)("成績單"), { message: REASON.teacherGroup("Claude Code") + "不要重試。" });
});

test("加入夥伴分頁：沒有 Chrome 視窗時，回傳簡短原因", async () => {
  const d = fakeChrome([]);
  await assert.rejects(adopt(d.command)("Example Domain"), { message: REASON.noChrome + "不要重試。" });
});

test("加入夥伴分頁：找不到分頁時，回傳簡短原因，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail"] }]);
  await assert.rejects(adopt(d.command)("法國鬥牛犬"), { message: REASON.noTab("法國鬥牛犬") + "不要重試。" });
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：還沒有這個對話的夥伴分頁群組時，說明原因，不要重試，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", inGroup("B", "工作"), inGroup("C", "Claude")] }]);
  await assert.rejects(adopt(d.command)("Example Domain"), { message: REASON.noLiveGroup(SESSION) + "不要重試。" });
  assert.equal(d.tabs("w-1")[0], "Example Domain");
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：「將分頁加入群組」裡沒有這個對話的群組時，什麼都不點（不點「新群組」或「Claude」），說明原因，並關掉選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { groups: ["Claude", "✅Claude"] });
  await assert.rejects(adopt(d.command)("Example Domain"), { message: REASON.noBuddyGroup + "不要重試。" });
  assert.equal(d.tabs("w-1")[0], "Example Domain", "the tab stays out of every group");
  assert.equal(d.tabs("w-1").length, 2, "no new group and no new window");
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：分頁選單裡沒有「將分頁加入群組」時，說明原因，並關掉選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { noAddToGroup: true });
  await assert.rejects(adopt(d.command)("Example Domain"), { message: REASON.noAddToGroup + "不要重試。" });
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：時限是 5 秒；agent-desktop 一直沒有回應時，到時限就放棄，並說明原因", async () => {
  const clock = new FakeClock();
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"] }], { hang: "list-windows" });
  let outcome: unknown = "running";
  const run = adopt(d.command, clock)("Example Domain").then(
    () => (outcome = "done"),
    (err: Error) => (outcome = err.message),
  );
  clock.advance(4_999);
  await settle();
  assert.equal(outcome, "running");
  clock.advance(1);
  await run;
  assert.equal(outcome, REASON.tooLate(5_000) + "不要重試。");
  assert.equal(outcome, "加入群組超過 5 秒，放棄了。不要重試。");
});

test("加入夥伴分頁：時限過後才打開的右鍵選單，等那個指令結束後也會關掉", async () => {
  const clock = new FakeClock();
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { hold: "mouse-click" });
  const run = adoptTab(d.command, clock, SESSION, ["新分頁"], "Example Domain", undefined, 5_000);
  const failed = assert.rejects(run, { message: REASON.tooLate(5_000) });
  await settle();
  assert.ok(d.log.some((c) => c.startsWith("mouse-click")), "the right-click is in flight");
  clock.advance(5_000);
  await failed;
  d.release();
  await settle();
  assert.equal(d.menuOpen(), false, "the late tab menu is closed");
  assert.equal(d.tabs("w-1")[0], "Example Domain", "no new step after the time limit");
});

test("加入夥伴分頁：Chrome 在左邊的螢幕（座標是負的）時，也在分頁的中心按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", "Example Domain", BUDDY], selected: 1, x: -2900, y: -300 }]);
  await adopt(d.command)("Example Domain");
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.ok(d.log.includes("mouse-click --headed --button right --xy=-2600,-275"), d.log.join("\n"));
});

test("加入夥伴分頁：分頁在老師自己的分頁群組裡時，不移出來，說明原因，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("成績單", "工作")] }]);
  await assert.rejects(adopt(d.command)("成績單"), { message: REASON.teacherGroup("工作") + "不要重試。" });
  assert.equal(d.tabs("w-1")[1], inGroup("成績單", "工作"));
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：夥伴的分頁群組在別的 Chrome 視窗時，先把分頁移到那個視窗，再加進夥伴的分頁群組", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail", "Example Domain"], selected: 1 },
      { id: "w-2", tabs: [BUDDY] },
    ],
    { focused: "w-1" },
  );
  const reply = await adopt(d.command)();
  assert.match(reply, /已把「Example Domain」加入群組/);
  assert.deepEqual(d.tabs("w-1"), ["Gmail"]);
  assert.deepEqual(d.tabs("w-2"), [BUDDY, inGroup("Example Domain", LIVE)]);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：移動選單只寫「N 個分頁」、但只有一個別的視窗時，選那一個", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"] }, { id: "w-2", tabs: [BUDDY] }], { windowItems: "count" });
  await adopt(d.command)("Example Domain");
  assert.deepEqual(d.tabs("w-2"), [BUDDY, inGroup("Example Domain", LIVE)]);
});

test("加入夥伴分頁：移動選單裡認不出夥伴的視窗時，說明原因，並關掉選單", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Example Domain"] },
      { id: "w-2", tabs: ["YouTube"] },
      { id: "w-3", tabs: [BUDDY] },
    ],
    { windowItems: "count" },
  );
  await assert.rejects(adopt(d.command)("Example Domain"), { message: REASON.noBuddyWindowItem + "不要重試。" });
  assert.deepEqual(d.tabs("w-1"), ["Example Domain"]);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：要移到別的視窗時，時限是 10 秒", async () => {
  const clock = new FakeClock();
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"] }, { id: "w-2", tabs: [BUDDY] }], { hang: "get" });
  let outcome: unknown = "running";
  const run = adopt(d.command, clock)("Example Domain").then(
    () => (outcome = "done"),
    (err: Error) => (outcome = err.message),
  );
  await settle();
  clock.advance(9_999);
  await settle();
  assert.equal(outcome, "running");
  clock.advance(1);
  await run;
  assert.equal(outcome, "加入群組超過 10 秒，放棄了。不要重試。");
});

test("加入夥伴分頁：做到一半組員被停掉時，不再做後面的步驟，並關掉打開的選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { focused: "w-1" });
  const stop = new AbortController();
  const command: DesktopCommand = async (args) => {
    const result = await d.command(args);
    if (args[0] === "mouse-click") stop.abort();
    return result;
  };
  const tool = buddyTabTools(command, new FakeClock(), () => SESSION, noPages).find((t) => t.name === "adopt_tab")!;
  await assert.rejects(async () => tool.run({ buddyTabs: [BLANK] }, { signal: new AbortController().signal, stopped: stop.signal }));
  await settle();
  assert.deepEqual(d.tabs("w-1"), ["Example Domain", BUDDY]);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：專用 Chrome 也開著時，不找它的分頁；按鍵和選單只對老師的那個視窗", async () => {
  const d = fakeChrome([
    { id: "w-buddy", pid: 77, tabs: ["Gmail"] },
    { id: "w-1", tabs: ["Gmail", inGroup("清單", "Claude")] },
  ]);
  const titles: string[] = [];
  await adopt(d.command, undefined, { chromePid: async () => 77, usesTeacherTab: (title) => void titles.push(title) })("Gmail", [web("清單")]);
  assert.deepEqual(d.tabs("w-1"), [inGroup("Gmail", SESSION), inGroup("清單", SESSION)]);
  assert.deepEqual(d.tabs("w-buddy"), ["Gmail"]);
  assert.deepEqual(titles, ["Gmail"], "it is the 目前網頁 now");
  assert.ok(!d.log.some((line) => line.includes("w-buddy") || (/^(?:press|find)/.test(line) && line.includes("--app"))), d.log.join("\n"));
});

test("加入夥伴分頁：失敗時，目前網頁不變", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", BUDDY] }]);
  const titles: string[] = [];
  await assert.rejects(adopt(d.command, undefined, { chromePid: async () => null, usesTeacherTab: (title) => void titles.push(title) })("沒有這一頁"));
  assert.deepEqual(titles, []);
});
