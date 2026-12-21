// 新版（通話）: 待回報 (VC-347). What ends or asks after a 通話 waits for the next one. The test plays the 大腦 with `agent`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import type { CallSetup } from "../core/ports";
import type { TeacherAnswer } from "../core/teacher-question";
import { type CallPage, LiveCalls } from "../main/live-call";
import { delegation, type FakeCall, frontSays, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, flush } from "./fakes";

const asks = (startMs: number, text: string, id: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + text.length * 150 + 500, id)];
const DRAWN = "關於「畫一個三角形」：三角形畫好了。";
const QUIETER = "關於「把音量調小」：音量調小了。";
const QUESTION = "要刪除舊報告嗎？";

/** The 新版 in a 通話 that is connected now. Its 指令 are at work or wait after `pass`. */
async function inCall(script: TimedEvent[] = asks(500, "畫一個三角形", "a")) {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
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
  const ask = (question = QUESTION) => {
    const asked: { answer?: TeacherAnswer } = {};
    void buddy.askTeacher({ question, kind: "confirm" }).then((answer) => (asked.answer = answer));
    return asked;
  };
  const cues = () => f.log.filter((line) => line.startsWith("cue:"));
  buddy.click();
  await pass(1700);
  return { ...f, agent, buddy, pass, callAgain, ask, cues, call: f.calls.started[0] };
}
/** The teacher hung up, and then the 指令 ended with `result`. */
async function doneAfterHangUp(result = "三角形畫好了。") {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.click();
  await t.agent.reply(result);
  return t;
}
/** What the next 通話 starts with. */
const openingOf = ({ setup }: { setup: CallSetup }) => setup.opening ?? "";

// ---- 掛斷以後 ----

test("掛斷後指令繼續做；做完只有一聲提示音和文字，沒有說話，麥克風沒有打開，文字一直在", async () => {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.click();
  assert.equal(t.agent.cancelCalls, 0);
  await t.agent.reply("三角形畫好了。");
  assert.deepEqual(t.log, ["cue:start", "cue:result"]);
  assert.deepEqual({ ...t.view }, { state: "idle", bubble: DRAWN });
  await t.pass(3_600_000);
  assert.equal(t.view.bubble, DRAWN);
  assert.deepEqual(t.call.said, []);
  assert.deepEqual(t.spoken, []);
  assert.equal(t.calls.started.length, 1);
  assert.deepEqual(t.log, ["cue:start", "cue:result"]);
});

test("沒有做成時也一樣：先顯示出錯，之後文字還在", async () => {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.click();
  await t.agent.fail("找不到檔案");
  const bubble = "關於「畫一個三角形」：Claude Code 出錯：找不到檔案";
  assert.deepEqual({ ...t.view }, { state: "error", bubble });
  await t.pass(60_000);
  assert.deepEqual({ ...t.view }, { state: "idle", bubble });
  assert.deepEqual(t.cues(), ["cue:start", "cue:result"]);
  assert.ok(openingOf(await t.callAgain()).endsWith(`1. 沒有做成：${bubble}`));
});

test("問題和結果的提示音不同；第二個問題自己也響一聲", async () => {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.click();
  t.ask();
  t.ask("備份也要刪嗎？");
  await flush();
  assert.deepEqual(t.cues(), ["cue:start", "cue:question"]);
  assert.deepEqual({ ...t.view }, { state: "confirming", bubble: `關於「畫一個三角形」：${QUESTION}` });
  await t.pass(600_100); // no answer in 10 minutes
  assert.deepEqual(t.cues(), ["cue:start", "cue:question", "cue:question"]);
  assert.match(t.view.bubble!, /備份也要刪嗎/);
  await t.pass(600_000);
  await t.agent.reply("沒有刪除。");
  assert.deepEqual(t.cues().slice(3), ["cue:result"]);
  assert.deepEqual(t.spoken, []);
});

