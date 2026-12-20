// 新版（通話）: the 喚醒鍵 and the 耳機鍵 tell a 通話 from a 聽寫 (VC-341, ADR 0009).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import { CallBuddy } from "../core/call-buddy";
import { delegation, frontSays, makeCallFakes, MESSY, teacherSays, type TimedEvent } from "./fake-call";
import { audio, FakeAgent, flush } from "./fakes";

type Options = Parameters<typeof makeCallFakes>[0];

/** The 新版 at rest. */
function atRest(opts: Options = {}) {
  const f = makeCallFakes({ transcript: "今天教三角形。", ...opts });
  const buddy = new CallBuddy(f.ports);
  return {
    ...f,
    buddy,
    /** Hold the 喚醒鍵 for `ms`, then release it. The audio did not come yet. */
    hold(ms: number) {
      buddy.wakeKeyDown();
      f.clock.advance(ms);
      buddy.wakeKeyUp();
    },
  };
}
/** The 新版 in a 通話 that connected now. */
function inCall(opts: Options = {}) {
  const f = atRest(opts);
  f.buddy.click();
  f.clock.advance(1700);
  f.log.length = 0;
  return { ...f, call: f.calls.started[0] };
}

// ---- 喚醒鍵 ----

test("按一下喚醒鍵：開始通話，錄音丟掉；再按一下：結束通話", async () => {
  const { buddy, clock, view, log, calls, hold, transcribeCalls, pasted } = atRest();
  hold(150);
  assert.equal(view.state, "connecting");
  // No sound yet: the teacher must not think that somebody hears.
  assert.deepEqual(log, ["recorder:start", "recorder:stop"]);
  await buddy.recorded(audio());
  clock.advance(1700);
  assert.equal(view.state, "in-call");
  hold(150);
  await buddy.recorded(audio());
  assert.equal(view.state, "idle");
  assert.deepEqual(calls.started.map((c) => c.endCalls), [1]);
  assert.deepEqual(log, ["recorder:start", "recorder:stop", "cue:start", "recorder:start", "recorder:stop"]);
  assert.deepEqual([transcribeCalls.length, pasted.length], [0, 0]);
});

test("接通以前再按一下喚醒鍵就取消", () => {
  const { clock, view, calls, hold } = atRest();
  hold(100);
  clock.advance(500);
  hold(100);
  assert.equal(view.state, "idle");
  assert.deepEqual(calls.started.map((c) => c.endCalls), [1]);
});

test("0.4 秒的兩邊：400 ms 是按一下，401 ms 是聽寫", async () => {
  const tap = atRest();
  tap.hold(400);
  assert.equal(tap.view.state, "connecting");
  assert.equal(tap.calls.started.length, 1);
  const held = atRest();
  held.hold(401);
  assert.equal(held.view.state, "processing");
  assert.equal(held.calls.started.length, 0);
});

