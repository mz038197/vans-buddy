// The 組長 opens a file or a folder itself, without a 組員 (ADR 0012 「組長直接打開」, VC-790). Everything is fake: the 通話, the 組長, the 組員 and the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { LEAD_RULES } from "../main/team-rules";
import { delegation, teacherSays } from "./fake-call";
import type { FakeStep } from "./fake-acp-agent";
import { atWork, inCall, ONE_THING, OPEN, say, startThing } from "./fake-team";

const FIND = "mcp__vans__find_files";
const FOCUS = "mcp__agent-desktop__desktop_focus_window";
const FILE = { path: "C:\\Users\\T\\講義.pptx" };
const open = (more: Partial<FakeStep> = {}): FakeStep => ({ tool: OPEN, input: FILE, ...more });

type Words = Awaited<ReturnType<typeof inCall>>;
/** A 通話 in which the 組長 reads message 1 until release(). */
async function reading() {
  const w = await inCall(ONE_THING);
  w.agent.hold();
  await w.to(5000);
  return w;
}
/** A step asks the 工具關卡. `result`: undefined while it waits. */
function ask(w: Words, id: string, by: string, tool: string, input = {}) {
  const step = { result: undefined as string | null | undefined, end: (ok = true) => (w.buddy.toolGate.ended(id, ok), w.buddy.toolGate.batchOver([id], by)) };
  void w.buddy.toolGate.mayRun(id, tool, by, input).then((result) => (step.result = result));
  return step;
}
function startMember(w: Words, id: string, thing: string) {
  const step = ask(w, `start-${id}`, "", "Agent", { description: thing });
  w.buddy.memberChanged(id, true);
  step.end();
}

test("組長找到檔案並自己打開：不派組員，老師只聽到結果；指令紀錄有這件事和打開的那一步", async (t) => {
  const w = await atWork(t, { prompts: [[[{ tool: FIND }], [open()], [say("done", "講義打開了")]]] });
  await w.until(() => w.order().includes("over"));
  assert.deepEqual(w.ran(), [FIND, OPEN, "mcp__vans__say"]);
  assert.deepEqual(w.said().filter(({ text }) => text), [{ text: "結果：講義打開了", delegation: "a" }]);
  const [record, ...more] = w.buddy.history();
  assert.deepEqual(more, []);
  assert.deepEqual([record.text, record.result, record.error], ["幫我打開講義", "講義打開了", undefined]);
  assert.deepEqual(record.entries.map((entry) => entry.kind === "step" && entry.title), [OPEN]);
});

test("打不開時，老師聽到原因，指令紀錄寫失敗", async (t) => {
  const w = await atWork(t, { prompts: [[[open({ how: "fails" })], [{ tool: "mcp__vans__say", input: { kind: "done", text: "講義打不開", about: 1, failed: true } }]]] });
  await w.until(() => w.order().includes("over"));
  assert.deepEqual(w.buddy.history().map(({ result, error }) => [result, error]), [[undefined, "講義打不開"]]);
});

test("組長沒有說結果時，指令紀錄照樣寫完成或失敗", async () => {
  for (const [ok, result, error] of [[true, TEXT.emptyResult, undefined], [false, undefined, TEXT.fileNotOpened]] as const) {
    const w = await reading();
    ask(w, "o1", "", OPEN, FILE).end(ok);
    assert.deepEqual(w.buddy.history().map((one) => [one.result, one.error]), [[result, error]]);
  }
});

test("組長照樣不能自己上網、開程式或用畫面，可以讀捷徑清單", async () => {
  const w = await reading();
  for (const tool of ["mcp__vans__open_page", "mcp__agent-browser__agent_browser_click", "WebSearch", "WebFetch", "mcp__agent-desktop__desktop_launch", "Read"]) {
    const step = ask(w, tool, "", tool);
    await w.pass();
    assert.equal(step.result, TEXT.onlyMembersWork, tool);
    step.end(false);
  }
  const list = ask(w, "list", "", "mcp__vans__list_shortcuts");
  await w.pass();
  assert.equal(list.result, null);
});

