// 新版（通話）: 隱私模式 (VC-348). The test plays the 大腦 with `agent`, and looks at all that the 前台 gets and the bubble shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import { delegation, type FakeCall, frontSays, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import { audio, FakeAgent, flush } from "./fakes";

const asks = (startMs: number, text: string, id: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + text.length * 150 + 500, id)];
const OPEN = "打開王小明的成績";
const FULL = `關於「${OPEN}」：王小明 60 分。`;
const QUESTION = "要刪除王小明的舊成績嗎？";
/** Words of the 指令, the 旁白, the results and the reasons in these tests. */
const CONTENT = /王小明|成績|60|音量/;

/** The 新版 with 隱私模式 on, in a 通話 that is connected now. */
async function inCall(script: TimedEvent[] = asks(500, OPEN, "a"), privacyMode = true) {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent, transcript: "今天交作業", call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  const privacy = (on: boolean) => buddy.settingsChanged({ privacyMode: on });
  privacy(privacyMode);
  /** Every bubble of the test, also one that was there only for a moment. */
  const bubbles: string[] = [];
  const { view } = f.ports;
  const showBubble = view.showBubble.bind(view);
  view.showBubble = (text) => {
    bubbles.push(text);
    showBubble(text);
  };
  void buddy.start();
  await flush();
  await agent.ready();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  const callAgain = async (next: TimedEvent[] = []): Promise<FakeCall> => {
    f.calls.plan = { connectMs: 1700, script: next };
    buddy.click();
    await pass(1700);
    return f.calls.started.at(-1)!;
  };
  /** All that the 前台 of every 通話 got. */
  const given = () => f.calls.started.flatMap(({ said, setup }) => [...said.map((s) => s.text), setup.opening ?? "", ...(setup.history ?? []).filter((l) => l.who === "front").map((l) => l.text)]);
  const noContent = () => {
    for (const text of [...bubbles, ...given()]) assert.doesNotMatch(text, CONTENT);
  };
  buddy.click();
  await pass(1700);
  return { ...f, agent, buddy, privacy, pass, callAgain, noContent, bubbles, call: f.calls.started[0] };
}
const texts = (call: FakeCall) => call.said.map((s) => s.text);

// ---- 通話中 ----

test("通話中：旁白不說也不顯示，做完只說「完成」", async () => {
  const t = await inCall();
  await t.pass(4000);
  assert.equal(t.view.bubble, "通話中 0:04");
  await t.agent.narrate("我先找王小明的檔案");
  assert.deepEqual(t.call.said, []);
  await t.agent.reply("王小明 60 分。");
  assert.deepEqual(t.call.said, [{ text: "結果：完成", delegation: "a" }]);
  assert.equal(t.view.bubble, "通話中 0:04｜完成");
  t.noContent();
});

test("通話中沒有做成：只說「失敗」，不說原因", async () => {
  const t = await inCall();
  await t.pass(4000);
  await t.agent.fail("找不到 王小明.xlsx");
  assert.deepEqual(texts(t.call), ["沒有做成：失敗"]);
  assert.equal(t.view.bubble, "通話中 0:04｜失敗");
  t.noContent();
});

test("排隊和停掉：固定的話照樣說，不說是哪件事，也不說做到哪裡", async () => {
  const t = await inCall([...asks(500, OPEN, "a"), ...asks(3000, "把音量調小", "b"), ...teacherSays(6000, ["停"])]);
  await t.pass(5900);
  await t.agent.narrate("我先找王小明的檔案");
  assert.deepEqual(texts(t.call), ["排隊：這件事在等前面那件事做完，前面還有 1 件。"]);
  assert.equal(t.view.bubble, "通話中 0:05");
  await t.pass(2000);
  assert.deepEqual(t.call.said.at(-1), { text: "停掉了：已經停下來了。", delegation: "a" });
  assert.match(t.view.bubble!, /｜已經停下來了。$/);
  t.noContent();
});