test("按住說話是聽寫：按下就開始錄音，所以不漏掉開頭；不需要呼叫詞", async () => {
  const { buddy, clock, view, log, calls, transcribeCalls, pasted, agent } = atRest({ transcript: "夥伴，打開 LINE" });
  buddy.wakeKeyDown();
  assert.deepEqual(log, ["recorder:start"]);
  clock.advance(401);
  assert.equal(view.state, "listening");
  assert.deepEqual(log, ["recorder:start", "cue:start"]);
  for (let i = 0; i < 10; i++) buddy.wakeKeyDown(); // Windows repeats a held key
  clock.advance(2000);
  buddy.speechEnded(); // 按住說話 ends only on the release
  assert.equal(view.state, "listening");
  buddy.wakeKeyUp();
  assert.equal(view.state, "processing");
  assert.deepEqual(log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
  await buddy.recorded(audio());
  assert.equal(view.state, "idle");
  assert.deepEqual(pasted, ["夥伴，打開 LINE"]);
  assert.equal(transcribeCalls[0].fromRest, true);
  assert.doesNotMatch(transcribeCalls[0].prompt, /夥伴/);
  assert.deepEqual([calls.started.length, agent.prompts.length, buddy.history().length], [0, 0, 0]);
});

test("麥克風慢慢才打開：打開後才播提示音", () => {
  const { buddy, clock, log, microphone } = atRest({ slowMicrophone: true });
  buddy.wakeKeyDown();
  clock.advance(900);
  assert.deepEqual(log, ["recorder:start"]);
  microphone.ready();
  assert.deepEqual(log, ["recorder:start", "cue:start"]);
});

test("麥克風打不開：按一下照樣開始通話；按住就顯示聽取失敗，然後回到待命", async () => {
  const tap = atRest({ slowMicrophone: true });
  tap.buddy.wakeKeyDown();
  tap.microphone.failed();
  assert.equal(tap.view.state, "idle");
  tap.clock.advance(100);
  tap.buddy.wakeKeyUp();
  assert.equal(tap.view.state, "connecting");

  const { buddy, clock, view, microphone, logLines, pasted } = atRest({ slowMicrophone: true });
  buddy.wakeKeyDown();
  microphone.failed();
  clock.advance(1000);
  await buddy.recorded(audio(0));
  assert.equal(view.state, "listening-failed");
  clock.advance(1500);
  assert.equal(view.state, "idle");
  buddy.wakeKeyUp();
  assert.equal(view.state, "idle");
  assert.deepEqual(pasted, []);
  assert.deepEqual(logLines, ["listening failed: microphone failed"]);
});

test("連續按：丟掉的錄音晚到，不會變成下一次聽寫", async () => {
  const { buddy, hold, transcribeCalls, pasted } = atRest();
  hold(100); // start a 通話
  hold(100); // end it
  hold(2000);
  await buddy.recorded(audio(5001));
  await buddy.recorded(audio(5002));
  assert.equal(transcribeCalls.length, 0);
  await buddy.recorded(audio(5003));
  assert.deepEqual(transcribeCalls.map((c) => c.audio.byteLength), [5003]);
  assert.equal(pasted.length, 1);
});

test("前一次聽寫還在轉文字時，可以再聽寫；照順序貼上", async () => {
  const f = atRest();
  const answers: ((text: string) => void)[] = [];
  f.ports.transcriber.transcribe = () => new Promise((resolve) => answers.push(resolve));
  f.hold(1000);
  const first = f.buddy.recorded(audio());
  await flush();
  f.hold(1000);
  const second = f.buddy.recorded(audio());
  await flush();
  assert.equal(f.buddy.dictating, true);
  answers[0]("第一句");
  await first;
  assert.equal(f.buddy.dictating, true);
  await flush();
  answers[1]("第二句");
  await second;
  assert.deepEqual(f.pasted, ["第一句", "第二句"]);
  assert.equal(f.buddy.dictating, false);
});

// ---- 耳機鍵和夥伴圖案 ----

test("按兩下耳機鍵：開始聽寫，說完自動結束", async () => {
  const { buddy, clock, view, log, calls, pasted } = atRest();
  buddy.dictate();
  assert.equal(view.state, "listening");
  assert.deepEqual(log, ["recorder:start", "cue:start"]);
  clock.advance(3000);
  buddy.speechEnded();
  assert.equal(view.state, "processing");
  await buddy.recorded(audio());
  assert.deepEqual(pasted, ["今天教三角形。"]);
  assert.equal(view.state, "idle");
  assert.equal(calls.started.length, 0);
});

test("耳機鍵的聽寫在吵的地方不會自己結束：再按一下就結束聽寫，不開始通話", async () => {
  for (const press of ["click", "wake key"]) {
    const { buddy, clock, view, calls, hold, pasted } = atRest();
    buddy.dictate();
    clock.advance(3000);
    if (press === "click") buddy.click();
    else hold(100);
    assert.equal(view.state, "processing", press);
    await buddy.recorded(audio());
    assert.equal(pasted.length, 1, press);
    assert.equal(calls.started.length, 0, press);
  }
});

test("點夥伴圖案是通話，不錄音", () => {
  const { buddy, log, calls } = atRest();
  buddy.click();
  assert.equal(calls.started.length, 1);
  assert.deepEqual(log, []);
});

test("舊版沒有按兩下的動作", () => {
  assert.equal(createBuddy(false, makeCallFakes().ports).dictate, undefined);
  assert.equal(typeof createBuddy(true, makeCallFakes().ports).dictate, "function");
});

// ---- 結果、翻譯和結尾口令 ----

test("結尾口令：送出、換行、清掉；改過的說法從下一次聽寫開始用", async () => {
  for (const [said, text, end] of [
    ["今天交作業，送出。", ["今天交作業"], ["enter"]],
    ["第一行，換行", ["第一行"], ["shift+enter"]],
    ["我說錯了，清掉", [], []],
    ["作業已經送出", ["作業已經送出"], [null]],
  ] as const) {
    const { buddy, hold, pasted, pasteEnds, view } = atRest({ transcript: said });
    hold(1000);
    await buddy.recorded(audio());
    assert.deepEqual(pasted, text, said);
    assert.deepEqual(pasteEnds, end, said);
    assert.equal(view.state, "idle", said);
  }
  const { buddy, hold, pasted, pasteEnds } = atRest({ transcript: "今天交作業，發射" });
  buddy.heardWordsChanged({ callWords: ["夥伴"], endPhrases: { send: ["發射"], newLine: [], clear: [] } });
  hold(1000);
  await buddy.recorded(audio());
  assert.deepEqual([pasted, pasteEnds], [["今天交作業"], ["enter"]]);
});

test("不是夥伴語言時先翻譯；聽寫中改語言，從下一次開始", async () => {
  const { buddy, clock, pasted, transcribeCalls } = atRest({ translation: "Today we learn triangles." });
  buddy.languageChanged("en");
  buddy.wakeKeyDown();
  clock.advance(1000);
  buddy.languageChanged("zh-TW");
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.equal(transcribeCalls[0].language, "en");
  assert.deepEqual(pasted, ["Today we learn triangles."]);
});

test("翻譯失敗：貼上原文，用對話框說明，不用電腦語音；通話中說明完就回到通話時間", async () => {
  const { buddy, clock, view, hold, pasted, spoken } = inCall({ failTranslate: "timeout" });
  buddy.languageChanged("en");
  hold(1000);
  await buddy.recorded(audio());
  assert.deepEqual(pasted, ["今天教三角形。"]);
  assert.equal(view.state, "in-call");
  assert.equal(view.bubble, "翻譯失敗，已貼上原文");
  clock.advance(5000);
  assert.equal(view.bubble, "通話中 0:06");
  assert.deepEqual(spoken, []);
});

// ---- 通話中的聽寫 ----

test("通話中按住喚醒鍵：一按下前台就聽不到；貼上文字以後才聽得到，通話繼續", async () => {
  const { buddy, clock, view, call, ports } = inCall();
  const heardAtPaste: boolean[] = [];
  ports.paste.paste = async () => void heardAtPaste.push(call.hearing);
  buddy.wakeKeyDown();
  assert.equal(call.hearing, false);
  assert.equal(buddy.dictating, true);
  clock.advance(3000);
  assert.equal(view.state, "listening");
  assert.equal(view.bubble, "通話中 0:03");
  buddy.wakeKeyUp();
  assert.equal(call.hearing, false);
  await buddy.recorded(audio());
  assert.deepEqual(heardAtPaste, [false]);
  assert.equal(call.hearing, true);
  assert.equal(buddy.dictating, false);
  assert.equal(view.state, "in-call");
  assert.equal(call.endCalls, 0);
});

test("聽寫失敗時，聲音也會恢復，通話繼續", async () => {
  for (const [name, opts, recording] of [
    ["transcription", { failTranscribe: "router 500" }, audio()],
    ["paste", { failPaste: "no window" }, audio()],
    ["no words", { transcript: "" }, audio()],
    ["no sound", {}, audio(100)],
  ] as [string, Options, ReturnType<typeof audio>][]) {
    const { buddy, clock, view, call, hold } = inCall(opts);
    hold(1000);
    await buddy.recorded(recording);
    assert.equal(call.hearing, true, name);
    assert.equal(view.state, "listening-failed", name);
    clock.advance(1500);
    assert.equal(view.state, "in-call", name);
    assert.equal(call.endCalls, 0, name);
  }
});

test("通話中聽寫 60 秒，通話沒有結束；放開後再過 20 秒沒有動作才結束", async () => {
  const { buddy, clock, view, call } = inCall();
  clock.advance(15_000);
  buddy.wakeKeyDown();
  for (let i = 0; i < 4; i++) {
    clock.advance(15_000);
    await flush(); // the router answers the report
  }
  assert.equal(view.state, "processing"); // the limit of one 聽寫
  buddy.wakeKeyUp();
  assert.equal(call.endCalls, 0);
  await buddy.recorded(audio());
  clock.advance(19_999);
  assert.equal(view.state, "in-call");
  clock.advance(1);
  assert.equal(call.endCalls, 1);
  assert.equal(view.state, "idle");
});

test("20 秒從放開算起；聽寫失敗的樣子結束時不重新算", async () => {
  const { buddy, clock, call, hold } = inCall({ failPaste: "no window" });
  hold(5000);
  clock.advance(3000); // the transcription takes 3 seconds
  await buddy.recorded(audio());
  clock.advance(16_999);
  assert.equal(call.endCalls, 0);
  clock.advance(1);
  assert.equal(call.endCalls, 1);
});

test("接通以前就按住：接通後前台還是聽不到，聽寫完才聽得到", async () => {
  const { buddy, clock, view, calls } = atRest();
  buddy.click();
  clock.advance(1000);
  buddy.wakeKeyDown();
  clock.advance(5000);
  const [call] = calls.started;
  assert.equal(call.hearing, false);
  assert.equal(view.state, "listening");
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.equal(call.hearing, true);
  assert.equal(view.state, "in-call");
});

test("聽寫還沒貼上就開始通話：貼上以後前台才聽得到", async () => {
  const { buddy, calls, hold } = atRest();
  hold(1000);
  hold(100);
  const [call] = calls.started;
  assert.equal(call.hearing, false);
  await buddy.recorded(audio());
  assert.equal(call.hearing, true);
});

test("聽寫中通話結束：說明原因，聽寫照樣貼上", async () => {
  const { buddy, clock, view, call, pasted } = inCall();
  buddy.wakeKeyDown();
  clock.advance(1000);
  call.emit({ type: "ended", problem: "通話中斷了。" });
  assert.equal(view.state, "listening");
  assert.equal(view.bubble, "通話中斷了。");
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.equal(pasted.length, 1);
  assert.equal(view.state, "error");
  clock.advance(8000);
  assert.equal(view.state, "idle");
  assert.equal(view.bubble, null);
});

test("派工以後可以聽寫", async () => {
  const { buddy, clock, call, hold, pasted } = inCall({ call: { script: delegation(1000) } });
  clock.advance(2000);
  hold(3000);
  await buddy.recorded(audio());
  assert.equal(pasted.length, 1);
  assert.equal(call.endCalls, 0);
});

test("大腦做指令時可以聽寫：聽寫貼上，指令繼續，結果照樣告訴老師", async () => {
  const agent = new FakeAgent();
  const { buddy, clock, view, call, pasted } = inCall({ agent, call: { script: MESSY.blanksAndPieces } });
  void buddy.start();
  await flush();
  await agent.ready();
  for (let i = 0; i < 50; i++) {
    clock.advance(100);
    await flush();
  }
  assert.deepEqual(agent.prompts, ["夥伴，幫我打開水果簡報"]);

  buddy.wakeKeyDown();
  clock.advance(1000);
  agent.narrate("正在打開水果簡報。");
  assert.equal(view.state, "listening");
  assert.equal(view.bubble, "通話中 0:06｜正在打開水果簡報。");
  clock.advance(29_000); // longer than the 20 秒 rule
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.deepEqual(pasted, ["今天教三角形。"]);
  assert.equal(view.state, "in-call");
  assert.deepEqual([call.hearing, call.endCalls, agent.cancelCalls, agent.prompts.length], [true, 0, 0, 1]);

  // The result can also come during a 聽寫: the bubble shows it, and the look stays 聽取中.
  buddy.wakeKeyDown();
  clock.advance(1000);
  await agent.reply("水果簡報打開了。");
  assert.equal(view.state, "listening");
  assert.equal(view.bubble, "通話中 0:36｜水果簡報打開了。");
  assert.deepEqual(call.said, [{ text: "還在做：正在打開水果簡報。", delegation: "work-3400" }]);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.deepEqual(call.said.slice(1), [{ text: "結果：水果簡報打開了。", delegation: "work-3400" }]);
  assert.equal(pasted.length, 2);
  assert.equal(buddy.history()[0].result, "水果簡報打開了。");
  clock.advance(19_999);
  assert.equal(call.endCalls, 0);
  clock.advance(1);
  assert.equal(call.endCalls, 1);
});

// ---- 聽寫時夥伴不說話 ----

const asks = (startMs: number, text: string, id: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + text.length * 150 + 500, id)];
const WORK = asks(500, "打開水果簡報", "a");
const QUESTION = "要刪除舊報告嗎？";
const ASKED = `問題：關於「打開水果簡報」：${QUESTION}`;
const RESULT = "結果：水果簡報打開了。";

