// 掛斷, the next 通話 and 開新對話 with a 組長 (ADR 0008 and 0012, VC-656). Everything is fake: the 通話, the 組長, the 組員 and their work.
// The first parts need only the words of the 通話. The others have the real ACP client, 工具關卡 hooks and 夥伴 MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { LEAD_RULES } from "../main/team-rules";
import { delegation, type FakeCall, frontSays, frontSaysWithEcho, teacherSays } from "./fake-call";
import { atWork, DELETE, inCall, longWork, ONE_THING, OPEN, register, say, startThing, stopMember, tell } from "./fake-team";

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
  assert.equal(w.bubble(), null);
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
      // First the reason, for 8 seconds.
      if (lost) assert.equal(w.bubble(), "通話中斷了。");
      if (lost) await w.pass(8000);
      await w.pass(14_900);
      assert.equal(w.bubble(), waits ? "關於「幫我打開講義」：講義打開了。" : null);
      await w.pass(100);
      assert.equal(w.bubble(), null);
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
  await w.callAgain([...teacherSays(200, ["同學們翻到第三頁"]), ...frontSays(2500, DONE)]);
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
  await w.pass(30_000);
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

test("老師又說了話，所以問題先不念，這時掛斷：組長收到那些話，再問一次時響問題的提示音、顯示文字，下次通話先念", async () => {
  for (const [script, atMs, held] of [
    // The words wait for their time, or a 派工 has no new words.
    [LATE_NO, 3500, TEXT.questionHeld],
    [[...ONE_THING, ...delegation(5000, "b")], 5100, TEXT.questionHeld],
    // They went out already, and the 組長 did not read them yet.
    [LATE_NO, 4500, TEXT.questionUnread(2)],
  ] as const) {
    const w = await inCall([...script]);
    await w.to(atMs);
    startMember(w, "m1", "寄成績單");
    assert.equal(question(w), held);
    w.buddy.click();
    await w.pass();
    assert.equal(w.agent.prompts.length, 2);
    assert.deepEqual(w.cues, []);
    assert.equal(question(w, { read: 2 }), TEXT.questionKept);
    assert.deepEqual(w.cues, ["question"]);
    assert.equal(w.bubble(), ASKED);
    done(w, "今天晴天。", "m2");
    assert.ok(waitingOf(await w.callAgain()).startsWith(`1. 問題：${ASKED}\n2. 結果：`));
  }
});

test("前台接通以後沒有念問題：夥伴請它念一次，念過才輪到結果；有念，或老師聽到一半就回答時，夥伴不重念", async () => {
  const w = await hungUp();
  question(w);
  done(w, "今天晴天。", "m2");
  const silent = await w.callAgain(frontSays(8000, ASKED));
  await w.pass(7000);
  assert.deepEqual(silent.said, [{ text: `問題：${ASKED}` }]);
  await w.pass(9000);
  assert.deepEqual(silent.said.slice(1), [{ text: "結果：關於「幫我打開講義」：今天晴天。" }]);
  w.buddy.click();
  for (const script of [frontSays(500, ASKED), [...frontSays(500, "關於「寄成績單」：要寄給 30"), ...answer(2600, "可以寄")]]) {
    const next = await w.callAgain(script);
    await w.pass(12_000);
    assert.deepEqual(questionsIn(next), []);
    w.buddy.click();
  }
});

test("新的通話一開始老師先說別的事，前台只回應那件事：不算回答過問題，也不能用它允許；問題再念一次，沒有念完就掛斷時照樣響問題的提示音", async () => {
  const w = await hungUp();
  const options = [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }];
  void w.buddy.permissionRequest({ tool: "Bash", title: "date", options }, "m1");
  await w.pass();
  question(w);
  const next = await w.callAgain([...answer(200, "幫我查天氣"), ...frontSays(2500, "好，我來查天氣。"), ...answer(7000, "查台北的")]);
  await w.pass(5000);
  assert.ok(w.agent.prompts.at(-1)!.startsWith("老師：幫我查天氣\n"));
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  assert.deepEqual(questionsIn(next), []);
  await w.pass(5000);
  assert.deepEqual(questionsIn(next), [`問題：${ASKED}`]);
  // The 前台 got it, but it did not start to read it.
  assert.ok(w.agent.prompts.at(-1)!.startsWith("老師：查台北的\n"));
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  w.buddy.click();
  assert.deepEqual(w.cues, ["question", "question"]);
  // Now the 前台 gets it one more time and reads it in other words, and then the teacher answers.
  const last = await w.callAgain([...answer(200, "幫我查天氣"), ...frontSays(2500, "好，我來查天氣。"), ...frontSays(8000, "有件事想問，三十位爸爸媽媽都寄嗎？"), ...answer(15_000, "可以寄")]);
  await w.pass(19_000);
  assert.equal(questionsIn(last).length, 1);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionAnswered(true));
  w.buddy.click();
  assert.deepEqual(w.cues, ["question", "question"]);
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

// ---- 掛斷以前最後說的話 ----

/** Message 1 went out at 3200. These words came after it, and they wait for their time when the teacher hangs up. */
const LATE_NO = [...ONE_THING, ...teacherSays(2000, ["但是不要寄給小明"], { lateMs: 200 })];
/** The same, but too late for a rest of the sentence before it. So it needs another reason. */
const ANSWERED = [...ONE_THING, ...teacherSays(5000, ["但是不要寄給小明"], { lateMs: 200 })];

test("掛斷時還在等的話馬上送給組長：晚到的後半、前台回應過的、派工的都一樣；沒有新的字的派工也送；對話框不說沒有做", async () => {
  for (const [script, atMs, last] of [
    [LATE_NO, 3500, /^老師：但是不要寄給小明\n【第 2 則。上一句晚到的後半】$/],
    [[...ANSWERED, ...frontSays(6500, "好。")], 7000, /^老師：但是不要寄給小明\n前台：好。\n【第 2 則。沒有派工/],
    [[...ANSWERED, ...delegation(6500, "b")], 6600, /^老師：但是不要寄給小明\n【第 2 則。派工：前台認為現在有事要做】$/],
    [[...ONE_THING, ...delegation(6500, "b")], 6600, /^【第 2 則。派工.*沒有新的字】$/],
  ] as const) {
    const w = await inCall([...script]);
    await w.to(atMs);
    assert.equal(w.agent.prompts.length, 1);
    w.buddy.click();
    await w.pass();
    assert.match(w.agent.prompts[1] ?? "", last);
    assert.equal(w.bubble(), null);
    await w.pass(6000);
    assert.equal(w.agent.prompts.length, 2);
    // No 派工 of a 通話 that is over.
    assert.ok(!w.said().some((s) => s.delegation === "b"));
  }
});

test("掛斷時沒有理由送的話，例如講課，還是不送；「全部停」以前說的也不送", async () => {
  const talk = await inCall([...ONE_THING, ...teacherSays(6000, ["同學們翻到第三頁"])]);
  await talk.to(9000);
  talk.buddy.click();
  await talk.pass(6000);
  assert.equal(talk.agent.prompts.length, 1);
  const stop = await inCall([...ANSWERED, ...frontSays(6500, "好。"), ...teacherSays(7000, ["全部停"], { lateMs: 100 })]);
  await stop.to(7700);
  stop.buddy.click();
  await stop.pass(6000);
  assert.ok(!stop.agent.prompts.slice(1).some((text) => text.startsWith("老師：")));
});

/** 組員 m1 works, and it may delete. The teacher said 「但是不要寄給小明」 and hung up. The turn of the 組長 that reads this goes on until release(). */
async function hungUpLate(script = LATE_NO) {
  const w = await inCall(script);
  await w.to(3300);
  startMember(w, "m1", "刪除舊名單");
  w.buddy.toolGate.registerConsent("m1", ["delete"]);
  await w.to(3500);
  w.agent.hold();
  w.buddy.click();
  await w.pass();
  assert.equal(w.agent.prompts.length, script === ONE_THING ? 1 : 2);
  return w;
}
/** A 組員 wants to do a step. `answer`: undefined while it waits, null when it runs. */
async function wants(w: Words, id: string, member = "m1", tool = "Bash", input: Record<string, unknown> = DELETE_IT[2]) {
  const step: { answer?: string | null } = {};
  void w.buddy.toolGate.mayRun(id, tool, member, input).then((answer) => (step.answer = answer));
  await w.pass();
  return step;
}
/** The 組長 gives m1 a message. */
async function tellMember(w: Words, id = "tell") {
  assert.equal(await w.buddy.toolGate.mayRun(id, "SendMessage", "", { to: "m1" }), null);
  w.buddy.toolGate.ended(id, true);
  w.buddy.toolGate.batchOver([id]);
  await w.pass();
}