test("別的組員在用畫面時，組長不等，馬上被擋並改派組員；那個組員做完以後就可以直接打開", async () => {
  const w = await reading();
  startMember(w, "m1", "調音量");
  ask(w, "f1", "m1", FOCUS).end();
  const blocked = ask(w, "o1", "", OPEN, FILE);
  await w.pass();
  assert.equal(blocked.result, TEXT.leaderCannotOpenNow);
  blocked.end(false);
  // No record for what did not start.
  assert.equal(w.buddy.history().length, 1);
  w.buddy.memberChanged("m1", false);
  const opened = ask(w, "o2", "", OPEN, FILE);
  await w.pass();
  assert.equal(opened.result, null);
});

test("組員在做事但沒有用畫面時，組長可以直接打開", async () => {
  const w = await reading();
  startMember(w, "m1", "查天氣");
  ask(w, "s1", "m1", "WebSearch");
  const opened = ask(w, "o1", "", OPEN, FILE);
  await w.pass();
  assert.equal(opened.result, null);
});

test("被停掉的組員的步驟可能還在用畫面時，組長也不等", async () => {
  const w = await reading();
  startMember(w, "m1", "調音量");
  ask(w, "f1", "m1", FOCUS);
  w.buddy.stopMember("m1");
  const blocked = ask(w, "o1", "", OPEN, FILE);
  await w.pass();
  assert.equal(blocked.result, TEXT.leaderCannotOpenNow);
});

test("老師在聽寫時，組長不等，馬上被擋；聽寫完就可以", async () => {
  const w = await reading();
  w.buddy.dictating(true);
  const blocked = ask(w, "o1", "", OPEN, FILE);
  await w.pass();
  assert.equal(blocked.result, TEXT.leaderCannotOpenNow);
  blocked.end(false);
  w.buddy.dictating(false);
  const opened = ask(w, "o2", "", OPEN, FILE);
  await w.pass();
  assert.equal(opened.result, null);
});

test("組長打開時組員等畫面；打開以後（也包含沒做成、沒有回報結果）馬上讓出來", async () => {
  for (const over of ["ok", "failed", "no result"]) {
    const w = await reading();
    startMember(w, "m1", "調音量");
    const opening = ask(w, "o1", "", OPEN, FILE);
    const member = ask(w, "f1", "m1", FOCUS);
    await w.pass();
    assert.deepEqual([opening.result, member.result], [null, undefined]);
    if (over === "no result") w.buddy.toolGate.batchOver(["o1"]);
    else w.buddy.toolGate.ended("o1", over === "ok");
    // Without a result, the tool can still be at work for a moment.
    await w.pass(over === "no result" ? 3100 : 0);
    assert.equal(member.result, null, over);
  }
});

test("組長直接打開的不算在 3 件裡：3 個組員在做時照樣打開，打開時也照樣能派第 3 個", async () => {
  const w = await reading();
  startMember(w, "m1", "查天氣");
  startMember(w, "m2", "找照片");
  ask(w, "o1", "", OPEN, FILE).end();
  const third = ask(w, "a3", "", "Agent", { description: "寫公告" });
  w.buddy.memberChanged("m3", true);
  await w.pass();
  assert.equal(third.result, null);
  third.end();
  const opened = ask(w, "o2", "", OPEN, FILE);
  await w.pass();
  assert.equal(opened.result, null);
});

test("同一句話有打開檔案和另一件事：各有自己的指令紀錄和結果", async (t) => {
  const w = await atWork(t, {
    prompts: [[[say("start", "正在查天氣"), startThing("查天氣", "m1", [{ tool: "WebSearch", ms: 300 }])], [open()], [say("done", "講義打開了")]]],
    ends: [[[{ tool: "mcp__vans__say", input: { kind: "done", text: "明天下雨", about: 1, member: "m1" } }]]],
  });
  await w.until(() => w.said().some(({ text }) => text === "結果：明天下雨"));
  assert.deepEqual(w.buddy.history().map(({ result, entries }) => [result, entries.length]), [["講義打開了", 1], ["明天下雨", 1]]);
});