/** A 指令 is at work in a 通話, 4 seconds after it connected. */
async function atWork(script: TimedEvent[] = [], opts: Options = {}) {
  const agent = new FakeAgent();
  const f = inCall({ ...opts, agent, call: { script: [...WORK, ...script] } });
  void f.buddy.start();
  await flush();
  await agent.ready();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  await pass(4000);
  assert.deepEqual(agent.prompts, ["打開水果簡報"]);
  const release = async () => {
    f.buddy.wakeKeyUp();
    await f.buddy.recorded(audio());
  };
  const texts = () => f.call.said.map((s) => s.text);
  return { ...f, agent, pass, release, texts };
}

test("聽寫時前台不說話；貼上以後說最新的旁白，再說別的", async () => {
  for (const key of ["wake key", "earphone key"]) {
    const t = await atWork(asks(2500, "把音量調小", "b"));
    if (key === "wake key") t.buddy.wakeKeyDown();
    else t.buddy.dictate();
    t.agent.narrate("正在找簡報。");
    t.agent.narrate("正在打開簡報。");
    await t.pass(2000); // the second 指令 waits in the queue
    assert.deepEqual(t.texts(), [], key);
    if (key === "wake key") t.buddy.wakeKeyUp();
    else t.buddy.speechEnded();
    await t.pass(500);
    assert.deepEqual(t.texts(), [], key); // the text is not pasted yet
    await t.buddy.recorded(audio());
    assert.deepEqual(t.call.said, [
      { text: "還在做：正在打開簡報。", delegation: "a" },
      { text: "排隊：這件事在等前面那件事做完，前面還有 1 件。", delegation: "b" },
    ], key);
  }
});