test("掛斷時才送到「不要」或「停」：組長讀完以前，同意過的步驟也先等；組長停掉組員，那一步就不做", async () => {
  for (const words of ["但是不要寄給小明", "那個停掉好了"]) {
    const w = await hungUpLate(LATE_NO.map((e) => (e.event.type === "words" && e.event.text === "但是不要寄給小明" ? { ...e, event: { ...e.event, text: words } } : e)));
    assert.ok(w.agent.prompts.at(-1)!.startsWith(`老師：${words}\n`));
    const step = await wants(w, "d1");
    await w.pass(60_000);
    assert.deepEqual(step, {});
    w.buddy.stopMember("m1");
    w.agent.release();
    await w.pass();
    assert.deepEqual(step, { answer: TEXT.stepsStopped });
  }
});

test("掛斷時才送到的話和那件事無關：組長那一輪做完，那一步就做；Claude Code 出錯時，同意過的刪除不做，別的照做；組長自己的步驟不用等", async () => {
  for (const fails of [false, true]) {
    const w = await inCall(LATE_NO);
    await w.to(3500);
    startMember(w, "m1", "刪除舊名單");
    w.buddy.toolGate.registerConsent("m1", ["delete"]);
    let settle = () => {};
    w.agent.prompt = () => new Promise((resolve, reject) => (settle = () => (fails ? reject(new Error("已結束")) : resolve(""))));
    w.buddy.click();
    const step = await wants(w, "d1");
    startMember(w, "m2", "查天氣");
    assert.deepEqual(await wants(w, "own", "", "ToolSearch"), { answer: null });
    const other = await wants(w, "o1", "m2", OPEN);
    await w.pass(5000);
    assert.deepEqual([step, other], [{}, {}]);
    settle();
    await w.pass();
    assert.deepEqual([step, other], [{ answer: fails ? TEXT.needsConsent(["delete"]) : null }, { answer: null }]);
  }
});

test("組長讀了最後的話，給組員補充：在等的那一步先不做，組員看過補充再決定；那一輪做完以後才做", async () => {
  const w = await hungUpLate();
  const step = await wants(w, "d1");
  await tellMember(w);
  assert.deepEqual(step, { answer: TEXT.readMessageFirst });
  // A message that did not come does not take back the one before it.
  await tellMember(w, "tell-2");
  void w.buddy.toolGate.mayRun("tell-3", "SendMessage", "", { to: "m1" });
  w.buddy.toolGate.ended("tell-3", false);
  w.buddy.toolGate.batchOver(["d1"], "m1");
  assert.deepEqual(await wants(w, "d2"), { answer: TEXT.readMessageFirst });
  w.buddy.toolGate.batchOver(["d2"], "m1");
  const again = await wants(w, "d3");
  assert.deepEqual(again, {});
  w.agent.release();
  await w.pass();
  assert.deepEqual(again, { answer: null });
});

test("組長給補充時，組員還在想下一步：那一步也先不做，只擋一次", async () => {
  const w = await hungUpLate();
  await tellMember(w);
  w.agent.release();
  await w.pass();
  assert.deepEqual(await wants(w, "d1"), { answer: TEXT.readMessageFirst });
  w.buddy.toolGate.batchOver(["d1"], "m1");
  assert.deepEqual(await wants(w, "d2"), { answer: null });
});

test("補充沒有送到，或組員那時已經停下來、收到補充才再開始：之後的步驟不擋", async () => {
  const failed = await hungUpLate();
  void failed.buddy.toolGate.mayRun("tell", "SendMessage", "", { to: "m1" });
  failed.buddy.toolGate.ended("tell", false);
  failed.agent.release();
  await failed.pass();
  assert.deepEqual(await wants(failed, "d1"), { answer: null });
  for (const endsFirst of [true, false]) {
    const w = await hungUpLate();
    if (endsFirst) w.buddy.memberChanged("m1", false);
    await tellMember(w);
    if (!endsFirst) w.buddy.memberChanged("m1", false);
    w.buddy.memberChanged("m1", true);
    w.agent.release();
    await w.pass();
    assert.deepEqual(await wants(w, "o1", "m1", OPEN), { answer: null });
  }
});

test("組長讀最後的話時不會卡住：開始新的通話照樣等它讀完；開新對話和「全部停止」以後，新的組員不用等", async () => {
  const w = await hungUpLate();
  const step = await wants(w, "d1");
  await w.callAgain();
  assert.deepEqual(step, {});
  w.agent.release();
  await w.pass();
  assert.deepEqual(step, { answer: null });

  // The old turn never ends.
  const renewed = await hungUpLate();
  const old = await wants(renewed, "d1");
  await renewed.buddy.newConversation();
  assert.deepEqual(old, { answer: TEXT.stepsStopped });
  startMember(renewed, "n1", "新的事");
  assert.deepEqual(await wants(renewed, "o1", "n1", OPEN), { answer: null });

  const stopped = await hungUpLate();
  const waits = await wants(stopped, "d1");
  stopped.buddy.stopAll();
  await stopped.pass();
  assert.deepEqual(waits, { answer: TEXT.stepsStopped });
  stopped.agent.release();
  await stopped.pass(100);
  startMember(stopped, "n1", "新的事");
  assert.deepEqual(await wants(stopped, "o1", "n1", OPEN), { answer: null });
});

test("組長讀最後的話讀了 9 分鐘：夥伴先回答，組員再做一次同一步，照樣等", async () => {
  const w = await hungUpLate();
  const step = await wants(w, "d1");
  await w.pass(9 * 60_000);
  assert.deepEqual(step, { answer: TEXT.waitedTooLong });
  w.buddy.toolGate.batchOver(["d1"], "m1");
  const again = await wants(w, "d2");
  assert.deepEqual(again, {});
  w.agent.release();
  await w.pass();
  assert.deepEqual(again, { answer: null });
});

test("掛斷時最後的話還沒讀完，組長就允許了權限請求：那一步先不做，組員再做一次時也等它讀完；不用再問老師", async () => {
  const w = await inCall([...ONE_THING, ...answer(5000, "可以"), ...teacherSays(5900, ["但是不要寄給小明"], { lateMs: 800 })]);
  await w.to(3500);
  startMember(w, "m1", "寄成績單");
  const options = [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }];
  const request = () => w.buddy.permissionRequest({ tool: "Bash", title: "date", options }, "m1");
  const first = request();
  await w.pass();
  assert.equal(question(w), TEXT.questionAsked);
  await w.to(8000);
  w.agent.hold();
  w.buddy.click();
  await w.pass();
  assert.match(w.agent.prompts.at(-1)!, /^老師：但是不要寄給小明\n/);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionLater("m1"));
  assert.equal(await first, "no");
  await tellMember(w);
  assert.deepEqual(await wants(w, "b1", "m1", "Bash", { command: "date" }), { answer: TEXT.readMessageFirst });
  w.buddy.toolGate.batchOver(["b1"], "m1");
  const again = await wants(w, "b2", "m1", "Bash", { command: "date" });
  assert.deepEqual(again, {});
  w.agent.release();
  await w.pass();
  assert.deepEqual(again, { answer: null });
  assert.equal(await request(), "yes");
});

/** The same as hungUpLate(), but the words went out before the teacher hung up. The 組長 still reads them. */
async function hungUpReading() {
  const w = await inCall(LATE_NO);
  await w.to(3500);
  startMember(w, "m1", "刪除舊名單");
  w.buddy.toolGate.registerConsent("m1", ["delete"]);
  w.agent.hold();
  await w.to(5000);
  assert.match(w.agent.prompts[1], /^老師：但是不要寄給小明\n/);
  assert.deepEqual(await wants(w, "in-call"), { answer: null });
  w.buddy.toolGate.ended("in-call", true);
  w.buddy.toolGate.batchOver(["in-call"], "m1");
  w.buddy.click();
  await w.pass();
  assert.equal(w.agent.prompts.length, 2);
  return w;
}

