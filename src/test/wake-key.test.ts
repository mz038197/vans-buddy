import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

test("按下喚醒鍵就開始聽取，並播放開始提示音", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  assert.equal(f.view.state, "listening");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
});

test("按住喚醒鍵超過 400 ms 後放開：結束聽取並送出（按住說話）", async () => {
  const f = makeFakes({ transcript: "夥伴，把 LINE 關掉" });
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(1200);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
  await buddy.recorded(audio());
  assert.equal(f.transcribeCalls.length, 1);
  assert.equal(f.view.bubble, "把 LINE 關掉");
});

test("短按一下開始聽取，放開後仍在聽；再短按一下才結束（短按切換）", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(150);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "listening");
  f.clock.advance(3000);
  assert.equal(f.view.state, "listening");
  buddy.wakeKeyDown();
  assert.equal(f.view.state, "processing");
  f.clock.advance(150);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("剛好按住 400 ms 算短按，放開後仍在聽", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(400);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "listening");
});

test("按住時自動重複的按下被忽略：不會結束聽取，放開時照常按住說話", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  for (let i = 0; i < 10; i++) {
    f.clock.advance(50);
    buddy.wakeKeyDown();
  }
  assert.equal(f.view.state, "listening");
  f.clock.advance(300);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("短按切換的第二次按住時，自動重複不會重新開始聽取", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  buddy.wakeKeyUp();
  f.clock.advance(2000);
  buddy.wakeKeyDown();
  f.clock.advance(500);
  buddy.wakeKeyDown();
  buddy.wakeKeyDown();
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("聽取 60 秒後自動結束並送出", async () => {
  const f = makeFakes({ transcript: "夥伴，打開 VS Code" });
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  buddy.wakeKeyUp();
  f.clock.advance(59_900);
  assert.equal(f.view.state, "listening");
  f.clock.advance(100);
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
  await buddy.recorded(audio());
  assert.equal(f.view.bubble, "打開 VS Code");
});

test("按住超過 15 秒：自動結束後，放開喚醒鍵不再做任何事", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(16_000);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("用滑鼠點開始的聽取也是 60 秒上限", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(60_000);
  assert.equal(f.view.state, "processing");
});

test("提早結束的聽取，15 秒計時不會影響下一次聽取", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁" });
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(1000);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  f.clock.advance(10_000);
  buddy.wakeKeyDown();
  buddy.wakeKeyUp();
  f.clock.advance(10_000);
  assert.equal(f.view.state, "listening");
});

test("喚醒鍵的 hook 程式意外停止：夥伴進入出錯狀態，顯示並念出原因", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyLost();
  assert.equal(f.view.state, "error");
  assert.match(f.view.bubble ?? "", /喚醒鍵/);
  assert.match(f.spoken.join(""), /喚醒鍵/);
  f.clock.advance(10000);
  assert.equal(f.view.state, "idle");
});

test("指令進行中 hook 程式停止：不打斷指令，指令做完後才顯示出錯", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "夥伴，打開 LINE", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  buddy.click();
  f.clock.advance(1500);
  buddy.click();
  const done = buddy.recorded(audio());
  await flush();
  buddy.wakeKeyLost();
  assert.equal(f.view.state, "processing");
  await agent.reply("LINE 已打開。");
  await done;
  assert.equal(f.view.state, "error");
  // The error sentence waits until the result ends: the voice does not cut the result.
  assert.deepEqual(f.spoken, ["LINE 已打開。"]);
  f.speech.end();
  await flush();
  assert.match(f.spoken.join(""), /喚醒鍵/);
});

test("設了聽寫鍵時 hook 程式停止：夥伴說喚醒鍵和聽寫鍵都停止運作了", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyLost(true);
  assert.equal(f.view.state, "error");
  assert.match(f.view.bubble ?? "", /喚醒鍵和聽寫鍵/);
  assert.match(f.spoken.join(""), /喚醒鍵和聽寫鍵/);
});

test("沒有設聽寫鍵時 hook 程式停止：夥伴只說喚醒鍵", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyLost(false);
  assert.doesNotMatch(f.view.bubble ?? "", /聽寫鍵/);
});