test("聽寫時做完：只說結果，不說過時的旁白和排隊", async () => {
  const t = await atWork(asks(2500, "把音量調小", "b"));
  t.buddy.wakeKeyDown();
  t.agent.narrate("正在打開簡報。");
  await t.pass(2000);
  await t.agent.reply("水果簡報打開了。");
  assert.deepEqual(t.agent.prompts.length, 2); // the second one works now
  await t.release();
  assert.deepEqual(t.texts(), [RESULT]);
});

test("聽寫時用選單全部停止：放開後說停在哪裡，不說排隊", async () => {
  const t = await atWork(asks(2500, "把音量調小", "b"));
  t.buddy.wakeKeyDown();
  await t.pass(2000);
  t.buddy.stopAll();
  await flush();
  await t.release();
  assert.deepEqual(t.call.said, [{ text: "", delegation: "b" }, { text: "停掉了：已經停下來了。還沒有做任何一步。排隊的 1 件也不做了。", delegation: "a" }]);
});

test("聽寫時沒聽清楚老師前一句話：放開後才請老師再說；通話先結束時用對話框說", async () => {
  for (const hangUp of [false, true]) {
    const t = await atWork(delegation(7000, "b"));
    t.buddy.wakeKeyDown();
    await t.pass(5500);
    assert.deepEqual(t.texts(), []);
    if (hangUp) t.buddy.click();
    await t.release();
    if (hangUp) assert.equal(t.view.bubble, "我沒有聽清楚，請再說一次。");
    else assert.deepEqual(t.texts(), ["我沒有聽清楚，請再說一次。"]);
  }
});