test("「不要」在掛斷前已經送出，組長還在讀：通話中不用等，掛斷以後同意過的步驟先等；組長停掉組員就不做，沒有停就照做", async () => {
  for (const stops of [true, false]) {
    const w = await hungUpReading();
    const step = await wants(w, "d1");
    await w.pass(60_000);
    // A new 通話 changes nothing.
    await w.callAgain();
    w.buddy.toolGate.check();
    await w.pass();
    assert.deepEqual(step, {});
    if (stops) w.buddy.stopMember("m1");
    w.agent.release();
    await w.pass();
    assert.deepEqual(step, { answer: stops ? TEXT.stepsStopped : null });
  }
});

test("掛斷前送出的話還沒讀完：等 9 分鐘先回答；組長的補充先給組員看；「全部停止」和開新對話以後不用等", async () => {
  const w = await hungUpReading();
  const step = await wants(w, "d1");
  await w.pass(9 * 60_000);
  assert.deepEqual(step, { answer: TEXT.waitedTooLong });
  w.buddy.toolGate.batchOver(["d1"], "m1");
  const again = await wants(w, "d2");
  await tellMember(w);
  assert.deepEqual(again, { answer: TEXT.readMessageFirst });
  w.buddy.toolGate.batchOver(["d2"], "m1");
  w.agent.release();
  await w.pass();
  assert.deepEqual(await wants(w, "d3"), { answer: null });

  for (const renew of [true, false]) {
    const next = await hungUpReading();
    const old = await wants(next, "d1");
    if (renew) await next.buddy.newConversation();
    else {
      next.buddy.stopAll();
      next.agent.release();
      await next.pass(100);
    }
    assert.deepEqual(old, { answer: TEXT.stepsStopped });
    startMember(next, "n1", "新的事");
    assert.deepEqual(await wants(next, "o1", "n1", OPEN), { answer: null });
  }
});

test("掛斷以前組長已經讀完，或還在讀的那一則沒有老師的新話：掛斷以後步驟不用等", async () => {
  for (const [script, reads] of [[LATE_NO, false], [[...ONE_THING, ...delegation(6500, "b")], true]] as const) {
    const w = await inCall([...script]);
    await w.to(3500);
    startMember(w, "m1", "刪除舊名單");
    w.buddy.toolGate.registerConsent("m1", ["delete"]);
    w.agent.hold();
    await w.to(9000);
    assert.equal(w.agent.prompts.length, 2);
    if (!reads) w.agent.release();
    await w.pass();
    w.buddy.click();
    assert.deepEqual(await wants(w, "d1"), { answer: null });
  }
});

// ---- 組長沒有讀到的話 ----

/** The turn of the next prompt goes on until the returned function makes it fail. The one after it works again. */
function failsLater({ agent }: Words) {
  const { prompt } = agent;
  let fail = () => {};
  agent.prompt = () => {
    agent.prompt = prompt;
    return new Promise((_, reject) => (fail = () => reject(new Error("已結束"))));
  };
  return () => fail();
}
/** The 組長 wants to register the 同意 of m1. Returns why it cannot. */
async function registers(w: Words, id: string, action: "delete" | "send" = "delete") {
  const { answer } = await wants(w, id, "", "mcp__vans__register_consent", { member: "m1", actions: [action] });
  if (answer === null) w.buddy.toolGate.registerConsent("m1", [action]);
  w.buddy.toolGate.ended(id, true);
  w.buddy.toolGate.batchOver([id]);
  return answer;
}
const NO_LOST = TEXT.wordsLost("但是不要寄給小明");

test("Claude Code 出錯，組長沒有讀到「不要」，掛斷以後或通話中都一樣：同意過的刪除不做，別的照做；組長知道原因，老師再說話以後才能再登記", async () => {
  for (const inCallStill of [false, true]) {
    const w = await inCall([...LATE_NO, ...answer(9000, "可以刪")]);
    await w.to(3500);
    startMember(w, "m1", "刪除舊名單");
    startMember(w, "m2", "查天氣");
    assert.equal(await registers(w, "r1"), null);
    const fail = failsLater(w);
    await w.to(5000);
    if (!inCallStill) w.buddy.click();
    const waits = inCallStill ? null : await wants(w, "d1");
    if (waits) assert.deepEqual(waits, {});
    fail();
    await w.pass();
    assert.deepEqual(waits ?? (await wants(w, "d1")), { answer: TEXT.needsConsent(["delete"]) });
    w.buddy.toolGate.batchOver(["d1"], "m1");
    assert.deepEqual(await wants(w, "o1", "m1", OPEN), { answer: null });
    w.buddy.toolGate.ended("o1", true);
    assert.deepEqual(await wants(w, "o2", "m2", "Read"), { answer: null });
    assert.deepEqual(w.agent.prompts.slice(1), [TEXT.agreedGone(NO_LOST)]);
    for (const id of ["r2", "r3"]) assert.equal(await registers(w, id), TEXT.cannotRegister(NO_LOST));
    if (inCallStill) await w.to(13_000);
    else {
      await w.callAgain(answer(500, "可以刪"));
      await w.pass(4000);
    }
    assert.match(w.agent.prompts.at(-1)!, /^老師：可以刪\n/);
    assert.equal(await registers(w, "r4"), null);
    w.buddy.toolGate.batchOver(["o1"], "m1");
    assert.deepEqual(await wants(w, "d2"), { answer: null });
  }
});

test("沒有讀到「不要」，那時還沒有同意過什麼，或連通知也沒有送到：組長不能照以前的回答登記；Claude Code 好了以後，組長先收到通知，再收到老師的新話", async () => {
  for (const agreed of [false, true]) {
    const w = await inCall(LATE_NO);
    await w.to(3500);
    startMember(w, "m1", "刪除舊名單");
    if (agreed) assert.equal(await registers(w, "r1"), null);
    const { prompt } = w.agent;
    w.agent.prompt = () => Promise.reject(new Error("已結束"));
    w.buddy.click();
    await w.pass();
    assert.equal(await registers(w, "r2"), TEXT.cannotRegister(NO_LOST));
    assert.deepEqual(await wants(w, "d1"), { answer: TEXT.needsConsent(["delete"]) });
    w.agent.prompt = prompt;
    await w.callAgain(answer(500, "幫我查天氣"));
    await w.pass(4000);
    assert.equal(w.agent.prompts.length, 3);
    assert.equal(w.agent.prompts[1], TEXT.agreedGone(NO_LOST));
    assert.match(w.agent.prompts[2], /^老師：幫我查天氣\n/);
  }
  // Nothing was agreed, so the 組長 gets no notice.
  const w = await inCall(LATE_NO);
  await w.to(3500);
  startMember(w, "m1", "刪除舊名單");
  const fail = failsLater(w);
  w.buddy.click();
  await w.pass();
  fail();
  await w.pass(100);
  assert.equal(w.agent.prompts.length, 1);
});

test("組員在等權限，老師說過「可以」，後來的「不要」組長沒有讀到：不能用以前的回答允許；再問過、老師再回答才可以", async () => {
  const w = await inCall([...ONE_THING, ...answer(5000, "可以"), ...teacherSays(9000, ["還是不要"], { lateMs: 200 }), ...delegation(10_500, "no")]);
  await w.to(3500);
  startMember(w, "m1", "寄成績單");
  const options = [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }];
  const r: { result?: string | null } = {};
  void w.buddy.permissionRequest({ tool: "Bash", title: "date", options }, "m1").then((result) => (r.result = result));
  await w.pass();
  assert.equal(question(w), TEXT.questionAsked);
  await w.to(8900);
  const fail = failsLater(w);
  await w.to(12_000);
  w.buddy.click();
  fail();
  await w.pass();
  assert.equal(w.agent.prompts.at(-1), TEXT.agreedGone(TEXT.wordsLost("還是不要")));
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  assert.deepEqual(r, {});
  assert.equal(question(w, { read: 3 }), TEXT.questionKept);
  await w.callAgain([...frontSays(300, ASKED), ...answer(6000, "可以")]);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  await w.pass(10_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionAnswered(true));
  await w.pass();
  assert.deepEqual(r, { result: "yes" });
});

