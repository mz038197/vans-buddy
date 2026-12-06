// 一種聽取 (VC-60): after the teacher speaks, the 呼叫詞 tells a 指令 from 聽寫. Tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { buddyText } from "../core/text";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

/** Click, speak for `ms`, 說完自動結束, then deliver the audio. */
async function speak(buddy: Buddy, f: ReturnType<typeof makeFakes>, recording = audio(), ms = 2000) {
  buddy.click();
  f.clock.advance(ms);
  buddy.speechEnded();
  await buddy.recorded(recording);
}

test("以呼叫詞開頭是指令：去掉呼叫詞和後面的逗號、空白，再送給 Claude Code", async () => {
  const f = makeFakes({ transcript: "夥伴， 把 LINE 關掉" });
  const buddy = new Buddy(f.ports);
  await speak(buddy, f);
  assert.deepEqual(f.agent.prompts, ["把 LINE 關掉"]);
  assert.deepEqual(f.pasted, []);
  assert.equal(buddy.history()[0]!.text, "把 LINE 關掉");
});

for (const said of ["伙伴，把 LINE 關掉", "，夥伴，把 LINE 關掉", "  夥伴 把 LINE 關掉", "「夥伴」把 LINE 關掉"]) {
  test(`開頭的空白和標點不影響判斷，「伙伴」也算呼叫詞：${said}`, async () => {
    const f = makeFakes({ transcript: said });
    const buddy = new Buddy(f.ports);
    await speak(buddy, f);
    assert.deepEqual(f.agent.prompts, ["把 LINE 關掉"]);
    assert.deepEqual(f.pasted, []);
  });
}

test("不是以呼叫詞開頭的話是聽寫：照原文貼上，不送給 Claude Code、不寫進指令紀錄、不念、不顯示", async () => {
  const f = makeFakes({ transcript: "今天的作業是第三章，找夥伴一起做" });
  const buddy = new Buddy(f.ports);
  await speak(buddy, f);
  assert.deepEqual(f.pasted, ["今天的作業是第三章，找夥伴一起做"]);
  assert.deepEqual(f.agent.prompts, []);
  assert.deepEqual(buddy.history(), []);
  assert.deepEqual(f.spoken, []);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "idle");
});

for (const said of ["夥伴", "夥伴。", "，伙伴，"]) {
  test(`只說呼叫詞、後面沒有話：當作沒有聽到內容（${said}）`, async () => {
    const f = makeFakes({ transcript: said });
    const buddy = new Buddy(f.ports);
    await speak(buddy, f);
    assert.deepEqual(f.agent.prompts, []);
    assert.deepEqual(f.pasted, []);
    assert.deepEqual(f.spoken, []);
    assert.equal(f.view.state, "listening-failed");
    assert.equal(f.logLines.length, 1);
    f.clock.advance(1500);
    assert.equal(f.view.state, "idle");
  });
}

for (const [name, opts, recording, why] of [
  ["轉文字的結果是空的", { transcript: "" }, audio(), /empty transcription/],
  ["轉文字失敗", { failTranscribe: "連線逾時" }, audio(), /transcription failed: 連線逾時/],
  ["沒有聽到聲音", { transcript: "不該出現" }, audio(0), /no sound/],
  ["貼上失敗", { transcript: "不該留下", failPaste: "agent-desktop 出錯" }, audio(), /paste failed/],
] as const) {
  test(`失敗（${name}）：不說話，只顯示失敗的樣子，buddy.log 只寫原因`, async () => {
    const f = makeFakes(opts);
    const buddy = new Buddy(f.ports);
    await speak(buddy, f, recording);
    assert.deepEqual(f.pasted, []);
    assert.deepEqual(f.spoken, []);
    assert.equal(f.view.bubble, null);
    assert.equal(f.view.state, "listening-failed");
    assert.equal(f.logLines.length, 1);
    assert.match(f.logLines[0]!, why);
    assert.doesNotMatch(f.logLines[0]!, /不該/);
    f.clock.advance(1500);
    assert.equal(f.view.state, "idle");
  });
}

test("錄音太短：不轉文字，只顯示失敗的樣子", async () => {
  const f = makeFakes({ transcript: "不該出現" });
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, audio(), 200);
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.state, "listening-failed");
  assert.match(f.logLines[0]!, /recording too short/);
  assert.deepEqual(f.spoken, []);
});

test("麥克風打不開：不說話，只顯示失敗的樣子", async () => {
  const f = makeFakes({ transcript: "不該出現", slowMicrophone: true });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.microphone.failed();
  await buddy.recorded(audio(0));
  assert.equal(f.view.state, "listening-failed");
  assert.match(f.logLines[0]!, /microphone failed/);
  assert.deepEqual(f.spoken, []);
});

test("失敗的樣子時馬上再按：開始新的聽取，不被失敗樣子的計時打斷", async () => {
  const f = makeFakes({ transcript: "" });
  const buddy = new Buddy(f.ports);
  await speak(buddy, f);
  buddy.click();
  f.clock.advance(1500);
  assert.equal(f.view.state, "listening");
});