test("聽寫時來的問題：放開後才問，念完以前的「好」不是回答", async () => {
  const t = await atWork([...asks(4500, "好", "early"), ...asks(13_000, "好", "late"), ...frontSays(8000, `關於打開水果簡報，${QUESTION}`)]);
  t.buddy.wakeKeyDown();
  let answer: unknown;
  t.reader.answer = async () => ({ kind: "answer" });
  void t.buddy.askTeacher({ question: QUESTION, kind: "confirm" }).then((a) => (answer = a));
  await t.pass(3000);
  // An empty text makes no sound: the 前台 says nothing more about this 派工.
  assert.deepEqual(t.call.said.splice(0), [{ text: "", delegation: "early" }]);
  assert.match(t.view.bubble!, /要刪除舊報告嗎/);
  assert.equal(answer, undefined);
  await t.release();
  assert.deepEqual(t.call.said, [{ text: `問題：我沒聽清楚。${ASKED.slice(3)}`, delegation: "early" }]);
  await t.pass(5900);
  assert.equal(answer, undefined);
  await t.pass(3000);
  assert.deepEqual(answer, { kind: "confirm_reply", text: "好" });
});

test("聽寫中通話結束：結果和問題變成待回報，下次通話先念問題再念結果；過時的旁白不說", async () => {
  const t = await atWork(asks(2500, "把音量調小", "b"));
  t.buddy.wakeKeyDown();
  await t.agent.reply("水果簡報打開了。");
  await t.pass(1000);
  t.agent.narrate("正在調小音量。");
  void t.buddy.askTeacher({ question: QUESTION, kind: "confirm" });
  t.call.emit({ type: "ended", problem: "通話中斷了。" });
  await t.release();
  assert.deepEqual(t.texts(), []);
  t.calls.plan = {};
  t.buddy.click();
  await t.pass(1700);
  const { opening } = t.calls.started[1].setup;
  assert.match(opening!, /問題：關於「把音量調小」：要刪除舊報告嗎？[^]*結果：關於「打開水果簡報」：水果簡報打開了。/);
  assert.doesNotMatch(opening!, /正在調小音量/);
  assert.deepEqual(t.calls.started[1].said, []); // not a second time
});

