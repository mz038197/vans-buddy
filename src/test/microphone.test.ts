import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, makeFakes } from "./fakes";

test("錄音只有檔頭（110 bytes）：不送出轉錄，只顯示失敗的樣子", async () => {
  const f = makeFakes({ transcript: "不該出現" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(1200);
  buddy.click();
  await buddy.recorded(audio(110));
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "dictation-failed");
});

test("麥克風打開以後才播放開始提示音", () => {
  const f = makeFakes({ slowMicrophone: true });
  const buddy = new Buddy(f.ports);
  buddy.click();
  assert.equal(f.view.state, "listening");
  assert.deepEqual(f.log, ["recorder:start"]);
  f.clock.advance(800);
  f.microphone.ready();
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
});

test("麥克風還沒打開就再點一下：不出聲也不轉錄，只顯示失敗的樣子", async () => {
  const f = makeFakes({ slowMicrophone: true, transcript: "不該出現" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(1200);
  buddy.click();
  await buddy.recorded(audio(110));
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "dictation-failed");
  assert.deepEqual(f.log, ["recorder:start", "recorder:stop"]); // 沒有開始提示音，也就沒有結束提示音
});

test("麥克風打不開：聽取立刻結束，只顯示失敗的樣子", async () => {
  const f = makeFakes({ slowMicrophone: true, transcript: "不該出現" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(300);
  f.microphone.failed();
  assert.equal(f.view.state, "processing");
  await buddy.recorded(audio(0));
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "dictation-failed");
});

test("上一次聽取的麥克風晚到：不影響這一次", () => {
  const f = makeFakes({ slowMicrophone: true });
  const buddy = new Buddy(f.ports);
  buddy.click();
  buddy.click(); // 麥克風還沒打開就結束
  f.microphone.ready();
  assert.deepEqual(f.log, ["recorder:start", "recorder:stop"]); // 沒有開始提示音，也就沒有結束提示音
});

test("麥克風一直沒打開：60 秒上限結束聽取時，只顯示失敗的樣子", async () => {
  const f = makeFakes({ slowMicrophone: true, transcript: "不該出現" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(60_000);
  assert.equal(f.view.state, "processing");
  await buddy.recorded(audio(0));
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "dictation-failed");
});