test("通話因為斷線、當掉或 20 秒結束時，規則一樣", async () => {
  for (const way of ["lost", "dead", "quiet"]) {
    const t = await inCall();
    await t.pass(4000);
    if (way === "lost") t.call.emit({ type: "ended", problem: "通話中斷了。" });
    if (way === "dead") t.call.emit({ type: "sound", who: "front", on: true }); // so that the 20 秒 rule waits
    if (way === "dead") t.call.failReport = "沒有網路";
    if (way === "dead") await t.pass(50_000);
    if (way === "quiet") await t.pass(20_000);
    assert.equal(t.call.endCalls, 1, way);
    await t.agent.reply("三角形畫好了。");
    await t.pass(10_000);
    assert.deepEqual(t.cues(), ["cue:start", "cue:result"], way);
    assert.equal(t.view.bubble, DRAWN, way);
    assert.ok(openingOf(await t.callAgain()).includes(DRAWN), way);
  }
});

test("說「停」或按「全部停止」停掉的指令，不是待回報", async () => {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.click();
  t.buddy.stopAll!();
  await t.pass(6000);
  assert.equal(t.view.bubble, null);
  assert.deepEqual(t.cues(), ["cue:start"]);
  assert.equal(openingOf(await t.callAgain()), "");
});

// ---- 下次通話 ----

/** 「畫一個三角形」 is done, and 「把音量調小」 asks, both after the hang-up. */
async function resultAndQuestion() {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(3500, "把音量調小", "b"), ...asks(6500, "打開小畫家", "c")]);
  t.reader.answer = async ({ words, question }) => (question !== undefined && words === "可以" ? { kind: "answer" } : { kind: "command", text: words });
  await t.pass(9500);
  t.buddy.click();
  await t.agent.reply("三角形畫好了。");
  const asked = t.ask("要全部靜音嗎？");
  await flush();
  return { ...t, asked };
}
const MUTE = "關於「把音量調小」：要全部靜音嗎？";

test("下次通話先念問題，再念結果；念完的不再念，對話框也收起來", async () => {
  const t = await resultAndQuestion();
  assert.equal(t.view.bubble, `${MUTE}｜另外有 1 件結果等著告訴你`);
  assert.deepEqual(t.cues(), ["cue:start", "cue:result", "cue:question"]);
  // The question is from 800 to 3500, and the result from 4200 to 7100.
  const next = await t.callAgain([...frontSays(800, MUTE), ...frontSays(4200, DRAWN), ...asks(8000, "可以", "d")]);
  assert.ok(openingOf(next).endsWith(`待回報：\n1. 問題：${MUTE}\n2. 結果：${DRAWN}`), openingOf(next));
  assert.equal(t.view.bubble, `通話中 0:00｜${MUTE}`);
  await t.pass(7500);
  assert.deepEqual(next.said, []); // it read both by itself, and the result is not a lost answer
  await t.pass(3500);
  assert.deepEqual(t.asked.answer, { kind: "confirm_reply", text: "可以" });
  // The answer lets the 指令 in the queue start.
  await t.agent.reply("靜音了。");
  assert.equal(t.agent.prompts.at(-1), "打開小畫家");
  await t.pass(1000);
  t.calls.started[1].emit({ type: "words", who: "front", text: "靜音了。", startMs: 11_500, endMs: 12_000 });
  await t.pass(5000);
  t.buddy.click();
  assert.equal(t.view.bubble, "打開小畫家");
  assert.equal(openingOf(await t.callAgain()), "");
});

test("老師不回答，說「停」：排隊的指令也開始做", async () => {
  const t = await resultAndQuestion();
  await t.callAgain([...frontSays(800, MUTE), ...teacherSays(5000, ["停"])]);
  await t.pass(8000);
  assert.deepEqual(t.asked.answer, { kind: "disagree", reason: "cancelled" });
  assert.equal(t.agent.prompts.at(-1), "打開小畫家");
});

test("念到一半掛斷：那件事還在，下次再念一次；前面念完的不再念", async () => {
  for (const cut of [2000, 4300]) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(3500, "把音量調小", "b")]);
    await t.pass(7000);
    t.buddy.click();
    await t.agent.reply("三角形畫好了。");
    await t.agent.reply("音量調小了。");
    assert.equal(t.view.bubble, `${QUIETER}｜另外有 1 件結果等著告訴你`);
    // One flow of words without a break. The first result ends at about 3200.
    const pieces = [...DRAWN, ...QUIETER].map((text, i): TimedEvent => ({ at: 500 + i * 150, event: { type: "words", who: "front", text, startMs: 500 + i * 150, endMs: 650 + i * 150 } }));
    await t.callAgain([{ at: 500, event: { type: "sound", who: "front", on: true } }, ...pieces]);
    await t.pass(cut);
    t.buddy.click();
    assert.ok(t.view.bubble!.startsWith(QUIETER));
    const again = openingOf(await t.callAgain());
    assert.equal(again.includes(DRAWN), cut === 2000, String(cut));
    assert.ok(again.includes(QUIETER), String(cut));
  }
});