test("按一下掛斷時剛好做完：結果不會說給結束的通話，下次通話才說；開新對話就不說了", async () => {
  for (const renew of [false, true]) {
    const t = await atWork();
    t.buddy.wakeKeyDown();
    await t.agent.reply("水果簡報打開了。");
    await t.pass(100);
    t.buddy.wakeKeyUp();
    assert.equal(t.call.endCalls, 1);
    assert.deepEqual(t.texts(), []);
    if (renew) await t.buddy.newConversation();
    t.calls.plan = {};
    t.buddy.click();
    await t.pass(1700);
    const { opening } = t.calls.started[1].setup;
    if (renew) assert.equal(opening, undefined);
    else assert.match(opening!, /結果：關於「打開水果簡報」：水果簡報打開了。/);
    assert.deepEqual(t.calls.started[1].said, []);
  }
});

test("下次通話接通時還在聽寫：貼上以後才說", async () => {
  const t = await atWork();
  t.buddy.wakeKeyDown();
  await t.agent.reply("水果簡報打開了。");
  t.buddy.click();
  t.calls.plan = {};
  t.buddy.click();
  await t.pass(1700);
  assert.equal(t.calls.started[1].setup.opening, undefined);
  await t.pass(5000);
  assert.deepEqual(t.calls.started[1].said, []);
  await t.release();
  await t.pass(3000);
  assert.deepEqual(t.calls.started[1].said, [{ text: "結果：關於「打開水果簡報」：水果簡報打開了。" }]);
});

