// 掛斷, the next 通話 and 開新對話 with a 組長 (ADR 0008 and 0012, VC-656). Everything is fake: the 通話, the 組長, the 組員 and their work.
// The first parts need only the words of the 通話. The others have the real ACP client, 工具關卡 hooks and 夥伴 MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { delegation, type FakeCall, frontSays, teacherSays } from "./fake-call";
import { inCall, ONE_THING } from "./fake-team";

type Words = Awaited<ReturnType<typeof inCall>>;
/** Message 1 is 「幫我打開講義」, and 組員 m1 does it. The teacher hung up. */
async function hungUp(script = ONE_THING) {
  const w = await inCall(script);
  await w.to(4000);
  startMember(w, "m1", "打開講義");
  await w.pass(100);
  w.buddy.click();
  return w;
}
/** The 組長 starts a 組員. */
function startMember({ buddy }: Words, id: string, thing: string) {
  void buddy.toolGate.mayRun(`start-${id}`, "Agent", "", { description: thing });
  buddy.memberChanged(id, true);
  buddy.toolGate.ended(`start-${id}`, true);
  buddy.toolGate.batchOver([`start-${id}`]);
}
const DONE = "關於「打開講義」：講義打開了。";
const done = (w: Words, text = "講義打開了。", member = "m1", about = 1) => w.buddy.say({ kind: "done", text, about, member });

// ---- 掛斷以後 ----

test("掛斷以後組員繼續做；做完只有一聲結果的提示音和文字，不說話；組長知道不用重說", async () => {
  const w = await hungUp();
  assert.deepEqual(w.agent.stopped, []);
  assert.equal(await w.buddy.toolGate.mayRun("s1", "mcp__vans__open_file", "m1"), null);
  w.buddy.memberChanged("m1", false);
  assert.equal(done(w), TEXT.resultKept);
  assert.deepEqual(w.cues, ["result"]);
  assert.equal(w.bubble(), DONE);
  await w.pass(3_600_000);
  assert.equal(w.bubble(), DONE);
  assert.deepEqual(w.cues, ["result"]);
  assert.deepEqual(w.said(), [{ text: "", delegation: "a" }]);
  assert.equal(w.calls.started.length, 1);
});

test("掛斷以後，組長說的「正在…」和其他的話不念、不響，也不留下來", async () => {
  const w = await hungUp();
  for (const kind of ["start", "other"] as const) assert.equal(w.buddy.say({ kind, text: "正在打開講義", about: 1 }), TEXT.callIsOver);
  assert.deepEqual(w.cues, []);
  assert.equal(w.bubble(), null);
});

test("Claude Code 出錯時也一樣：掛斷以後有提示音和原因，下次通話會念", async () => {
  const w = await inCall(ONE_THING);
  let fail = (_: Error) => {};
  w.agent.prompt = () => new Promise((_, reject) => (fail = reject));
  await w.to(4000);
  w.buddy.click();
  fail(new Error("Claude Code 已結束（代碼 4）"));
  await w.pass();
  const text = "關於「幫我打開講義」：Claude Code 已結束（代碼 4）";
  assert.deepEqual(w.cues, ["result"]);
  assert.equal(w.bubble(), text);
  assert.equal(waitingOf(await w.callAgain()), `1. 沒有做成：${text}`);
});

/** The 待回報 that a 通話 starts with. */
const waitingOf = ({ setup }: FakeCall) => setup.opening?.split("待回報：\n")[1] ?? "";

test("通話中的結果，前台沒有念完就掛斷：響一聲，留到下次；念完的不響也不再念。斷線和按掉一樣", async () => {
  for (const [script, waits] of [[[], true], [frontSays(6000, "講義"), true], [frontSays(6000, "講義打開了。"), false]] as const)
    for (const lost of [false, true]) {
      const w = await inCall([...ONE_THING, ...script]);
      await w.to(5000);
      assert.equal(done(w), TEXT.saidIt);
      await w.to(9000);
      assert.deepEqual(w.cues, []);
      if (lost) w.calls.started[0].emit({ type: "ended", problem: "通話中斷了。" });
      else w.buddy.click();
      assert.equal(w.calls.started[0].endCalls, 1);
      assert.deepEqual(w.cues, waits ? ["result"] : []);
      assert.equal(w.bubble(), waits ? "關於「幫我打開講義」：講義打開了。" : null);
      assert.equal(waitingOf(await w.callAgain()), waits ? "1. 結果：關於「幫我打開講義」：講義打開了。" : "");
    }
});

// ---- 下次通話 ----