test("同意已經記下、要組員再做一次時，組長那一輪出錯：組員再做時要重新問老師", async () => {
  const w = await inCall([...ONE_THING, ...answer(5000, "可以"), ...teacherSays(5900, ["但是不要寄給小明"], { lateMs: 800 })]);
  await w.to(3500);
  startMember(w, "m1", "寄成績單");
  const options = [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }];
  const request = () => w.buddy.permissionRequest({ tool: "Bash", title: "date", options }, "m1");
  void request();
  await w.pass();
  question(w);
  await w.to(8000);
  const fail = failsLater(w);
  w.buddy.click();
  await w.pass();
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionLater("m1"));
  fail();
  await w.pass();
  assert.equal(w.agent.prompts.at(-1), TEXT.agreedGone(NO_LOST));
  void request();
  await w.pass();
  assert.match(w.agent.prompts.at(-1)!, /權限請求 2/);
});

test("老師說「全部停」或開新對話，那一則才結束或出錯：不算沒有讀到，組長不會收到同意取消的通知，新的同意照樣能登記", async () => {
  for (const renew of [false, true]) {
    const w = await inCall(LATE_NO);
    await w.to(3500);
    startMember(w, "m1", "刪除舊名單");
    assert.equal(await registers(w, "r1"), null);
    const fail = failsLater(w);
    w.buddy.click();
    await w.pass();
    if (renew) await w.buddy.newConversation();
    else w.buddy.stopAll();
    fail();
    await w.pass(100);
    assert.ok(!w.agent.prompts.some((text) => text.includes("同意都不算")), w.agent.prompts.join());
    startMember(w, "n1", "新的事");
    assert.equal(await registers(w, "r2"), null);
  }
  // It failed before 開新對話: the new 組長 has nothing to do with that.
  const w = await inCall(LATE_NO);
  w.agent.prompt = () => Promise.reject(new Error("已結束"));
  await w.to(5000);
  await w.buddy.newConversation();
  startMember(w, "n1", "新的事");
  assert.equal(await registers(w, "r1"), null);
});

// ---- 「停」不知道要停哪一件，就掛斷 ----

/** m1 and m2 work without the 畫面, and m1 may delete. The teacher said 「停」 and hung up: at once, or when the 組長 has the notice already. */
async function hungUpStop({ atOnce = true, fails = false } = {}) {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["停"])]);
  await w.to(3500);
  startMember(w, "m1", "刪除舊名單");
  startMember(w, "m2", "查天氣");
  assert.equal(await registers(w, "r1"), null);
  const fail = fails ? failsLater(w) : () => {};
  if (!fails) w.agent.hold();
  await w.to(atOnce ? 7300 : 9000);
  if (!fails) assert.equal(w.agent.prompts.length, atOnce ? 1 : 2);
  w.buddy.click();
  await w.pass();
  assert.deepEqual(w.agent.stopped, []);
  if (!fails) assert.match(w.agent.prompts[1], /老師說停，但是有好幾件在做/);
  return { ...w, fail };
}

/** The 組長 cannot register the old 同意 again, and the list stays. */
async function keepsList(w: Words, id: string) {
  assert.equal(await registers(w, `r-${id}`), TEXT.cannotRegister(TEXT.stopUnanswered));
  assert.deepEqual(await wants(w, id), { answer: TEXT.needsConsent(["delete"]) });
  w.buddy.toolGate.batchOver([id], "m1");
}
const WHICH = { text: "要停哪一件？", thing: "停" };

test("老師說「停」就掛斷，組長要問停哪一件：別的步驟先等；同意過的刪除馬上不算，別的照做；下次通話回答以後才能再登記", async () => {
  for (const [atOnce, member] of [[true, undefined], [false, "m2"]] as const) {
    const w = await hungUpStop({ atOnce });
    await keepsList(w, "d1");
    const harmless = await wants(w, "o2", "m2", "Read");
    void w.buddy.toolGate.mayRun("start-m3", "Agent", "", { description: "印考卷" });
    w.buddy.memberChanged("m3", true);
    const starts = await wants(w, "o3", "m3", "Read");
    await w.pass(60_000);
    assert.deepEqual([harmless, starts], [{}, {}]);
    assert.equal(question(w, { ...WHICH, member }), TEXT.questionKept);
    w.buddy.toolGate.ended("start-m3", true);
    w.buddy.toolGate.batchOver(["start-m3"]);
    await keepsList(w, "d2");
    w.agent.release();
    await w.pass();
    assert.deepEqual([harmless, starts], [{ answer: null }, { answer: null }]);
    assert.equal(w.agent.prompts.length, 2);
    await keepsList(w, "d3");
    await w.callAgain([...frontSays(300, "關於「停」：要停哪一件？"), ...answer(5000, "停天氣，名單繼續刪")]);
    await w.pass(9000);
    assert.equal(await registers(w, "r4"), null);
    assert.deepEqual(await wants(w, "d4"), { answer: null });
  }
});

test("老師說「停」就掛斷，10 分鐘都沒有回答：沒有組員一直等，同意過的刪除還是不做", async () => {
  const w = await hungUpStop();
  question(w, { text: "要停哪一件？", thing: "停", member: undefined });
  w.agent.release();
  await w.pass(MINUTES_10 + 100);
  assert.equal(w.agent.prompts.at(-1), TEXT.questionTimeout("要停哪一件？", 1));
  assert.equal(await registers(w, "r2"), TEXT.cannotRegister(TEXT.stopUnanswered));
  assert.deepEqual(await wants(w, "d1"), { answer: TEXT.needsConsent(["delete"]) });
  assert.deepEqual(await wants(w, "o2", "m2", "Read"), { answer: null });
});

test("老師說「停」就掛斷，組長從前面的話知道是哪一件，自己停了它：另一件別的步驟照做，同意過的刪除要再問", async () => {
  const w = await hungUpStop();
  const harmless = await wants(w, "o1", "m1", OPEN);
  w.buddy.stopMember("m2");
  assert.deepEqual(harmless, {});
  w.agent.release();
  await w.pass();
  assert.deepEqual(harmless, { answer: null });
  w.buddy.toolGate.ended("o1", true);
  await keepsList(w, "d1");
  assert.equal(w.agent.prompts.length, 2);
});

test("老師說「停」就掛斷，組長沒有讀到通知：同意過的刪除不做，別的照做，組長知道老師說過停", async () => {
  const w = await hungUpStop({ fails: true });
  const [step, harmless] = [await wants(w, "d1"), await wants(w, "o2", "m2", "Read")];
  assert.deepEqual([step, harmless], [{ answer: TEXT.needsConsent(["delete"]) }, {}]);
  w.fail();
  await w.pass();
  assert.deepEqual(harmless, { answer: null });
  assert.deepEqual(w.agent.prompts.slice(1), [TEXT.agreedGone(TEXT.stopLost)]);
  assert.equal(await registers(w, "r2"), TEXT.cannotRegister(TEXT.stopLost));
});

test("說「停」以後還在通話中，組長正要問停哪一件：別的步驟不用等，同意過的刪除已經不算", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["停"])]);
  await w.to(3500);
  startMember(w, "m1", "刪除舊名單");
  startMember(w, "m2", "查天氣");
  assert.equal(await registers(w, "r1"), null);
  w.agent.hold();
  await w.to(9000);
  await keepsList(w, "d1");
  assert.deepEqual(await wants(w, "o1", "m1", OPEN), { answer: null });
  w.buddy.toolGate.ended("o1", true);
  w.agent.release();
  await w.pass();
  await keepsList(w, "d2");
  assert.equal(w.agent.prompts.length, 2);
});

test("「停」的通知還沒讀完，老師就按「全部停止」或開新對話：在等的步驟不做，新的組員不用等；新的對話能登記，按「全部停止」以後要等老師說新的話", async () => {
  for (const renew of [true, false]) {
    const w = await hungUpStop();
    const step = await wants(w, "o0", "m1", OPEN);
    assert.deepEqual(step, {});
    if (renew) await w.buddy.newConversation();
    else w.buddy.stopAll();
    w.agent.release();
    await w.pass(100);
    assert.deepEqual(step, { answer: TEXT.stepsStopped });
    startMember(w, "n1", "新的事");
    assert.equal(await registers(w, "r2"), renew ? null : TEXT.cannotRegister(TEXT.stopUnanswered));
    assert.deepEqual(await wants(w, "o1", "n1", OPEN), { answer: null });
  }
});

// ---- 「停」不知道要停哪一件：以前的同意都不算 ----