test("確認點和反問照樣念和顯示，也先說是哪個指令", async () => {
  for (const kind of ["confirm", "ask_back"] as const) {
    const t = await inCall();
    await t.pass(4000);
    void t.buddy.askTeacher({ question: QUESTION, kind });
    await flush();
    assert.deepEqual(t.call.said, [{ text: `問題：關於「${OPEN}」：${QUESTION}`, delegation: "a" }]);
    assert.equal(t.view.bubble, `通話中 0:04｜關於「${OPEN}」：${QUESTION}`);
    t.buddy.click();
    assert.deepEqual({ ...t.view }, { state: "confirming", bubble: `關於「${OPEN}」：${QUESTION}` });
  }
});

test("通話中打開：對話框馬上收起內容，之後的話也沒有內容；關掉後恢復", async () => {
  const t = await inCall(undefined, false);
  await t.pass(4000);
  await t.agent.narrate("我先找王小明的檔案");
  assert.deepEqual(texts(t.call), ["還在做：我先找王小明的檔案"]);
  t.privacy(true);
  assert.equal(t.view.bubble, "通話中 0:04");
  await t.agent.narrate("我打開王小明的成績單");
  assert.equal(t.call.said.length, 1);
  t.privacy(false);
  await t.agent.narrate("我看一下成績單");
  await t.agent.reply("王小明 60 分。");
  assert.deepEqual(texts(t.call).slice(1), ["還在做：我看一下成績單", "結果：王小明 60 分。"]);
  assert.equal(t.view.bubble, "通話中 0:04｜王小明 60 分。");
  t.privacy(true);
  assert.equal(t.view.bubble, "通話中 0:04｜完成");
});

test("夥伴出錯時只顯示「失敗」；夥伴自己的固定訊息照樣顯示", async () => {
  const t = await inCall([]);
  t.call.emit({ type: "ended", problem: "通話中斷了。要繼續時，請再按一下。" });
  assert.equal(t.view.bubble, "通話中斷了。要繼續時，請再按一下。");
  t.agent.newConversation = async () => {
    throw new Error("找不到 C:/王小明");
  };
  await t.buddy.newConversation();
  assert.deepEqual({ ...t.view }, { state: "error", bubble: "失敗" });
});

// ---- 掛斷以後 ----

test("掛斷後：待回報只顯示和只說「完成」或「失敗」；念完就不再念", async () => {
  for (const [ok, word, heard] of [[true, "完成", "完成。"], [false, "失敗", "失敗了。"], [true, "完成", "Done."]] as const) {
    const t = await inCall();
    await t.pass(4000);
    t.buddy.click();
    assert.equal(t.view.bubble, null);
    if (ok) await t.agent.reply("王小明 60 分。");
    else await t.agent.fail("找不到 王小明.xlsx");
    assert.deepEqual({ ...t.view }, { state: ok ? "idle" : "error", bubble: word });
    await t.pass(60_000);
    assert.equal(t.view.bubble, word);
    const next = await t.callAgain(frontSays(500, heard));
    assert.ok(next.setup.opening!.endsWith(`待回報：\n1. ${ok ? "結果" : "沒有做成"}：${word}`), next.setup.opening);
    await t.pass(6000);
    assert.deepEqual(next.said, []);
    t.noContent();
    t.buddy.click();
    assert.equal(t.view.bubble, null);
    assert.equal((await t.callAgain()).setup.opening, undefined);
  }
});

test("隱私模式開著時做完的事，關掉後再通話時念出全部內容", async () => {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.click();
  await t.agent.reply("王小明 60 分。");
  t.privacy(false);
  assert.equal(t.view.bubble, FULL);
  assert.ok((await t.callAgain()).setup.opening!.endsWith(`1. 結果：${FULL}`));
});

test("通話中只說了一聲「好」：「完成」還沒有說，所以變成待回報", async () => {
  for (const [heard, waits] of [["好。", true], ["好的，我來處理。", true], ["好，完成後告訴你。", true], ["完成。", false], ["做好了。", false], ["好了，這件事完成了。", false], ["Done.", false]] as const) {
    const t = await inCall([...asks(500, OPEN, "a"), ...frontSays(5000, heard)]);
    await t.pass(4000);
    await t.agent.reply("王小明 60 分。");
    await t.pass(6000);
    t.buddy.click();
    assert.equal(t.view.bubble, waits ? "完成" : null, heard);
  }
});