test("下次通話先念結果；念完的不再念，沒有念完的留到再下一次", async () => {
  const w = await hungUp();
  done(w);
  done(w, "天氣查好了。", "m2");
  const WEATHER = "關於「幫我打開講義」：天氣查好了。";
  assert.equal(w.bubble(), `${WEATHER}｜${TEXT.moreReports(1)}`);
  const next = await w.callAgain(frontSays(500, DONE));
  assert.equal(waitingOf(next), `1. 結果：${DONE}\n2. 結果：${WEATHER}`);
  assert.equal(w.bubble(), null);
  // 0.5 to 3.4 s. Then the 前台 is quiet, so the 夥伴 gives it the next one, with no 派工 of the earlier 通話.
  await w.pass(6000);
  assert.deepEqual(next.said, [{ text: `結果：${WEATHER}` }]);
  await w.pass(10_000);
  assert.equal(next.said.length, 1);
  w.buddy.click();
  // Two results, and the one that this 通話 did not read.
  assert.deepEqual(w.cues, ["result", "result", "result"]);
  assert.equal(waitingOf(await w.callAgain()), `1. 結果：${WEATHER}`);
});

test("前台念待回報時，不算它自己回應老師：之後的講課不會送給組長", async () => {
  const w = await hungUp();
  done(w);
  await w.callAgain([...frontSays(500, DONE), ...teacherSays(5000, ["同學們翻到第三頁"])]);
  await w.pass(15_000);
  assert.equal(w.agent.prompts.length, 1);
});

test("說「停」叫前台不要念：這次通話不再念，下次再念", async () => {
  const w = await hungUp();
  w.buddy.memberChanged("m1", false);
  done(w);
  const next = await w.callAgain([...frontSays(500, "關於打開"), ...teacherSays(1300, ["停"])]);
  await w.pass(12_000);
  assert.ok(!next.said.some((s) => s.text.startsWith("結果：")));
  w.buddy.click();
  assert.equal(w.bubble(), DONE);
});

test("正在接通時來的結果：不響，接通以後請前台念；沒有接通就取消時，這時才響", async () => {
  for (const cancel of [false, true]) {
    const w = await hungUp();
    w.calls.plan = {};
    w.buddy.click();
    done(w);
    assert.deepEqual(w.cues, []);
    if (cancel) w.buddy.click();
    await w.pass(6000);
    assert.deepEqual(w.cues, cancel ? ["result"] : []);
    assert.deepEqual(w.calls.started[1].said, cancel ? [] : [{ text: `結果：${DONE}` }]);
  }
});

test("掛斷以前交代的事，在新的通話做完：前台收到結果，但不用舊通話的派工編號；新的事用新的編號", async () => {
  const w = await hungUp();
  const next = await w.callAgain([...teacherSays(500, ["再查天氣"]), ...delegation(2000, "b")]);
  await w.pass(5000);
  assert.equal(done(w), TEXT.saidIt);
  w.buddy.say({ kind: "done", text: "今天晴天", about: 2 });
  assert.deepEqual(next.said.filter((s) => s.text), [{ text: "結果：講義打開了。" }, { text: "結果：今天晴天", delegation: "b" }]);
});

// ---- 問題 ----

const ASKED = "關於「寄成績單」：要寄給 30 位家長嗎？";
const question = (w: Words, { text = "要寄給 30 位家長嗎？", thing = "寄成績單", about = 1, read = 1, member = "m1" } = {}) =>
  w.buddy.say({ kind: "question", text, thing, about, read, member });
/** The 組長 gets it at about `startMs` + 3000. */
const answer = (startMs: number, text: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + 2000, `answer-${startMs}`)];
const questionsIn = ({ said }: FakeCall) => said.map((s) => s.text).filter((text) => text.startsWith("問題："));
const MINUTES_10 = 10 * 60_000;

test("掛斷以後的問題：響問題的提示音，顯示文字，不說話；一次還是只問一個", async () => {
  const w = await hungUp();
  assert.equal(question(w), TEXT.questionKept);
  assert.deepEqual(w.cues, ["question"]);
  assert.equal(w.bubble(), ASKED);
  assert.deepEqual(w.said().filter((s) => s.text), []);
  assert.equal(question(w, { text: "哪裡的天氣？", thing: "查天氣", member: "m2" }), TEXT.questionWaits("要寄給 30 位家長嗎？", 1));
  assert.deepEqual(w.cues, ["question"]);
});