/** m1 and m2 work without the 畫面, and m1 may delete. The teacher said 「停」 at 6000, and it is 9000 now. `more`: what else happens in the 通話. */
async function saidStop(more: ReturnType<typeof teacherSays> = [], stop = teacherSays(6000, ["停"])) {
  const w = await inCall([...ONE_THING, ...stop, ...more]);
  await w.to(3500);
  startMember(w, "m1", "刪除舊名單");
  startMember(w, "m2", "查天氣");
  assert.equal(await registers(w, "r1"), null);
  await w.to(9000);
  assert.deepEqual(w.agent.stopped, []);
  return w;
}
test("說「停」，組長問停哪一件，沒有回答就掛斷：不能再登記以前的同意，名單沒有刪；不需要同意的步驟照做；組長只收到一次原因", async () => {
  const w = await saidStop();
  assert.equal(question(w, { ...WHICH, member: undefined }), TEXT.questionAsked);
  await keepsList(w, "d1");
  w.buddy.click();
  await keepsList(w, "d2");
  assert.deepEqual(await wants(w, "o1", "m1", OPEN), { answer: null });
  assert.deepEqual(await wants(w, "o2", "m2", "Read"), { answer: null });
  assert.equal(w.agent.prompts.length, 2);
  assert.match(w.agent.prompts[1], /一件都沒有停.*老師以前的同意都不算了.*不要照以前的回答再登記/);
});

test("說「停」，組長問的時候填的是另一件事：名單沒有刪，掛斷或還在通話中都一樣", async () => {
  for (const hangsUp of [false, true]) {
    const w = await saidStop();
    assert.equal(question(w, { ...WHICH, member: "m2" }), TEXT.questionAsked);
    if (hangsUp) w.buddy.click();
    await keepsList(w, "d1");
  }
});

test("「停」和它前面的話跟著派工才送給組長：不算新的話，名單還是沒有刪", async () => {
  const before = teacherSays(4000, ["名單可以刪"]);
  const scripts = {
    "派工": delegation(8200, "stop"),
    "前面還有話": [...before, ...delegation(8200, "stop")],
    "同一句的前半晚到": [...teacherSays(5000, ["刪名單"], { blanks: false, lateMs: 3000 }), ...delegation(8400, "stop")],
    "前台問問題的回音": [...frontSaysWithEcho(9100, "要停哪一件？"), ...delegation(11_000, "stop")],
    "停下來分兩次到": [...teacherSays(6150, ["下來"], { blanks: false, lateMs: 2200 }), ...delegation(7400, "stop")],
  };
  for (const [how, more] of Object.entries(scripts)) {
    const w = await saidStop(more);
    await w.to(12_000);
    assert.ok(w.agent.prompts.some((text) => /^老師：(刪名單)?停/m.test(text)), how);
    await keepsList(w, "d1");
    w.buddy.click();
    await keepsList(w, "d2");
  }
  // 掛斷 sends it.
  const w = await saidStop(delegation(8900, "stop"));
  w.buddy.click();
  await w.pass(100);
  assert.match(w.agent.prompts.at(-1)!, /^老師：停\n/);
  await keepsList(w, "d1");
  // Said alone one more time, also in the next 通話.
  await w.callAgain([...teacherSays(500, ["停"]), ...delegation(2800, "again")]);
  await w.pass(4000);
  assert.match(w.agent.prompts.at(-1)!, /^老師：停\n/);
  await keepsList(w, "d2");
});

test("「停」以前的那一則組長沒有讀到，「停」才跟著派工送到：還是不能登記", async () => {
  const w = await inCall([...ONE_THING, ...answer(4000, "名單可以刪"), ...teacherSays(7000, ["停"]), ...delegation(9200, "stop")]);
  await w.to(3500);
  startMember(w, "m1", "刪除舊名單");
  startMember(w, "m2", "查天氣");
  const fail = failsLater(w);
  await w.to(9100);
  fail();
  await w.to(11_000);
  assert.match(w.agent.prompts.at(-1)!, /^老師：停\n/);
  assert.equal(await registers(w, "r2"), TEXT.cannotRegister(TEXT.wordsLost("名單可以刪")));
});

test("「停」以前組長沒有讀到老師的話，那時還沒有同意過什麼：組長先知道漏了哪一句，再收到「停」的通知", async () => {
  const w = await inCall([...ONE_THING, ...answer(4000, "不要刪名單"), ...teacherSays(9000, ["停"])]);
  await w.to(3500);
  startMember(w, "m1", "刪除舊名單");
  startMember(w, "m2", "查天氣");
  const fail = failsLater(w);
  await w.to(8000);
  fail();
  await w.to(12_000);
  assert.equal(w.agent.prompts.length, 3);
  assert.equal(w.agent.prompts[1], TEXT.agreedGone(TEXT.wordsLost("不要刪名單")));
  assert.match(w.agent.prompts[2], /一件都沒有停/);
});

test("說「停」就掛斷，下次通話才說新的話：能再登記；很久以前講課的話加上一個「停」不算", async () => {
  for (const isNew of [true, false]) {
    const w = await saidStop();
    w.buddy.click();
    assert.deepEqual(await wants(w, "f1", "m2", "mcp__agent-desktop__desktop_focus_window", {}), { answer: null });
    w.buddy.toolGate.ended("f1", true);
    await w.callAgain(isNew ? answer(500, "名單可以刪") : [...teacherSays(500, ["同學看這裡"]), ...teacherSays(130_000, ["停"]), ...delegation(132_500, "b")]);
    await w.pass(isNew ? 4000 : 135_000);
    assert.match(w.agent.prompts.at(-1)!, isNew ? /^老師：名單可以刪\n/ : /^老師：停\n/);
    assert.deepEqual(w.agent.stopped, isNew ? [] : ["m2"]);
    if (isNew) assert.equal(await registers(w, "r2"), null);
    else await keepsList(w, "d1");
  }
});

test("說「停」以後，老師說了是哪一件，並且同意刪除：組長能再登記，名單照刪；「停名單那個」也算新的話", async () => {
  for (const [more, said] of [
    [answer(10_000, "停天氣，名單繼續"), /^老師：停\n老師：停天氣，名單繼續\n/],
    [[...teacherSays(6150, ["天氣那個"], { blanks: false, lateMs: 2000 }), ...delegation(8800, "b")], /^老師：停天氣那個\n/],
  ] as const) {
    const w = await saidStop([...more]);
    await w.to(14_000);
    assert.match(w.agent.prompts.at(-1)!, said);
    w.buddy.stopMember("m2");
    // The old 同意 does not come back by itself.
    assert.deepEqual(await wants(w, "d1"), { answer: TEXT.needsConsent(["delete"]) });
    w.buddy.toolGate.batchOver(["d1"], "m1");
    assert.equal(await registers(w, "r2"), null);
    assert.deepEqual(await wants(w, "d2"), { answer: null });
    assert.ok(!w.agent.prompts.some((text) => text.includes(TEXT.stopUnanswered)), w.agent.prompts.join());
  }
});

test("組員在等權限，老師說「可以」又說「停」：以前的回答不能用來允許，和「停」一起送到也一樣；再問過、老師再回答才可以", async () => {
  for (const together of [false, true]) {
    const yes = together ? teacherSays(5000, ["可以"]) : answer(5000, "可以");
    const w = await inCall([...ONE_THING, ...yes, ...teacherSays(9000, ["停"]), ...delegation(11_200, "stop"), ...answer(16_000, "可以執行")]);
    await w.to(3500);
    for (const id of ["m1", "m2", "m3"]) startMember(w, id, `${id} 的事`);
    const options = [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }];
    const r: { result?: string | null } = {};
    void w.buddy.permissionRequest({ tool: "Bash", title: "date", options }, "m1").then((result) => (r.result = result));
    await w.pass();
    assert.equal(question(w), TEXT.questionAsked);
    for (const ms of [11_000, 13_000]) {
      await w.to(ms);
      assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked, `${ms}`);
    }
    assert.deepEqual(w.agent.stopped, []);
    assert.equal(question(w, { read: w.agent.prompts.filter((text) => text.includes("【第 ")).length }), TEXT.questionAsked);
    await w.to(20_000);
    assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionAnswered(true));
    await w.pass();
    assert.deepEqual(r, { result: "yes" });
  }
});