test("打開的當中說「全部停」：指令紀錄寫已取消；打開以後才說停，不說「還沒有做任何一步」", async () => {
  const during = await reading();
  const step = ask(during, "o1", "", OPEN, FILE);
  await during.pass();
  during.buddy.stopAll();
  step.end(false);
  assert.deepEqual(during.buddy.history().map(({ error }) => error), [TEXT.cancelled]);

  for (const told of [false, true]) {
    const after = await reading();
    ask(after, "o1", "", OPEN, FILE).end();
    // The turn of the 組長 still goes on after its result.
    if (told) after.buddy.say({ kind: "done", text: "講義打開了", about: 1 });
    after.buddy.stopAll();
    assert.match(after.said().at(-1)!.text, new RegExp(TEXT.stopped));
    assert.doesNotMatch(after.said().at(-1)!.text, new RegExp(TEXT.stoppedBeforeStart));
    assert.deepEqual(after.buddy.history().map(({ result }) => result), [told ? "講義打開了" : TEXT.emptyResult]);
  }
});

for (const how of ["exit", "gone"] as const) {
  test(`打開檔案時 Claude Code 當掉（${how}）：老師聽到中斷了；重新啟動以後畫面沒有被佔住`, async (t) => {
    const w = await atWork(t, {
      prompts: [[[open({ how })]]],
      again: { prompts: [[[startThing("調音量", "n1", [{ tool: FOCUS }])]]] },
    }, [...ONE_THING, ...teacherSays(30_000, ["把音量調小"]), ...delegation(32_000, "b")]);
    await w.until(() => w.said().some(({ text }) => text.includes(TEXT.interrupted)));
    assert.deepEqual(w.said().filter(({ text }) => text), [{ text: `關於「幫我打開講義」：${TEXT.interrupted}`, delegation: "a" }]);
    assert.deepEqual(w.buddy.history().map(({ error }) => error), [TEXT.interrupted]);
    await w.pass(30_000);
    await w.until(() => w.ran().includes(FOCUS));
  });
}

test("buddy.log 記下從老師說完、從派工到送給組長各花幾毫秒，不記老師的話", async () => {
  const w = await inCall(ONE_THING);
  await w.to(5000);
  // The teacher ends at 500 + 6 × 150 = 1400, and the 派工 comes at 2600. The message goes 600 after the 派工.
  assert.deepEqual(w.f.logLines.filter((line) => line.startsWith("message ")), ["message 1 to the 組長: 1800ms after the teacher, 600ms after the 派工"]);
  assert.doesNotMatch(w.f.logLines.join("\n"), /講義/);
});

test("組長的說明：什麼事自己打開，什麼事照舊派組員", () => {
  const section = LEAD_RULES.slice(LEAD_RULES.indexOf("## 直接打開"), LEAD_RULES.indexOf("## 派組員"));
  for (const part of ["mcp__vans__open_file", "mcp__vans__find_files", "只找一次", "不說 start", "翻到第 5 頁", "搜尋網路", "打開程式", "網址", "改派組員"]) assert.ok(section.includes(part), part);
});

test("組長的說明：Windows 的常用資料夾用英文名稱或已知路徑找，不打開名稱相似的檔案", () => {
  const opening = LEAD_RULES.split("## 直接打開")[1].split("\n## ")[0];
  const rule = opening.split("\n").find((line) => line.includes("常用資料夾")) ?? "";
  for (const [spoken, real] of [["下載", "Downloads"], ["桌面", "Desktop"], ["文件", "Documents"], ["圖片", "Pictures"], ["音樂", "Music"], ["影片", "Videos"]]) {
    assert.ok(rule.includes(`${spoken}是 ${real}`), spoken);
  }
  assert.match(rule, /已經知道完整路徑時直接打開/);
  assert.match(rule, /最後一段正好是這個名稱的資料夾/);
});