test("下次通話先念問題，再念結果；老師的回答送給組長，組長接著做以後問題就結束", async () => {
  const w = await hungUp();
  done(w, "今天晴天。", "m2");
  question(w);
  const WEATHER = "關於「幫我打開講義」：今天晴天。";
  assert.equal(w.bubble(), `${ASKED}｜${TEXT.moreReports(1)}`);
  // The question is from 500 to 4100, and the result from 5000 to 8300.
  const next = await w.callAgain([...frontSays(500, ASKED), ...frontSays(5000, WEATHER), ...answer(10_000, "可以寄")]);
  assert.equal(waitingOf(next), `1. 問題：${ASKED}\n2. 結果：${WEATHER}`);
  await w.pass(14_000);
  assert.deepEqual(questionsIn(next), []);
  assert.ok(w.agent.prompts[1].includes("\n老師：可以寄\n"), w.agent.prompts[1]);
  void w.buddy.toolGate.mayRun("tell", "SendMessage", "", { to: "m1" });
  w.buddy.toolGate.ended("tell", true);
  w.buddy.click();
  assert.equal(w.bubble(), null);
  assert.deepEqual(w.cues, ["result", "question"]);
  await w.pass(MINUTES_10);
  assert.equal(w.agent.prompts.length, 2);
});

test("掛斷時還開著的問題在下次通話照樣有效，10 分鐘照算；沒有回答時，組長收到「當作不同意」", async () => {
  const w = await hungUp();
  await w.pass(1000);
  question(w);
  await w.pass(5 * 60_000);
  const next = await w.callAgain(frontSays(500, ASKED));
  await w.pass(5000);
  // Another question does not take its place.
  assert.equal(question(w, { text: "哪裡的天氣？", thing: "查天氣", member: "m2" }), TEXT.questionWaits("要寄給 30 位家長嗎？", 1));
  await w.pass(5 * 60_000 - 7000);
  assert.equal(w.agent.prompts.length, 1);
  await w.pass(1000);
  assert.deepEqual(w.agent.prompts.slice(1), [TEXT.questionTimeout("要寄給 30 位家長嗎？", 1)]);
  assert.equal(question(w, { text: "哪裡的天氣？", thing: "查天氣", member: "m2" }), TEXT.questionAsked);
  assert.equal(questionsIn(next).length, 1);
});

test("10 分鐘到了，沒有通話：文字收起來，組長說沒有做時響結果的提示音", async () => {
  const w = await hungUp();
  question(w);
  await w.pass(MINUTES_10 + 100);
  assert.equal(w.bubble(), null);
  done(w, "成績單沒有寄出。");
  assert.deepEqual(w.cues, ["question", "result"]);
});

test("通話中的問題，還沒有念完就掛斷：響問題的提示音；念過的不響，但是都留到下次先念", async () => {
  // Read from 6000 to 9500.
  for (const [hangUpMs, rings] of [[5500, true], [7000, true], [11_000, false]] as const) {
    const w = await inCall([...ONE_THING, ...frontSays(6000, ASKED)]);
    await w.to(5000);
    question(w);
    done(w, "今天晴天。", "m2");
    await w.to(hangUpMs);
    w.buddy.click();
    assert.deepEqual(w.cues, [rings ? "question" : "result"], String(hangUpMs));
    assert.ok(w.bubble()!.startsWith(ASKED));
    assert.ok(waitingOf(await w.callAgain()).startsWith(`1. 問題：${ASKED}\n2. 結果：`));
  }
});

test("前台接通以後沒有念問題：夥伴請它念一次，念過才輪到結果；有念或老師已經回答時，夥伴不重念", async () => {
  const w = await hungUp();
  question(w);
  done(w, "今天晴天。", "m2");
  const silent = await w.callAgain(frontSays(8000, ASKED));
  await w.pass(7000);
  assert.deepEqual(silent.said, [{ text: `問題：${ASKED}` }]);
  await w.pass(9000);
  assert.deepEqual(silent.said.slice(1), [{ text: "結果：關於「幫我打開講義」：今天晴天。" }]);
  w.buddy.click();
  for (const script of [frontSays(500, ASKED), answer(200, "可以寄")]) {
    const next = await w.callAgain(script);
    await w.pass(12_000);
    assert.deepEqual(questionsIn(next), []);
    w.buddy.click();
  }
});

test("正在接通時來的問題：不響，接通以後請前台念，老師可以回答", async () => {
  const w = await hungUp();
  w.calls.plan = { script: answer(6000, "可以寄") };
  w.buddy.click();
  question(w);
  await w.pass(1700);
  assert.deepEqual(w.calls.started[1].said, [{ text: `問題：${ASKED}` }]);
  assert.deepEqual(w.cues, []);
  await w.pass(10_000);
  assert.equal(question(w, { text: "要寄還是不寄？", read: 2 }), TEXT.questionAsked);
});