test("同意已經記下、要組員再做一次時，老師說「停」：組員再做時要重新問老師", async () => {
  const w = await inCall([...ONE_THING, ...answer(5000, "可以"), ...teacherSays(10_000, ["停"])]);
  await w.to(3500);
  startMember(w, "m1", "寄成績單");
  startMember(w, "m2", "查天氣");
  startMember(w, "m3", "印考卷");
  const options = [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }];
  const request = () => w.buddy.permissionRequest({ tool: "mcp__agent-desktop__desktop_click", title: "按送出", options }, "m1");
  void request();
  await w.pass();
  question(w);
  await w.to(9000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionLater("m1"));
  await w.to(13_000);
  assert.deepEqual(w.agent.stopped, []);
  void request();
  await w.pass();
  assert.match(w.agent.prompts.at(-1)!, /權限請求 2/);
});

test("沒有說「停」時，同意過的刪除照做；「停」清楚是用畫面的那一件時，另一件的同意還在", async () => {
  for (const stops of [false, true]) {
    const w = await inCall([...ONE_THING, ...(stops ? teacherSays(6000, ["停"]) : [])]);
    await w.to(3500);
    startMember(w, "m1", "刪除舊名單");
    startMember(w, "m2", "畫圖");
    assert.equal(await registers(w, "r1"), null);
    assert.deepEqual(await wants(w, "f1", "m2", "mcp__agent-desktop__desktop_focus_window", {}), { answer: null });
    w.buddy.toolGate.ended("f1", true);
    await w.to(9000);
    assert.deepEqual(w.agent.stopped, stops ? ["m2"] : []);
    assert.deepEqual(await wants(w, "d1"), { answer: null });
    assert.equal(await registers(w, "r2"), null);
  }
});

test("掛斷時沒有晚到的話：步驟不用等", async () => {
  const w = await hungUpLate(ONE_THING);
  assert.deepEqual(await wants(w, "d1"), { answer: null });
  await tellMember(w);
  w.buddy.toolGate.ended("d1", true);
  assert.deepEqual(await wants(w, "o1", "m1", OPEN), { answer: null });
});

// ---- 開新對話 ----

test("說「開新對話」：通話結束，組員都停，換新的組長；待回報、問題、對話都沒有了，也沒有提示音", async () => {
  const w = await hungUp();
  startMember(w, "m2", "查天氣");
  startMember(w, "m3", "寄成績單");
  w.buddy.memberChanged("m3", false);
  done(w, "成績單找到了。", "m3");
  question(w, { member: "m1" });
  const call = await w.callAgain([...frontSays(500, ASKED), ...teacherSays(6000, ["開新對話"]), ...delegation(7000, "new")]);
  await w.pass(9000);
  assert.equal(call.endCalls, 1);
  assert.deepEqual(w.agent.stopped, ["m1", "m2"]);
  assert.equal(w.agent.newConversationCalls, 1);
  assert.deepEqual(w.cues, ["result", "question"]);
  assert.equal(w.bubble(), TEXT.newConversationDone);
  await w.pass(MINUTES_10);
  assert.equal(w.bubble(), null);
  assert.ok(!w.agent.prompts.some((text) => text.includes("過了 10 分鐘")));
  const next = await w.callAgain([...teacherSays(500, ["打開講義"]), ...delegation(2000, "b")]);
  assert.deepEqual([next.setup.opening, next.setup.history], [undefined, undefined]);
  await w.pass(5000);
  assert.match(w.agent.prompts.at(-1)!, /^老師：打開講義\n/);
});

test("「開新對話」還沒有送給組長：不會說最後那句話沒有做，組長也沒有收到它；選單在沒有通話時也可以", async () => {
  const w = await inCall([...teacherSays(500, ["開新對話"]), ...delegation(2400, "new")]);
  let ready = () => {};
  w.agent.newConversation = () => new Promise((resolve) => (ready = resolve));
  await w.to(3500);
  assert.equal(w.calls.started[0].endCalls, 1);
  assert.equal(w.bubble(), null);
  ready();
  await w.pass(1000);
  assert.equal(w.bubble(), TEXT.newConversationDone);
  assert.deepEqual(w.agent.prompts, []);
  const menu = await hungUp();
  await menu.buddy.newConversation();
  assert.deepEqual(menu.agent.stopped, ["m1"]);
});

test("對學生說的話裡有「開新對話」，或沒有派工：不開新對話", async () => {
  for (const script of [teacherSays(500, ["開新對話"]), [...teacherSays(500, ["等一下按開新對話那個按鈕"]), ...delegation(3000, "b")]]) {
    const w = await inCall(script);
    await w.to(10_000);
    assert.equal(w.agent.newConversationCalls, 0);
    assert.equal(w.calls.started[0].endCalls, 0);
  }
});

test("開新對話以後，舊組員和舊組長晚到的事都沒有作用：不說話、不響、沒有待回報，步驟都不做", async () => {
  const w = await hungUp();
  startMember(w, "m2", "查天氣");
  void w.buddy.toolGate.mayRun("start-late", "Agent", "", { description: "晚開始的事" });
  const { agent, buddy } = w;
  let ready = () => {};
  agent.newConversation = () => new Promise((resolve) => (ready = resolve));
  const over = buddy.newConversation();
  await w.pass(100);
  const next = await w.callAgain([...teacherSays(500, ["打開講義"]), ...delegation(2000, "b")]);
  await w.pass(5000);
  const late = async () => {
    assert.equal(done(w), TEXT.oldConversation);
    assert.equal(question(w), TEXT.oldConversation);
    buddy.memberChanged("m2", true);
    buddy.memberChanged("m2", false);
    assert.equal(await buddy.toolGate.mayRun(`late-${Math.random()}`, "mcp__vans__open_file", "m1"), TEXT.stepsStopped);
    assert.equal(await buddy.permissionRequest({ tool: "Bash", options: [{ optionId: "no", kind: "reject_once" }] }, "m1"), "no");
  };
  await late();
  // Nobody heard of this one before, and the old 組長 still works for a moment.
  buddy.memberChanged("m3", true);
  assert.equal(await buddy.toolGate.mayRun("late-a", "Agent", "", { description: "舊的事" }), TEXT.stepsStopped);
  assert.deepEqual(agent.stopped, ["m1", "m2", "m2", "m3"]);
  buddy.toolGate.seen("never-asked");
  // The new message waits for the new 組長.
  assert.equal(agent.prompts.length, 1);
  ready();
  await over;
  await w.pass(100);
  assert.equal(agent.prompts.length, 2);
  await late();
  assert.equal(await buddy.toolGate.mayRun("late-s", "mcp__vans__open_file", "m3"), TEXT.stepsStopped);
  assert.equal(await buddy.toolGate.mayRun("new-a", "Agent", "", { description: "新的事" }), null);
  assert.deepEqual(next.said, [{ text: "", delegation: "b" }]);
  buddy.click();
  assert.deepEqual(w.cues, []);
  assert.equal(w.bubble(), TEXT.newConversationDone);
  assert.equal(agent.prompts.length, 2);
});

test("開新對話以後，舊的那一則才出錯或做完：沒有待回報；新的組長不會被舊的停擋住", async () => {
  for (const fails of [false, true]) {
    const w = await inCall(ONE_THING);
    const prompt = w.agent.prompt;
    let settle = () => {};
    w.agent.prompt = () => new Promise((resolve, reject) => (settle = () => (fails ? reject(new Error("已結束")) : resolve(""))));
    await w.to(4000);
    await w.buddy.newConversation();
    w.agent.prompt = prompt;
    assert.equal(await w.buddy.toolGate.mayRun("a1", "Agent", "", { description: "新的事" }), null);
    settle();
    await w.pass(6000);
    assert.deepEqual(w.cues, []);
    assert.equal(w.bubble(), null);
    w.buddy.memberChanged("n1", true);
    assert.equal(await w.buddy.toolGate.mayRun("s1", "mcp__vans__open_file", "n1"), null);
  }
});