test("聽寫時前台還在說前一句話：那不算念過結果", async () => {
  for (const heard of [false, true]) {
    // At 5000 the 前台 ends its earlier words. At 9000 it says the result, in its own words.
    const t = await atWork([...frontSays(5000, "好，我馬上幫你打開水果簡報。"), ...(heard ? frontSays(9000, "水果簡報已經打開了。") : [])]);
    t.buddy.wakeKeyDown();
    await t.agent.reply("水果簡報打開了。");
    await t.pass(4000);
    await t.release();
    assert.deepEqual(t.texts(), [RESULT]);
    await t.pass(4000);
    t.buddy.click();
    t.calls.plan = {};
    t.buddy.click();
    assert.equal(t.calls.started[1].setup.opening !== undefined, !heard);
  }
});

test("放開以後很久才貼上：有話要說時，20 秒重新算", async () => {
  const t = await atWork();
  t.buddy.wakeKeyDown();
  await t.agent.reply("水果簡報打開了。");
  await t.pass(1000);
  t.buddy.wakeKeyUp();
  await t.pass(19_000);
  await t.buddy.recorded(audio());
  assert.deepEqual(t.texts(), [RESULT]);
  await t.pass(19_900);
  assert.equal(t.call.endCalls, 0);
  await t.pass(100);
  assert.equal(t.call.endCalls, 1);
});

// ---- 按鍵的輔助程式停止 ----

test("喚醒鍵和耳機鍵都停止運作：待命時馬上說明，一個一個來", () => {
  const { buddy, clock, view } = atRest();
  buddy.wakeKeyLost();
  buddy.earphoneKeyLost();
  assert.equal(view.state, "error");
  assert.equal(view.bubble, "喚醒鍵停止運作了，請重新啟動夥伴。");
  clock.advance(8000);
  assert.equal(view.state, "error");
  assert.equal(view.bubble, "耳機鍵停止運作了，請重新啟動夥伴。");
  clock.advance(8000);
  assert.equal(view.state, "idle");
  assert.equal(view.bubble, null);
});

test("通話中按鍵停止運作：通話結束後才說明", () => {
  const { buddy, clock, view } = inCall();
  buddy.earphoneKeyLost();
  clock.advance(1000);
  assert.equal(view.state, "in-call");
  buddy.click();
  assert.equal(view.bubble, "耳機鍵停止運作了，請重新啟動夥伴。");
});

test("按住時喚醒鍵停止運作：放開的訊號不會來，所以聽寫馬上結束並貼上", async () => {
  const { buddy, clock, call, pasted } = inCall();
  buddy.wakeKeyDown();
  clock.advance(2000);
  buddy.wakeKeyLost();
  await buddy.recorded(audio());
  assert.equal(pasted.length, 1);
  assert.equal(call.hearing, true);

  const short = atRest();
  short.buddy.wakeKeyDown();
  short.clock.advance(100);
  short.buddy.wakeKeyLost();
  short.clock.advance(1000);
  assert.equal(short.buddy.dictating, false);
  assert.equal(short.calls.started.length, 0);
});