test("掛斷以後說「全部停止」：問題和文字都沒有了，也不再響", async () => {
  const w = await hungUp();
  question(w);
  w.buddy.stopAll();
  assert.equal(w.bubble(), null);
  assert.deepEqual(w.cues, ["question"]);
  assert.equal(waitingOf(await w.callAgain()), "");
});

// ---- 沒有同意就不做 ----

const DELETE_IT = ["Bash", "m1", { command: "rm 舊名單.txt" }] as const;

test("掛斷後的確認點：沒有回答以前那一步不會做；下次通話同意、組長登記以後才做得到", async () => {
  const w = await hungUp();
  question(w, { text: "要刪除舊名單嗎？", thing: "刪除舊名單" });
  assert.equal(await w.buddy.toolGate.mayRun("d1", ...DELETE_IT), TEXT.needsConsent(["delete"]));
  w.buddy.toolGate.batchOver(["d1"], "m1");
  await w.callAgain(answer(5000, "好，刪掉"));
  assert.equal(await w.buddy.toolGate.mayRun("d2", ...DELETE_IT), TEXT.needsConsent(["delete"]));
  w.buddy.toolGate.batchOver(["d2"], "m1");
  await w.pass(9000);
  w.buddy.toolGate.registerConsent("m1", ["delete"]);
  // The 同意 stays over a 掛斷.
  w.buddy.click();
  assert.equal(await w.buddy.toolGate.mayRun("d3", ...DELETE_IT), null);
});

test("掛斷後的權限請求：響一聲，組員在原地等；下次通話回答以後才允許", async () => {
  const w = await hungUp();
  const r: { result?: string | null } = {};
  const options = [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }];
  void w.buddy.permissionRequest({ tool: "Bash", title: "date", options }, "m1").then((result) => (r.result = result));
  await w.pass(100);
  assert.match(w.agent.prompts[1], /權限請求 1/);
  assert.equal(question(w, { text: "要允許它查日期嗎？", thing: "查日期" }), TEXT.questionKept);
  assert.deepEqual(w.cues, ["question"]);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  await w.callAgain([...frontSays(300, "關於「查日期」：要允許它查日期嗎？"), ...answer(5000, "可以")]);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  await w.pass(9000);
  assert.deepEqual(r, {});
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionAnswered(true));
  await w.pass();
  assert.deepEqual(r, { result: "yes" });
});

// ---- 「剛剛那個」 ----

const linesOf = ({ setup }: FakeCall) => (setup.history ?? []).map(({ who, text }) => `${who}: ${text}`);

test("新的通話可以說「剛剛那個」：組長還是同一個，前台知道之前說的話、做完的、停掉的和還在做的事", async () => {
  const w = await hungUp([...ONE_THING, ...frontSays(3200, "好。")]);
  startMember(w, "m2", "查天氣");
  startMember(w, "m3", "寄成績單");
  w.buddy.memberChanged("m1", false);
  done(w);
  w.buddy.stopMember("m3");
  const next = await w.callAgain([...teacherSays(500, ["把剛剛那個關掉"]), ...delegation(2500, "b")]);
  assert.deepEqual(linesOf(next), [
    "teacher: 幫我打開講義", "front: 好。",
    "front: 指令紀錄：「打開講義」。結果：講義打開了。",
    "front: 指令紀錄：「寄成績單」。停掉了：已經停下來了。還沒有做任何一步。",
    "front: 指令紀錄：「查天氣」。還在做。",
  ]);
  await w.pass(5000);
  assert.equal(w.agent.newConversationCalls, 0);
  assert.match(w.agent.prompts[1], /^老師：把剛剛那個關掉\n【第 2 則。派工/);
  w.buddy.click();
  assert.equal(linesOf(await w.callAgain())[0], "teacher: 幫我打開講義");
});

test("派工的話還沒有送給組長就掛斷：不做，老師看得到；已經送出的不顯示", async () => {
  const w = await inCall(ONE_THING);
  await w.to(2700);
  w.buddy.click();
  assert.equal(w.bubble(), TEXT.lastWordsLost);
  await w.pass(6000);
  assert.equal(w.bubble(), null);
  assert.deepEqual(w.agent.prompts, []);
  const sent = await hungUp();
  assert.equal(sent.bubble(), null);
});
