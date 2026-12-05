import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, makeFakes } from "./fakes";

test("耳機鍵按兩下開始聽寫：說完自動結束，文字照原文貼到游標位置，不送給 Claude Code", async () => {
  const f = makeFakes({ transcript: "今天的作業是第三章" });
  const buddy = new Buddy(f.ports);
  buddy.earphoneDoublePress();
  assert.equal(f.view.state, "dictating");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
  f.clock.advance(2000);
  buddy.speechEnded();
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["今天的作業是第三章"]);
  assert.deepEqual(f.agent.prompts, []);
  assert.deepEqual(buddy.history(), []);
  assert.deepEqual(f.spoken, []);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "idle");
});

/** Start 聽寫, speak for `ms`, then 說完自動結束 and deliver the audio. */
async function dictate(buddy: Buddy, f: ReturnType<typeof makeFakes>, recording = audio(), ms = 2000) {
  buddy.earphoneDoublePress();
  f.clock.advance(ms);
  buddy.speechEnded();
  await buddy.recorded(recording);
}

test("聽寫的轉錄用聽寫 prompt，不列出視窗名稱；指令的 prompt 不變", async () => {
  const windows = [{ process: "LINE", title: "LINE" }];
  const f = makeFakes({ transcript: "大家好", windows });
  const buddy = new Buddy(f.ports);
  await dictate(buddy, f);
  assert.equal(f.transcribeCalls[0]!.prompt, "以下是老師上課時說的繁體中文");
  buddy.click();
  f.clock.advance(2000);
  buddy.click();
  await buddy.recorded(audio());
  assert.match(f.transcribeCalls[1]!.prompt, /操作指令.*LINE/);
});

test("聽寫最多聽 60 秒：超過指令的 15 秒還在聽，60 秒時自動結束", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.earphoneDoublePress();
  f.clock.advance(20_000);
  assert.equal(f.view.state, "dictating");
  f.clock.advance(40_000);
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

for (const [name, opts, recording, reason] of [
  ["轉錄結果是空的", { transcript: "" }, audio(), /empty transcription/],
  ["轉錄失敗", { failTranscribe: "連線逾時" }, audio(), /transcription failed: 連線逾時/],
  ["沒有聲音", { transcript: "不該出現" }, audio(0), /no sound/],
  ["貼上失敗", { transcript: "不該留下", failPaste: "agent-desktop 出錯" }, audio(), /paste failed/],
] as const) {
  test(`聽寫失敗（${name}）：不貼上、不出聲，顯示短暫的失敗樣子，buddy.log 只記原因不記文字`, async () => {
    const f = makeFakes(opts);
    const buddy = new Buddy(f.ports);
    await dictate(buddy, f, recording);
    assert.deepEqual(f.pasted, []);
    assert.deepEqual(f.spoken, []);
    assert.equal(f.view.bubble, null);
    assert.equal(f.view.state, "dictation-failed");
    assert.equal(f.logLines.length, 1);
    assert.match(f.logLines[0]!, reason);
    assert.doesNotMatch(f.logLines[0]!, /不該/);
    assert.deepEqual(f.agent.prompts, []);
    f.clock.advance(1500);
    assert.equal(f.view.state, "idle");
  });
}

test("聽寫時麥克風打不開：不貼上，顯示失敗樣子", async () => {
  const f = makeFakes({ transcript: "不該出現", slowMicrophone: true });
  const buddy = new Buddy(f.ports);
  buddy.earphoneDoublePress();
  f.microphone.failed();
  await buddy.recorded(audio(0));
  assert.deepEqual(f.pasted, []);
  assert.equal(f.view.state, "dictation-failed");
  assert.match(f.logLines[0]!, /microphone failed/);
});

test("聽寫聽取中：喚醒鍵、耳機鍵按兩下都不做任何事", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.earphoneDoublePress();
  f.clock.advance(1000);
  buddy.wakeKeyDown();
  f.clock.advance(1000);
  buddy.wakeKeyUp();
  buddy.earphoneDoublePress();
  assert.equal(f.view.state, "dictating");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
});

test("聽寫聽取中：點圖案或耳機鍵按一下，和指令一樣結束聽取，文字照常貼上", async () => {
  const f = makeFakes({ transcript: "今天的作業是第三章" });
  const buddy = new Buddy(f.ports);
  buddy.earphoneDoublePress();
  f.clock.advance(2000);
  buddy.click(); // 耳機鍵按一下 is the same call
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["今天的作業是第三章"]);
  assert.equal(f.view.state, "idle");
});

test("聽取指令時，耳機鍵按兩下不做任何事", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.click();
  buddy.earphoneDoublePress();
  assert.equal(f.view.state, "listening");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
});

test("聽寫開始時，夥伴的聲音停下來", async () => {
  const f = makeFakes({ transcript: "把 LINE 關掉" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(2000);
  buddy.click();
  await buddy.recorded(audio());
  assert.equal(f.speech.now, "把 LINE 關掉");
  buddy.earphoneDoublePress();
  assert.equal(f.speech.now, null);
  assert.equal(f.view.state, "dictating");
});

test("聽寫失敗後馬上再按兩下：重新開始聽寫，不被失敗樣子的計時打斷", async () => {
  const f = makeFakes({ transcript: "" });
  const buddy = new Buddy(f.ports);
  await dictate(buddy, f);
  buddy.earphoneDoublePress();
  f.clock.advance(1500);
  assert.equal(f.view.state, "dictating");
});

test("聽寫的轉錄請求標明是聽寫，指令的不標", async () => {
  const f = makeFakes({ transcript: "大家好" });
  const buddy = new Buddy(f.ports);
  await dictate(buddy, f);
  buddy.click();
  f.clock.advance(2000);
  buddy.click();
  await buddy.recorded(audio());
  assert.equal(f.transcribeCalls[0]!.dictation, true);
  assert.equal(f.transcribeCalls[1]!.dictation, undefined);
});

test("指令的轉錄 prompt 有「AI 窗」，聽寫的 prompt 沒有", async () => {
  const f = makeFakes({ transcript: "切到右邊的 AI 窗", windows: [{ process: "Orca", title: "Orca" }] });
  const buddy = new Buddy(f.ports);
  await dictate(buddy, f);
  buddy.click();
  f.clock.advance(2000);
  buddy.click();
  await buddy.recorded(audio());
  assert.doesNotMatch(f.transcribeCalls[0]!.prompt, /AI 窗/);
  assert.match(f.transcribeCalls[1]!.prompt, /操作指令.*AI 窗/);
});