test("聽取上限統一 60 秒：20 秒時還在聽，60 秒時自動結束", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(20_000);
  assert.equal(f.view.state, "listening");
  f.clock.advance(40_000);
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("轉文字用一個統一的 prompt，並提到呼叫詞", async () => {
  const f = makeFakes({ transcript: "大家好", windows: [{ process: "LINE", title: "LINE" }] });
  const buddy = new Buddy(f.ports);
  await speak(buddy, f);
  f.say("夥伴，把 LINE 關掉");
  await speak(buddy, f);
  assert.equal(f.transcribeCalls.length, 2);
  assert.equal(f.transcribeCalls[0]!.prompt, f.transcribeCalls[1]!.prompt);
  assert.match(f.transcribeCalls[0]!.prompt, /夥伴/);
  assert.match(f.transcribeCalls[0]!.prompt, /LINE/);
});

/** A 夥伴 that runs the 指令 「幫我打開課程網站」 and waits in Claude Code. */
async function workingBuddy() {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "夥伴，幫我打開課程網站", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  buddy.click();
  f.clock.advance(2000);
  buddy.click();
  const command = buddy.recorded(audio());
  await flush();
  return { f, buddy, agent, command };
}

test("指令進行中按下去一律是插話：不需要呼叫詞，也不會變成聽寫", async () => {
  const { f, buddy, agent } = await workingBuddy();
  f.say("停");
  await speak(buddy, f);
  assert.equal(agent.cancelCalls, 1);
  assert.deepEqual(f.pasted, []);
});

test("指令進行中的插話以呼叫詞開頭也一樣：「夥伴，停」停下指令", async () => {
  const { f, buddy, agent } = await workingBuddy();
  f.say("夥伴，停");
  await speak(buddy, f);
  assert.equal(agent.cancelCalls, 1);
  assert.deepEqual(f.pasted, []);
});

test("指令進行中說一般的話：是插話（先問要不要換指令），不貼上", async () => {
  const { f, buddy } = await workingBuddy();
  f.say("今天的作業是第三章");
  buddy.click();
  f.clock.advance(2000);
  buddy.speechEnded();
  void buddy.recorded(audio()); // waits for the answer to the 確認點
  await flush();
  assert.deepEqual(f.pasted, []);
  assert.equal(f.view.state, "confirming");
});

test("確認點等待回答時，按下去是回答，不需要呼叫詞", async () => {
  const { f, buddy } = await workingBuddy();
  const answer = buddy.askTeacher({ question: "要送出報名表嗎？", kind: "confirm" });
  f.say("好");
  await speak(buddy, f);
  assert.deepEqual(await answer, { kind: "agree" });
  assert.deepEqual(f.pasted, []);
});

test("反問等待回答時，按下去是回答，不貼上", async () => {
  const { f, buddy } = await workingBuddy();
  const answer = buddy.askTeacher({ question: "要打開哪一個網站？", kind: "ask_back" });
  f.say("課程網站");
  await speak(buddy, f);
  assert.deepEqual(await answer, { kind: "reply", text: "課程網站" });
  assert.deepEqual(f.pasted, []);
});

test("反問的回答照聽到的原文送出：開頭的呼叫詞不會被拿掉", async () => {
  const { f, buddy } = await workingBuddy();
  const answer = buddy.askTeacher({ question: "誰到了？", kind: "ask_back" });
  f.say("夥伴們都到了");
  await speak(buddy, f);
  assert.deepEqual(await answer, { kind: "reply", text: "夥伴們都到了" });
});

test("Claude Code 啟動中可以聽寫：貼上後回到準備中，準備好後回到待命", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "大家好", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  buddy.click();
  assert.equal(f.view.state, "listening");
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["大家好"]);
  assert.equal(f.view.state, "starting");
  await agent.ready();
  await started;
  assert.equal(f.view.state, "idle");
});

test("Claude Code 啟動中，以呼叫詞開頭的話得到「還在啟動」的提示，不送出", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "夥伴，把 LINE 關掉", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await speak(buddy, f);
  assert.deepEqual(agent.prompts, []);
  assert.deepEqual(f.pasted, []);
  assert.equal(f.view.bubble, buddyText("zh-TW").stillStarting);
  assert.equal(f.view.state, "starting");
  await agent.ready();
  await started;
  assert.equal(f.view.state, "idle");
});

test("聽取中 Claude Code 準備好：聽寫不被打斷，貼上後回到待命；啟動失敗則貼上後才顯示出錯", async () => {
  for (const fail of [false, true]) {
    const agent = new FakeAgent();
    const f = makeFakes({ transcript: "大家好", agent });
    const buddy = new Buddy(f.ports);
    const started = buddy.start();
    buddy.click();
    if (fail) await agent.failStart("找不到 claude");
    else await agent.ready();
    await started;
    assert.equal(f.view.state, "listening");
    f.clock.advance(2000);
    buddy.speechEnded();
    await buddy.recorded(audio());
    assert.deepEqual(f.pasted, ["大家好"]);
    assert.equal(f.view.state, fail ? "error" : "idle");
    if (fail) assert.equal(f.view.bubble, "Claude Code 連線失敗：找不到 claude");
  }
});

test("聽取中 Claude Code 準備好，說的是指令：照常送給 Claude Code", async () => {
  const agent = new FakeAgent((text) => `好，${text}`);
  const f = makeFakes({ transcript: "夥伴，把 LINE 關掉", agent });
  const buddy = new Buddy(f.ports);
  void buddy.start();
  buddy.click();
  await flush();
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
  assert.deepEqual(agent.prompts, ["把 LINE 關掉"]);
  assert.equal(f.view.bubble, "好，把 LINE 關掉");
});

test("出錯後可以聽寫：貼上後回到待命", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "大家好", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.failStart("找不到 claude");
  await started;
  assert.equal(f.view.state, "error");
  await speak(buddy, f);
  assert.deepEqual(f.pasted, ["大家好"]);
  assert.equal(f.view.state, "idle");
});