test("逐字稿先到，但是聲音還沒有念完就掛斷：不算念完", async () => {
  const t = await doneAfterHangUp();
  await t.callAgain(frontSays(500, DRAWN));
  await t.pass(1500);
  t.buddy.click();
  assert.equal(t.view.bubble, DRAWN);
});

test("兩個很像的結果：只念了第一個時，第二個還在等", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(3500, "畫一個圓形", "b")]);
  await t.pass(7000);
  t.buddy.click();
  await t.agent.reply("三角形畫好了。");
  await t.agent.reply("圓形畫好了。");
  await t.callAgain(frontSays(500, DRAWN));
  await t.pass(4000);
  t.buddy.click();
  assert.equal(t.view.bubble, "關於「畫一個圓形」：圓形畫好了。");
});

test("前台接通後沒有自己念：夥伴再請它念一次，先問題再結果，一次一件", async () => {
  const t = await resultAndQuestion();
  const next = await t.callAgain([...frontSays(4000, MUTE), ...frontSays(11_000, DRAWN)]);
  await t.pass(2500);
  assert.deepEqual(next.said, []);
  await t.pass(1000);
  assert.deepEqual(next.said, [{ text: `問題：${MUTE}` }]);
  await t.pass(7000);
  assert.deepEqual(next.said.slice(1), [{ text: `結果：${DRAWN}` }]);
  await t.pass(8000);
  assert.equal(next.said.length, 2);
  t.buddy.click();
  assert.equal(openingOf(await t.callAgain()).includes(DRAWN), false);
});

test("前台一直沒有念：每件只再請它一次，掛斷以後還是待回報", async () => {
  const t = await doneAfterHangUp();
  const next = await t.callAgain();
  await t.pass(20_100);
  assert.deepEqual(next.said, [{ text: `結果：${DRAWN}` }]);
  assert.equal(next.endCalls, 1);
  assert.equal(t.view.bubble, DRAWN);
});

test("老師叫前台停：這次通話不再念，下次再念", async () => {
  const t = await doneAfterHangUp();
  const next = await t.callAgain([...frontSays(500, "關於畫一個"), ...teacherSays(1300, ["停"])]);
  await t.pass(12_000);
  assert.deepEqual(next.said, []);
  t.buddy.click();
  assert.equal(t.view.bubble, DRAWN);
});

// ---- 通話中的結果 ----

test("通話中的結果，前台念完以前就掛斷，或沒有說到結果的字：變成待回報；念完的不是", async () => {
  for (const [script, waits] of [[[], true], [frontSays(5000, "三角形畫好了。"), false], [frontSays(5000, "三角形已經畫好了。"), false], [frontSays(5000, "好了，你要的圖已經在畫面上。"), true], [frontSays(5000, "好。"), true]] as const) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...script]);
    await t.pass(4000);
    await t.agent.reply("三角形畫好了。");
    await t.pass(5000);
    t.buddy.click();
    assert.equal(t.view.bubble, waits ? DRAWN : null);
    assert.deepEqual(t.cues(), waits ? ["cue:start", "cue:result"] : ["cue:start"]);
    assert.equal(openingOf(await t.callAgain()).includes(DRAWN), waits);
  }
});

const LONG = "我找到三個檔案，都在桌面的報告資料夾，最新的是五月的成績，另外兩個是去年的舊檔，要不要打開由你決定。";
/** A result comes 4000 after the 通話 connected, then `script` goes on, and the teacher hangs up `afterMs` later. Does it come back? */
async function comesBack(result: string, script: TimedEvent[], afterMs = 12_000) {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...script]);
  await t.pass(4000);
  await t.agent.reply(result);
  await t.pass(afterMs);
  if (t.call.endCalls === 0) t.buddy.click();
  return openingOf(await t.callAgain()).includes(result);
}