test("新的對話裡，新的組長照樣能說話、派組員和問問題；沒有事在做時說「停」，夥伴不說話", async () => {
  const w = await hungUp();
  await w.buddy.newConversation();
  w.buddy.memberChanged("m1", false);
  const next = await w.callAgain([...teacherSays(500, ["打開講義"]), ...delegation(2000, "b"), ...teacherSays(9000, ["停"])]);
  await w.pass(5000);
  startMember(w, "n1", "打開講義");
  assert.equal(question(w, { about: 2, read: 2, member: "n1" }), TEXT.questionAsked);
  w.buddy.toolGate.registerConsent("n1", ["delete"]);
  assert.equal(await w.buddy.toolGate.mayRun("d1", "Bash", "n1", { command: "rm 舊名單.txt" }), null);
  await w.pass(7000);
  assert.deepEqual(w.agent.stopped, ["m1", "n1"]);

  const idle = await hungUp();
  idle.buddy.memberChanged("m1", false);
  await idle.buddy.newConversation();
  const quiet = await idle.callAgain(teacherSays(500, ["停"]));
  await idle.pass(4000);
  assert.deepEqual(quiet.said, []);
  assert.ok(next.said.some((s) => s.text.startsWith("停掉了：")));
});

test("開新對話失敗：老師看得到原因；事情還是都停了，原來的組長知道，之後照樣能用", async () => {
  const w = await hungUp();
  w.agent.newConversation = () => Promise.reject(new Error("連不到"));
  await w.buddy.newConversation();
  assert.equal(w.bubble(), TEXT.newConversationFailed("連不到"));
  assert.deepEqual(w.agent.stopped, ["m1"]);
  await w.pass(100);
  assert.match(w.agent.prompts[1], /老師說停.*「打開講義」（組員 m1）/);
  await w.callAgain([...teacherSays(500, ["打開講義"]), ...delegation(2000, "b")]);
  await w.pass(5000);
  assert.match(w.agent.prompts[2], /^老師：打開講義\n【第 2 則/);
});

// ---- with a fake Claude Code ----

test("真的連線：掛斷時才送到「不要」：同意過的刪除在關卡等；組長停掉組員，或叫它不要做，都沒有刪除", async (t) => {
  // The words wait from 5400 on, because the 前台 answered them.
  const script = [...ONE_THING, ...teacherSays(4000, ["舊名單不要刪"], { lateMs: 200 }), ...frontSays(5400, "好。")];
  for (const [last, why] of [[stopMember("m1"), TEXT.stepsStopped], [tell("m1", [{ tool: OPEN }]), TEXT.readMessageFirst]] as const) {
    const w = await atWork(t, {
      prompts: [[[startThing("刪除舊名單", "m1", [longWork("找名單")], [DELETE])], [register("m1", "delete")]], [[{ tool: "ToolSearch", ms: 900 }], [last]]],
    }, script);
    await w.until(() => w.started.length === 1 && w.told().includes(TEXT.consentRegistered(["delete"])));
    w.buddy.click();
    await w.until(() => w.told().includes(why));
    assert.match(w.prompts()[1], /^老師：舊名單不要刪\n/);
    if (why === TEXT.readMessageFirst) await w.until(() => w.ran().includes(OPEN));
    assert.deepEqual(w.work.done, ["找名單"]);
    assert.ok(!w.ran().includes("Bash"));
  }
});

test("真的連線：掛斷以後組員做完，組長說的結果留到下次通話，新的通話收得到", async (t) => {
  const w = await atWork(t, {
    prompts: [[[startThing("打開講義", "m1", [longWork("講義", 300)], [{ tool: OPEN }])]]],
    ends: [[[{ tool: "mcp__vans__say", input: { kind: "done", text: "講義打開了。", about: 1, member: "m1" } }]]],
  });
  await w.until(() => w.started.length === 1);
  w.buddy.click();
  await w.until(() => w.told().includes(TEXT.resultKept));
  assert.deepEqual(w.work, { done: ["講義"], stopped: [] });
  assert.deepEqual(w.cues, ["result"]);
  assert.equal(waitingOf(await w.callAgain()), `1. 結果：${DONE}`);
  assert.equal(w.lines().filter((m) => m.method === "session/new").length, 1);
});

test("真的連線：開新對話停掉所有組員，正在用的工具中斷，自己不停的組員後面的步驟也不做；新的組長在新的 session", async (t) => {
  const deaf = { ...startThing("查天氣", "m2", [longWork("天氣")], [{ tool: OPEN }]), deaf: true };
  const w = await atWork(t, {
    prompts: [[[startThing("打開講義", "m1", [longWork("講義")], [{ tool: OPEN }]), deaf]], [[startThing("新的事", "n1", [{ tool: "ToolSearch" }])]]],
    ends: [[[say("done", "舊的結果")]], [[say("done", "舊的結果")]], [[say("done", "新的結果", 2)]]],
  });
  await w.until(() => w.started.length === 2);
  await w.buddy.newConversation();
  await w.until(() => w.work.stopped.length === 2);
  assert.deepEqual(w.work.done, []);
  const next = await w.callAgain([...teacherSays(500, ["做新的事"]), ...delegation(2000, "b")]);
  await w.pass(5000);
  await w.until(() => next.said.some((s) => s.text === "結果：新的結果"));
  assert.ok(!w.ran().includes(OPEN));
  assert.deepEqual(next.said.filter((s) => s.text), [{ text: "結果：新的結果", delegation: "b" }]);
  assert.deepEqual(w.cues, []);
  const sessions = w.lines().filter((m) => m.method === "session/prompt").map((m) => m.params.sessionId);
  assert.equal(new Set(sessions).size, 2);
  assert.ok(w.lines().some((m) => m.method === "session/close" && m.params.sessionId === sessions[0]));
});

test("組長的說明：掛斷以後照樣說結果和問題，不重說；新的通話是同一個對話；開新對話由夥伴做", () => {
  for (const part of ["照樣用 say 說結果（done）和問題（question）", "下次通話開始時先念。不用重說", "下一次通話還是同一個對話", "沒有回答以前，不要做那一步", "老師要「開新對話」時，由夥伴自己做"])
    assert.ok(LEAD_RULES.includes(part), part);
});

// ---- 老師的回答被當成回音 ----

/** The teacher answers the 前台 so soon, and with its words, that the echo rule leaves the answer out. The 組長 gets message 2 at 10_500. */
const NO_AS_ECHO = [...frontSays(5000, "要不要寄給小明？"), ...teacherSays(6700, ["不要寄給小明"]), ...delegation(8500, "echo")];
/** Can m1 send the mail? */
async function sends(w: Words, id: string) {
  const { answer } = await wants(w, id, "m1", "mcp__gmail__send_message", {});
  w.buddy.toolGate.ended(id, true);
  w.buddy.toolGate.batchOver([id], "m1");
  return answer;
}
const MAIL_THING = "寄成績單";
const NO_WORDS = /^【第 2 則。派工：前台認為現在有事要做，但是老師沒有新的字】$/;
/** The 組長 started m1, and the teacher had agreed to the mail. */
async function agreedMail(script: Parameters<typeof inCall>[0]) {
  const w = await inCall([...ONE_THING, ...script]);
  await w.to(4000);
  startMember(w, "m1", MAIL_THING);
  assert.equal(await registers(w, "r1", "send"), null);
  assert.equal(await sends(w, "s1"), null);
  return w;
}

test("「不要」被當成回音而有派工：同意過的信不會寄出去，組長知道要再問；老師再說「可以」以後照樣能寄", async () => {
  const w = await agreedMail([...NO_AS_ECHO, ...answer(14_000, "可以寄")]);
  await w.to(11_000);
  assert.deepEqual(w.agent.prompts.slice(1), [`前台：要不要寄給小明？\n${TEXT.messageAbout(2, "dispatch", false, true)}`]);
  assert.equal(await sends(w, "s2"), TEXT.needsConsent(["send"]));
  assert.equal(await registers(w, "r2", "send"), TEXT.cannotRegister(TEXT.maybeEcho));
  await w.to(18_000);
  // The 組長 knows it from message 2, so there is no second notice before the new words.
  assert.equal(w.agent.prompts.length, 3);
  assert.match(w.agent.prompts[2], /^老師：可以寄\n/);
  assert.equal(await registers(w, "r3", "send"), null);
  assert.equal(await sends(w, "s3"), null);
});

