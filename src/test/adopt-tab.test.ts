// 加入夥伴分頁 (VC-14), tested with the fake Chrome and a fake clock. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { adoptTab, buddyTabTools, REASON } from "../main/buddy-tab";
import type { DesktopCommand } from "../main/desktop-types";
import { DELETE_GROUP_DIALOG, fakeChrome, inGroup } from "./fake-chrome";
import { FakeClock } from "./fakes";

/** The name of the 夥伴 tab group of this 對話. */
const SESSION = "夥伴 14:05";
/** The same group as Chrome shows it while Claude in Chrome works: with a status mark in front. */
const LIVE = "⌛夥伴 14:05";

function adopt(command: DesktopCommand, clock = new FakeClock()) {
  const tool = buddyTabTools(command, clock, () => SESSION).find((t) => t.name === "adopt_tab");
  assert.ok(tool, "adopt_tab exists");
  return async (title?: string) => tool.run(title === undefined ? {} : { title }, { signal: new AbortController().signal });
}

/** A 夥伴分頁 of this 對話: the 夥伴 tab group is in its window. */
const BUDDY = inGroup("新分頁", LIVE);

/** Let the fake commands that are ready run to their end. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

test("加入夥伴分頁：沒有給標題時，把前景 Chrome 視窗目前的分頁加進夥伴的分頁群組", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", "Example Domain", inGroup("法國鬥牛犬", "✅Claude"), BUDDY], selected: 1 }], { focused: "w-1" });
  const reply = await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.match(reply, /已加入夥伴分頁「Example Domain」/);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：沒有給標題、也沒有 Chrome 視窗在前景時，用 list-windows 的第一個 Chrome 視窗（最上層的）", async () => {
  const d = fakeChrome([
    { id: "w-1", app: "Code.exe", tabs: ["vans-buddy - Visual Studio Code"] },
    { id: "w-2", tabs: ["Example Domain", BUDDY] },
    { id: "w-3", tabs: ["Gmail", BUDDY] },
  ]);
  await adopt(d.command)();
  assert.equal(d.tabs("w-2")[0], inGroup("Example Domain", LIVE));
  assert.equal(d.tabs("w-3")[0], "Gmail");
});

test("加入夥伴分頁：給標題的一部分時，先找前景的 Chrome 視窗；找到就停，不再找別的視窗", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail"] },
      { id: "w-2", tabs: ["新分頁", "中央氣象署 - 天氣預報", BUDDY] },
      { id: "w-3", tabs: ["中央氣象署 - 首頁"] },
    ],
    { focused: "w-2" },
  );
  const reply = await adopt(d.command)("氣象署");
  assert.equal(d.tabs("w-2")[1], inGroup("中央氣象署 - 天氣預報", LIVE));
  assert.equal(d.tabs("w-3")[0], "中央氣象署 - 首頁", "the other window stays as it was");
  assert.match(reply, /已加入夥伴分頁「中央氣象署 - 天氣預報」/);
  assert.ok(!d.log.some((c) => c.includes("w-3")), "no search in the other windows after the match");
});

test("加入夥伴分頁：分頁在背後的視窗時，先把那個視窗拉到前面再按右鍵", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail"] },
      { id: "w-2", tabs: ["Example Domain", BUDDY] },
    ],
    { focused: "w-1" },
  );
  await adopt(d.command)("example");
  assert.equal(d.focused(), "w-2");
  assert.equal(d.tabs("w-2")[0], inGroup("Example Domain", LIVE));
});

test("加入夥伴分頁：分頁已經在這個對話的夥伴分頁群組裡時（不管狀態符號），馬上成功，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("法國鬥牛犬 - 维基百科", "✅夥伴 14:05")] }]);
  const reply = await adopt(d.command)("鬥牛犬");
  assert.match(reply, /「法國鬥牛犬 - 维基百科」已經是夥伴分頁/);
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：舊對話的群組還叫「Claude」時，不當作夥伴分頁；分頁移出來，加進這個對話的群組", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("法國鬥牛犬", "Claude"), BUDDY] }]);
  const reply = await adopt(d.command)("鬥牛犬");
  assert.match(reply, /已加入夥伴分頁「法國鬥牛犬」/);
  assert.equal(d.tabs("w-1")[0], inGroup("法國鬥牛犬", LIVE));
  assert.deepEqual(d.dialogClicks, ["刪除群組"], "the old group was empty, so it goes away");
});

test("加入夥伴分頁：舊對話的「夥伴 時:分」群組裡的分頁，也先移出再加進這個對話的群組", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("成績單", "✅夥伴 13:00"), inGroup("舊的", "✅夥伴 13:00"), BUDDY] }]);
  await adopt(d.command)("成績單");
  assert.equal(d.tabs("w-1")[0], inGroup("成績單", LIVE));
});

test("加入夥伴分頁：只加進這個對話的群組，不加進「Claude」「✅Claude」「Claude Code」或舊的「夥伴」群組", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["Example Domain", inGroup("A", "Claude"), inGroup("B", "工作"), inGroup("C", "✅Claude"), inGroup("D", "Claude Code"), inGroup("E", "夥伴 13:00"), BUDDY] },
  ]);
  await adopt(d.command)();
  assert.equal(d.tabs("w-1")[0], inGroup("Example Domain", LIVE));
});

test("加入夥伴分頁：分頁在「Claude Code」這種老師自己的群組裡時，不移出來", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("成績單", "Claude Code"), BUDDY] }]);
  await assert.rejects(adopt(d.command)("成績單"), { message: REASON.teacherGroup("Claude Code") });
});

test("加入夥伴分頁：沒有 Chrome 視窗時，回傳簡短原因", async () => {
  const d = fakeChrome([]);
  await assert.rejects(adopt(d.command)(), { message: REASON.noChrome });
});

test("加入夥伴分頁：找不到分頁時，回傳簡短原因，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail"] }]);
  await assert.rejects(adopt(d.command)("法國鬥牛犬"), { message: REASON.noTab("法國鬥牛犬") });
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：還沒有這個對話的夥伴分頁群組時，說明原因，叫模型先用 show_buddy_tab，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", inGroup("B", "工作"), inGroup("C", "Claude")] }]);
  await assert.rejects(adopt(d.command)(), { message: REASON.noLiveGroup(SESSION) });
  assert.match(REASON.noLiveGroup(SESSION), /「夥伴 14:05」.*tabs_context_mcp.*navigate.*show_buddy_tab/);
  assert.equal(d.tabs("w-1")[0], "Example Domain");
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：「將分頁加入群組」裡沒有這個對話的群組時，什麼都不點（不點「新群組」或「Claude」），說明原因，並關掉選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { groups: ["Claude", "✅Claude"] });
  await assert.rejects(adopt(d.command)(), { message: REASON.noBuddyGroup });
  assert.equal(d.tabs("w-1")[0], "Example Domain", "the tab stays out of every group");
  assert.equal(d.tabs("w-1").length, 2, "no new group and no new window");
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：分頁選單裡沒有「將分頁加入群組」時，說明原因，並關掉選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { noAddToGroup: true });
  await assert.rejects(adopt(d.command)(), { message: REASON.noAddToGroup });
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：時限是 5 秒；agent-desktop 一直沒有回應時，到時限就放棄，並說明原因", async () => {
  const clock = new FakeClock();
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"] }], { hang: "list-windows" });
  let outcome: unknown = "running";
  const run = adopt(d.command, clock)().then(
    () => (outcome = "done"),
    (err: Error) => (outcome = err.message),
  );
  clock.advance(4_999);
  await settle();
  assert.equal(outcome, "running");
  clock.advance(1);
  await run;
  assert.equal(outcome, REASON.tooLate(5_000));
  assert.equal(outcome, "加入夥伴分頁超過 5 秒，放棄了。");
});

test("加入夥伴分頁：時限過後才打開的右鍵選單，等那個指令結束後也會關掉", async () => {
  const clock = new FakeClock();
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { hold: "mouse-click" });
  const run = adoptTab(d.command, clock, SESSION, undefined, 5_000);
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
  await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.ok(d.log.includes("mouse-click --headed --button right --xy=-2600,-275"), d.log.join("\n"));
});

test("加入夥伴分頁：分頁在做完的「✅Claude」群組裡時，先從群組中移除，再加進「Claude」", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("Example Domain", "✅Claude"), inGroup("舊的", "✅Claude"), BUDDY], selected: 1 }]);
  const reply = await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.match(reply, /已加入夥伴分頁「Example Domain」/);
  assert.equal(d.menuOpen(), false);
  assert.deepEqual(d.dialogClicks, [], "not the last tab of its group: Chrome does not ask");
  assert.equal(d.log.filter((c) => c.startsWith("list-windows")).length, 1, "no wait for a dialog");
});

test("加入夥伴分頁：分頁是舊的「✅Claude」群組的最後一個分頁時，Chrome 問要不要刪除群組，夥伴點「刪除群組」", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("Example Domain", "✅Claude"), BUDDY], selected: 1 }]);
  const reply = await adopt(d.command)();
  assert.match(reply, /已加入夥伴分頁「Example Domain」/);
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.deepEqual(d.dialogClicks, ["刪除群組"], "never 取消, never 「不再詢問這個問題」");
  assert.equal(d.dialogOpen(), false);
});

test("加入夥伴分頁：刪除群組的對話框讀不到按鈕時，用滑鼠點「刪除群組」按鈕的位置", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("Example Domain", "✅Claude"), BUDDY], selected: 1 }], { dialog: "slow" });
  await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.deepEqual(d.dialogClicks, ["刪除群組"]);
  const b = DELETE_GROUP_DIALOG.bounds;
  assert.ok(d.log.includes(`mouse-click --headed --button left --xy=${b.x + 564},${b.y + 325}`), d.log.join(" | "));
});

test("加入夥伴分頁：刪除群組的對話框不能拉到前面時，仍然用滑鼠點「刪除群組」", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("Example Domain", "✅夥伴 14:01"), BUDDY], selected: 1 }], { dialog: "no-focus" });
  await adopt(d.command)();
  assert.equal(d.tabs("w-1")[1], inGroup("Example Domain", LIVE));
  assert.deepEqual(d.dialogClicks, ["刪除群組"]);
});

test("加入夥伴分頁：分頁在等待中的「⌛Claude」群組裡時，也先移出再加進「Claude」（用標題找）", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("成績單", "⌛Claude"), BUDDY] }]);
  await adopt(d.command)("成績單");
  assert.equal(d.tabs("w-1")[1], inGroup("成績單", LIVE));
  assert.deepEqual(d.dialogClicks, ["刪除群組"]);
});

test("加入夥伴分頁：分頁在老師自己的分頁群組裡時，不移出來，說明原因，不按右鍵", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Gmail", inGroup("成績單", "工作")] }]);
  await assert.rejects(adopt(d.command)("成績單"), { message: REASON.teacherGroup("工作") });
  assert.equal(d.tabs("w-1")[1], inGroup("成績單", "工作"));
  assert.ok(!d.log.some((c) => c.startsWith("mouse-click")));
});

test("加入夥伴分頁：夥伴的分頁群組在別的 Chrome 視窗時，先把分頁移到那個視窗，再加進「Claude」", async () => {
  const d = fakeChrome(
    [
      { id: "w-1", tabs: ["Gmail", "Example Domain"], selected: 1 },
      { id: "w-2", tabs: [BUDDY] },
    ],
    { focused: "w-1" },
  );
  const reply = await adopt(d.command)();
  assert.match(reply, /已加入夥伴分頁「Example Domain」/);
  assert.deepEqual(d.tabs("w-1"), ["Gmail"]);
  assert.deepEqual(d.tabs("w-2"), [BUDDY, inGroup("Example Domain", LIVE)]);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：分頁在別的視窗的「✅Claude」群組裡時，先移出群組，再移到夥伴的視窗，再加進「Claude」", async () => {
  const d = fakeChrome([
    { id: "w-1", tabs: ["Gmail", inGroup("成績單", "✅Claude")] },
    { id: "w-2", tabs: ["YouTube"] },
    { id: "w-3", tabs: [BUDDY] },
  ]);
  await adopt(d.command)("成績單");
  assert.deepEqual(d.tabs("w-1"), ["Gmail"]);
  assert.deepEqual(d.tabs("w-2"), ["YouTube"]);
  assert.deepEqual(d.tabs("w-3"), [BUDDY, inGroup("成績單", LIVE)]);
  assert.deepEqual(d.dialogClicks, ["刪除群組"]);
  assert.equal(d.dialogOpen(), false);
});

test("加入夥伴分頁：移動選單只寫「N 個分頁」、但只有一個別的視窗時，選那一個", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"] }, { id: "w-2", tabs: [BUDDY] }], { windowItems: "count" });
  await adopt(d.command)();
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
  await assert.rejects(adopt(d.command)(), { message: REASON.noBuddyWindowItem });
  assert.deepEqual(d.tabs("w-1"), ["Example Domain"]);
  assert.equal(d.menuOpen(), false);
});

test("加入夥伴分頁：要移到別的視窗時，時限是 10 秒", async () => {
  const clock = new FakeClock();
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain"] }, { id: "w-2", tabs: [BUDDY] }], { hang: "get" });
  let outcome: unknown = "running";
  const run = adopt(d.command, clock)().then(
    () => (outcome = "done"),
    (err: Error) => (outcome = err.message),
  );
  await settle();
  clock.advance(9_999);
  await settle();
  assert.equal(outcome, "running");
  clock.advance(1);
  await run;
  assert.equal(outcome, "加入夥伴分頁超過 10 秒，放棄了。");
});

test("加入夥伴分頁：要先離開舊群組時，時限也是 10 秒", async () => {
  const clock = new FakeClock();
  const d = fakeChrome([{ id: "w-1", tabs: [inGroup("Example Domain", "✅夥伴 14:01"), inGroup("IANA", "✅夥伴 14:01"), BUDDY] }], { hang: "get" });
  let outcome: unknown = "running";
  const run = adopt(d.command, clock)("Example").then(
    () => (outcome = "done"),
    (err: Error) => (outcome = err.message),
  );
  await settle();
  clock.advance(9_999);
  await settle();
  assert.equal(outcome, "running");
  clock.advance(1);
  await run;
  assert.equal(outcome, "加入夥伴分頁超過 10 秒，放棄了。");
});

test("加入夥伴分頁：做到一半組員被停掉時，不再做後面的步驟，並關掉打開的選單", async () => {
  const d = fakeChrome([{ id: "w-1", tabs: ["Example Domain", BUDDY] }], { focused: "w-1" });
  const stop = new AbortController();
  const command: DesktopCommand = async (args) => {
    const result = await d.command(args);
    if (args[0] === "mouse-click") stop.abort();
    return result;
  };
  const tool = buddyTabTools(command, new FakeClock(), () => SESSION).find((t) => t.name === "adopt_tab")!;
  await assert.rejects(async () => tool.run({}, { signal: new AbortController().signal, stopped: stop.signal }));
  await settle();
  assert.deepEqual(d.tabs("w-1"), ["Example Domain", BUDDY]);
  assert.equal(d.menuOpen(), false);
});