test("長的結果只念到一半：還是待回報，不管老師說「先這樣」、按掉或過了很久才掛斷", async () => {
  const half = LONG.slice(0, 16);
  assert.equal(await comesBack(LONG, [...frontSays(5000, half), ...teacherSays(7300, ["先這樣"])]), true);
  assert.equal(await comesBack(LONG, frontSays(5000, half), 3600), true);
  assert.equal(await comesBack(LONG, frontSays(5000, `好了，${half}`)), true);
  assert.equal(await comesBack(LONG, frontSays(5000, LONG.slice(0, -6))), true, "only the end is missing");
});

test("長的結果念完了，再說「先這樣」：不再念", async () => {
  assert.equal(await comesBack(LONG, [...frontSays(5000, LONG), ...teacherSays(6000 + LONG.length * 150, ["先這樣"])]), false);
});

test("前台說的是別的事：不算說過結果", async () => {
  assert.equal(await comesBack("三角形畫好了。", frontSays(5000, "好的，我來處理。")), true);
  // It belongs to a newer 派工.
  assert.equal(await comesBack("三角形畫好了。", [...asks(5000, "把音量調小", "b"), ...frontSays(7500, "沒問題，音量這件事交給大腦。")]), true);
});

/** The 前台 says the same `script` in each 通話. In how many of the next 4 通話 does the result wait at the start, and how often does it ring? */
async function timesBack(result: string, script: (startMs: number) => TimedEvent[]) {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...script(5000)]);
  await t.pass(4000);
  await t.agent.reply(result);
  await t.pass(14_000);
  let back = 0;
  for (let i = 0; i < 4; i++) {
    t.buddy.click();
    if (openingOf(await t.callAgain(script(500))).includes(result)) back++;
    await t.pass(14_000);
  }
  return { back, rings: t.cues().filter((c) => c === "cue:result").length };
}

test("前台用結果裡的話說了短的結果：只再念一次，之後不再回來，也不再響", async () => {
  assert.deepEqual(await timesBack(LONG, (at) => frontSays(at, "我找到三個檔案，最新的是五月的成績。")), { back: 1, rings: 1 });
});

test("前台說的話裡沒有結果：結果一直留著", async () => {
  for (const said of ["不好意思，請再說一次。", "我在聽，請說。", "好的，我來處理。", "好的，沒問題。"])
    assert.deepEqual(await timesBack("三角形畫好了。", (at) => frontSays(at, said)), { back: 4, rings: 4 }, said);
});

test("每次都念到一半就被老師打斷：結果一直留著", async () => {
  const said = LONG.slice(0, 16); // 2400 long
  assert.deepEqual(await timesBack(LONG, (at) => [...frontSays(at, said), ...teacherSays(at + 1800, ["等一下"])]), { back: 4, rings: 4 });
});

test("念到最後幾個字以前被打斷：後面的「好，聽你的。」不算念完", async () => {
  const cut = LONG.slice(0, -6);
  const endMs = 5000 + cut.length * 150;
  assert.equal(await comesBack(LONG, [...frontSays(5000, cut), ...teacherSays(endMs - 300, ["等一下"]), ...frontSays(endMs + 1500, "好，聽你的。")], 14_000), true);
});

test("聽寫時通話斷了，問題又被「全部停止」取消：放開以後不響", async () => {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.wakeKeyDown();
  await t.pass(1000);
  t.ask();
  await t.pass(500);
  t.call.emit({ type: "ended", problem: "通話中斷了。" });
  t.buddy.stopAll!();
  await t.pass(500);
  t.buddy.wakeKeyUp();
  await t.buddy.recorded({ data: new Uint8Array(8000), mime: "audio/webm" });
  await t.pass(5000);
  assert.equal(t.cues().some((c) => c === "cue:question" || c === "cue:result"), false);
});