test("問題裡的「完成」不算念過結果：念完問題以後，再說「完成」", async () => {
  const t = await inCall([...asks(500, OPEN, "a"), ...asks(3000, "把音量調小", "b")]);
  await t.pass(6000);
  t.buddy.click();
  await t.agent.reply("王小明 60 分。");
  void t.buddy.askTeacher({ question: "作業完成了嗎？", kind: "ask_back" });
  await flush();
  const ASKED = "關於「把音量調小」：作業完成了嗎？";
  assert.equal(t.view.bubble, `${ASKED}｜另外有 1 件結果等著告訴你`);
  const next = await t.callAgain(frontSays(500, ASKED));
  assert.ok(next.setup.opening!.endsWith(`待回報：\n1. 問題：${ASKED}`), next.setup.opening);
  await t.pass(8000);
  assert.deepEqual(texts(next), ["結果：完成"]);
});

test("前台沒有自己念：再請它念時也沒有內容；接通時才打開也一樣", async () => {
  const t = await inCall(undefined, false);
  await t.pass(4000);
  t.buddy.click();
  await t.agent.reply("王小明 60 分。");
  const next = await t.callAgain(frontSays(4000, "完成。"));
  t.privacy(true);
  await t.pass(7000);
  assert.deepEqual(texts(next), ["結果：完成"]);
  t.buddy.click();
  assert.equal(t.view.bubble, null);
});

// ---- 帶進下次通話的對話 ----

test("下次通話的指令紀錄沒有指令和結果；關掉後又有", async () => {
  const t = await inCall([...asks(500, OPEN, "a"), ...asks(3000, "把音量調小", "b"), ...frontSays(8000, "完成。")]);
  await t.pass(6000);
  await t.agent.reply("王小明 60 分。");
  await t.pass(4000);
  t.buddy.click();
  const records = (call: FakeCall) => call.setup.history!.map((l) => l.text).filter((text) => text.startsWith("指令紀錄"));
  assert.deepEqual(records(await t.callAgain()), ["指令紀錄：結果：完成", "指令紀錄：還在做。"]);
  t.noContent();
  t.buddy.click();
  t.privacy(false);
  assert.deepEqual(records(await t.callAgain()), [`指令紀錄：「${OPEN}」。結果：王小明 60 分。`, "指令紀錄：「把音量調小」。還在做。"]);
});

// ---- 聽寫 ----

test("聽寫時等著說的話：放開以前打開隱私模式，就沒有內容；說過的「完成」算念過", async () => {
  for (const done of [false, true]) {
    const t = await inCall([...asks(500, OPEN, "a"), ...frontSays(8000, "完成。")], false);
    await t.pass(4000);
    t.buddy.wakeKeyDown();
    await t.pass(1000);
    await t.agent.narrate("我先找王小明的檔案");
    if (done) await t.agent.reply("王小明 60 分。");
    t.privacy(true);
    t.buddy.wakeKeyUp();
    await t.buddy.recorded(audio());
    await t.pass(100);
    assert.deepEqual(texts(t.call), done ? ["結果：完成"] : []);
    await t.pass(5000);
    t.buddy.click();
    assert.equal(t.view.bubble, null);
  }
});

test("聽寫時換頁失敗，通話先結束：固定的話照樣顯示", async () => {
  const t = await inCall([...asks(1500, "下一頁", "p")]);
  t.slides.answer = async () => {
    throw new Error("王小明.pptx");
  };
  await t.pass(1900);
  t.buddy.wakeKeyDown();
  await t.pass(3000);
  t.call.emit({ type: "ended" });
  assert.match(t.view.bubble!, /^PowerPoint 沒有正常回應|^沒有做成：PowerPoint 沒有正常回應/);
  t.noContent();
});