test("組長問的問題，回答被當成回音：組長可以再問同一題，別的問題還是要等；沒有回音時不能重問", async () => {
  const ask = (w: Words, about = 1, thing = MAIL_THING) => w.buddy.say({ kind: "question", text: "要不要寄給小明？", about, thing, read: w.agent.prompts.length });
  const waits = TEXT.questionWaits("要不要寄給小明？", 1);
  for (const echo of [true, false]) {
    const w = await inCall([...ONE_THING, ...(echo ? NO_AS_ECHO : delegation(8500, "echo")), ...answer(14_000, "可以寄")]);
    await w.to(4500);
    assert.equal(ask(w), TEXT.questionAsked);
    assert.equal(ask(w), waits);
    await w.to(11_000);
    assert.equal(ask(w, 2, "查天氣"), waits);
    assert.equal(ask(w), echo ? TEXT.questionAsked : waits);
    // Only one time for each echo.
    assert.equal(ask(w), waits);
    await w.to(18_000);
    assert.match(w.agent.prompts[2], /^老師：可以寄\n/);
  }
});

test("組長沒有讀到「可能是回音」那一則：同意照樣不算，Claude Code 好了以後組長會知道", async () => {
  const w = await agreedMail(NO_AS_ECHO);
  const fail = failsLater(w);
  await w.to(11_000);
  assert.equal(await sends(w, "s2"), TEXT.needsConsent(["send"]));
  fail();
  await w.pass();
  assert.equal(w.agent.prompts.at(-1), TEXT.agreedGone(TEXT.maybeEchoLost));
  assert.equal(await registers(w, "r2", "send"), TEXT.cannotRegister(TEXT.maybeEchoLost));
});

test("沒有派工的回音，或沒有回音的派工：以前的同意照樣算；同一個回音只算一次", async () => {
  const echo = await agreedMail(NO_AS_ECHO.filter(({ event }) => event.type !== "delegation"));
  await echo.to(12_000);
  assert.equal(echo.agent.prompts.length, 1);
  assert.equal(await sends(echo, "s2"), null);

  const quiet = await agreedMail(delegation(8500, "b"));
  await quiet.to(12_000);
  assert.match(quiet.agent.prompts[1], NO_WORDS);
  assert.equal(await sends(quiet, "s2"), null);

  const twice = await agreedMail([...NO_AS_ECHO, ...answer(14_000, "可以寄"), ...delegation(20_000, "c")]);
  await twice.to(18_000);
  assert.equal(await registers(twice, "r2", "send"), null);
  await twice.to(23_000);
  assert.equal(twice.agent.prompts.length, 4);
  assert.equal(await sends(twice, "s2"), null);
});

test("回答被當成回音，前面還有講課的話：同意不算了，組長知道要再問，也可以再問同一題", async () => {
  const lecture = [...teacherSays(4600, ["三角形有三個邊"]), ...frontSays(8000, "要不要寄給小明？"), ...teacherSays(9700, ["不要寄給小明"]), ...delegation(11_500, "echo")];
  const w = await agreedMail([...lecture, ...answer(17_000, "可以寄")]);
  await w.to(7500);
  const ask = () => w.buddy.say({ kind: "question", text: "要不要寄給小明？", about: 1, thing: MAIL_THING, read: w.agent.prompts.length });
  assert.ok(ask().startsWith(TEXT.questionAsked));
  await w.to(14_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.match(w.agent.prompts[1], /老師：三角形有三個邊\n/);
  assert.ok(w.agent.prompts[1].endsWith(TEXT.messageAbout(2, "dispatch", true, true)));
  // The lecture is older than the answer, so it is not the new words that the 同意 needs.
  assert.equal(await registers(w, "r2", "send"), TEXT.cannotRegister(TEXT.maybeEcho));
  assert.equal(ask(), TEXT.questionAsked);
  await w.to(21_000);
  assert.equal(await registers(w, "r3", "send"), null);
  assert.equal(await sends(w, "s3"), null);
});

test("問題在等回答時，老師說別的指令，前台的回應又有回音：以前的同意照樣算", async () => {
  const w = await agreedMail([...frontSays(5000, "要不要寄給小明？"), ...teacherSays(7500, ["把音量調小"]), ...frontSays(8400, "好的，我來處理。"), ...teacherSays(8700, ["好的，我來處理。"], { lateMs: 300 }), ...delegation(9000, "b")]);
  assert.equal(w.buddy.say({ kind: "question", text: "要不要寄給小明？", about: 1, thing: "查天氣", member: "m9", read: 1 }).includes(TEXT.questionAsked), true);
  await w.to(14_000);
  assert.match(w.agent.prompts[1], /老師：把音量調小\n/);
  assert.ok(!w.agent.prompts[1].includes(TEXT.maybeEcho));
});

test("回答被當成回音，馬上又說「下一頁」或「掛斷」：信不會寄出去，組長收到通知；換頁和掛斷沒有變慢", async () => {
  for (const words of ["下一頁", "掛斷"]) {
    const script = (echo: boolean) => [...(echo ? [...frontSays(5000, "要不要寄給小明？"), ...teacherSays(6700, ["不要寄給小明"]), ...delegation(8000, "echo")] : []), ...teacherSays(8600, [words]), ...delegation(9400, "own")];
    /** When the 夥伴 did it. */
    const doneAt = async (w: Words) => {
      for (let ms = 8600; ms < 14_000; ms += 100) {
        await w.to(ms);
        if (words === "下一頁" ? w.f.slides.turns.length : w.calls.started[0].endCalls) return ms;
      }
      return Infinity;
    };
    const w = await agreedMail(script(true));
    const plain = await agreedMail(script(false));
    const at = await doneAt(w);
    assert.ok(at < Infinity, words);
    assert.equal(at, await doneAt(plain), words);
    for (const one of [w, plain]) await one.to(14_000);
    assert.equal(await sends(w, "s2"), TEXT.needsConsent(["send"]), words);
    assert.equal(w.agent.prompts.filter((text) => text.includes(TEXT.maybeEcho)).length, 1, words);
    // Without an echo, the same words change nothing.
    assert.equal(await sends(plain, "s2"), null, words);
    assert.equal(plain.agent.prompts.length, 1, words);
  }
});

test("回答被當成回音：組長收到那一則以前，要同意的步驟先等，不會做；字比派工晚很多才到時，到了就取消並通知組長", async () => {
  const early = await agreedMail(NO_AS_ECHO);
  await early.to(9200);
  const step = await wants(early, "s2", "m1", "mcp__gmail__send_message", {});
  assert.equal(early.agent.prompts.length, 1);
  assert.equal("answer" in step, false);
  await early.to(11_000);
  assert.equal(step.answer, TEXT.needsConsent(["send"]));

  const late = await agreedMail([...frontSays(5000, "要不要寄給小明？"), ...teacherSays(6700, ["不要寄給小明"], { lateMs: 2500 }), ...delegation(7600, "echo")]);
  await late.to(12_000);
  assert.equal(late.agent.prompts[1], `前台：要不要寄給小明？\n${TEXT.messageAbout(2, "dispatch", false)}`);
  assert.deepEqual(late.agent.prompts.slice(2), [TEXT.maybeEchoNotice]);
  assert.equal(await sends(late, "s2"), TEXT.needsConsent(["send"]));
});

test("前台的回音以後，老師說平常的指令或「下一頁」，字比派工晚到：以前的同意照樣算", async () => {
  for (const words of ["把音量調小", "下一頁"]) {
    const w = await agreedMail([...frontSays(5000, "水果簡報打開了。"), ...teacherSays(5300, ["水果簡報打開了。"]), ...teacherSays(8500, [words], { lateMs: 900 }), ...delegation(9400, "b")]);
    await w.to(9500);
    const step = await wants(w, "s2", "m1", "mcp__gmail__send_message", {});
    await w.to(14_000);
    assert.equal(step.answer, null, words);
    assert.ok(!w.agent.prompts.some((text) => text.includes(TEXT.maybeEcho)), words);
  }
});

test("掛斷以後才要排隊的事：不說話，也不響；有空位時組長照樣知道可以派了", async () => {
  const w = await hungUp();
  startMember(w, "m2", "查天氣");
  startMember(w, "m3", "寄成績單");
  assert.equal(await w.buddy.toolGate.mayRun("a4", "Agent", "", { description: "印考卷" }), TEXT.membersFull);
  assert.deepEqual(w.said().filter((s) => s.text), []);
  assert.deepEqual(w.cues, []);
  assert.ok(w.buddy.stopMember("m1").endsWith(TEXT.placeFree));
});