test("老師只回一聲「好」或「嗯」：不算打斷，也不會把一次念的分成兩次", async () => {
  for (const yes of ["好", "嗯"]) {
    const short = "我找到三個檔案，最新的是五月的成績。";
    assert.deepEqual(await timesBack(LONG, (at) => [...frontSays(at, short), ...teacherSays(at + short.length * 150 + 400, [yes])]), { back: 1, rings: 1 }, yes);
    const [first, rest] = [LONG.slice(0, 20), LONG.slice(20)];
    const restMs = 5000 + first.length * 150 + 1200;
    assert.equal(await comesBack(LONG, [...frontSays(5000, first), ...teacherSays(restMs - 900, [yes]), ...frontSays(restMs, rest)], 14_000), false, yes);
  }
});

// ---- 掛斷時還沒聽到的事 (VC-334) ----

test("結果還沒有念就掛斷：只響一聲結果的提示音；念完的不響", async () => {
  for (const [script, rings] of [[[], true], [frontSays(5000, "三角形畫好了。"), false]] as const) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...script]);
    await t.pass(4000);
    await t.agent.reply("三角形畫好了。");
    await t.pass(5000);
    assert.deepEqual(t.cues(), ["cue:start"]);
    t.buddy.click();
    await t.pass(10_000);
    assert.deepEqual(t.cues(), rings ? ["cue:start", "cue:result"] : ["cue:start"]);
  }
});

test("問題還沒有念完就掛斷：響一聲問題的提示音；老師聽過的問題不響", async () => {
  const read = frontSays(5000, `關於畫一個三角形，${QUESTION}`); // 5000 to 7700
  for (const [script, hangUpMs, rings] of [[[], 5000, true], [read, 2000, true], [read, 5000, false]] as const) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...script]);
    await t.pass(4000);
    t.ask();
    await t.pass(hangUpMs);
    t.buddy.click();
    await t.pass(10_000);
    assert.deepEqual(t.cues(), rings ? ["cue:start", "cue:question"] : ["cue:start"], String(hangUpMs));
    assert.equal(t.view.state, "confirming");
  }
});

test("問題和結果都還沒有念：只響一聲，是問題的提示音；問題聽過了，就響結果的", async () => {
  for (const heard of [false, true]) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(3500, "把音量調小", "b"), ...(heard ? frontSays(8500, "關於把音量調小，要全部靜音嗎？") : [])]);
    await t.pass(7000);
    await t.agent.reply("三角形畫好了。");
    await t.pass(1000);
    t.ask("要全部靜音嗎？");
    await t.pass(4000);
    t.buddy.click();
    await t.pass(5000);
    assert.deepEqual(t.cues(), ["cue:start", heard ? "cue:result" : "cue:question"]);
  }
});

test("通話出錯結束，或老師正在聽寫時結束：也只響一聲，聽寫時等貼上文字以後", async () => {
  for (const dictating of [false, true]) {
    const t = await inCall();
    await t.pass(4000);
    await t.agent.reply("三角形畫好了。");
    await t.pass(1000);
    if (dictating) t.buddy.wakeKeyDown();
    await t.pass(1000);
    t.call.emit({ type: "ended", problem: "通話中斷了。" });
    if (dictating) {
      await t.pass(1000);
      assert.equal(t.cues().includes("cue:result"), false);
      t.buddy.wakeKeyUp();
      await t.buddy.recorded({ data: new Uint8Array(8000), mime: "audio/webm" });
    }
    await t.pass(10_000);
    // The 聽寫 has its own two sounds.
    assert.deepEqual(t.cues(), ["cue:start", ...(dictating ? ["cue:start", "cue:stop"] : []), "cue:result"]);
    assert.equal(t.view.bubble, DRAWN);
  }
});

test("下次通話還是沒有念到就掛斷：再響一聲。開新對話時不響", async () => {
  const t = await doneAfterHangUp();
  await t.callAgain();
  t.buddy.click();
  assert.deepEqual(t.cues(), ["cue:start", "cue:result", "cue:start", "cue:result"]);

  const fresh = await inCall();
  await fresh.pass(4000);
  fresh.ask();
  await flush();
  await fresh.buddy.newConversation();
  await fresh.pass(6000);
  assert.deepEqual(fresh.cues(), ["cue:start"]);
});

// ---- 正在接通和聽寫 ----

test("正在接通時來的結果：不響；接通後請前台說。沒有接通就取消時，這時才響", async () => {
  for (const cancel of [false, true]) {
    const t = await inCall();
    await t.pass(4000);
    t.buddy.click();
    t.calls.plan = { connectMs: 1700 };
    t.buddy.click();
    await t.agent.reply("三角形畫好了。");
    assert.deepEqual(t.cues(), ["cue:start"]);
    assert.equal(t.view.state, "connecting");
    if (cancel) t.buddy.click();
    else await t.pass(5000);
    assert.deepEqual(t.cues(), cancel ? ["cue:start", "cue:result"] : ["cue:start", "cue:start"]);
    assert.deepEqual(t.calls.started[1].said, cancel ? [] : [{ text: `結果：${DRAWN}` }]);
  }
});

test("聽寫時來的結果：貼上文字以後才響", async () => {
  const t = await inCall();
  await t.pass(4000);
  t.buddy.click();
  t.buddy.wakeKeyDown();
  await t.pass(1000);
  await t.agent.reply("三角形畫好了。");
  assert.equal(t.cues().includes("cue:result"), false);
  t.buddy.wakeKeyUp();
  await t.buddy.recorded({ data: new Uint8Array(8000), mime: "audio/webm" });
  await t.pass(100);
  assert.equal(t.cues().at(-1), "cue:result");
});

// ---- 開新對話 ----

test("開新對話會清掉待回報、問題和對話框", async () => {
  const t = await resultAndQuestion();
  await t.buddy.newConversation();
  await t.pass(5100);
  assert.deepEqual({ ...t.view }, { state: "idle", bubble: null });
  assert.equal(openingOf(await t.callAgain()), "");

  // Also during a 通話 that read nothing yet.
  const other = await doneAfterHangUp();
  const next = await other.callAgain();
  await other.buddy.newConversation();
  await other.pass(6000);
  assert.deepEqual(next.said, []);
  assert.equal(other.view.bubble, null);
  assert.equal(openingOf(await other.callAgain()), "");
});

// ---- 上限和真的通話程式 ----

test("很多又很長的待回報：和對話一起不超過上限，多的一件一件念", async () => {
  const t = await inCall(Array.from({ length: 12 }, (_, i) => asks(500 + i * 3000, `畫一個${i}號三角形`, `w${i}`)).flat());
  for (let i = 0; i < 40; i++) {
    t.call.emit({ type: "words", who: "front", text: "水果蔬菜".repeat(60), startMs: i * 1000 - 100_000, endMs: i * 1000 - 99_900 });
    await t.pass(1000);
  }
  t.buddy.click();
  for (let i = 0; i < 12; i++) await t.agent.reply("長".repeat(1000));
  const next = await t.callAgain();
  const { opening, history } = next.setup;
  assert.equal(opening!.match(/結果：/g)!.length, 10);
  assert.ok(history!.length > 2 && history!.length < 128);
  const all = history!.map((h) => h.text).join("") + opening;
  assert.ok([...all].reduce((sum, c) => sum + (c.charCodeAt(0) < 128 ? 0.3 : 1.2), 0) <= 8192);
  await t.pass(15_000);
  assert.ok(next.said.length >= 3);
  for (const { text } of next.said) assert.ok([...text].length <= 400);
});

test("真的通話程式把待回報放在 `input` 的最後一則，角色是 router 接受的 user", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ data: [{ id: "live-model" }], call_id: "call-1", sdp: "answer" }));
  }) as typeof globalThis.fetch;
  const page: CallPage = { open: async () => "offer", answer: async () => {}, send: () => {}, hear: () => {}, silence: () => {}, close: () => {} };
  const { clock } = makeCallFakes();
  const calls = new LiveCalls({ baseUrl: "https://router.test", apiKey: () => "k", fetch, clock, log: () => {}, newPage: () => page, voice: () => "bailin" });
  t.after(() => calls.endAll());
  calls.start(() => {}, { instructions: "只回應老師。", history: [{ who: "front", text: "好。" }], opening: "待回報：1. 結果" });
  for (let i = 0; i < 20; i++) await flush();
  assert.deepEqual(bodies[0].input, [
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "好。" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "待回報：1. 結果" }] },
  ]);
});

test("前台的指示：有待回報時先開口，照原文念", async () => {
  assert.match((await inCall()).call.setup.instructions, /有「待回報：」時，通話一接通你就先開口.*照原文念完/);
});
