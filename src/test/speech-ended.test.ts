import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

test("點一下開始的聽取：老師說完後安靜一下，聽取自動結束（說完自動結束）", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(2000);
  buddy.speechEnded();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("按住喚醒鍵說話時，安靜下來也不結束聽取；放開才結束", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(2000);
  buddy.speechEnded();
  assert.equal(f.view.state, "listening");
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "processing");
});

test("短按一下喚醒鍵開始的聽取：說完自動結束", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(150);
  buddy.wakeKeyUp();
  f.clock.advance(2000);
  buddy.speechEnded();
  assert.equal(f.view.state, "processing");
});

test("待命時收到「說完了」：什麼都不做", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.speechEnded();
  assert.equal(f.view.state, "idle");
  assert.deepEqual(f.log, []);
});

test("沒有說話：不會自動結束，60 秒上限照舊結束聽取", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(59_000);
  assert.equal(f.view.state, "listening");
  f.clock.advance(1_000);
  assert.equal(f.view.state, "processing");
});

/** A 夥伴 that runs a 指令 and waits in Claude Code, so a question can come in. */
async function busyBuddy() {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "夥伴，幫我填好報名表", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  buddy.click();
  f.clock.advance(1500);
  buddy.speechEnded();
  void buddy.recorded(audio());
  await flush();
  return { f, buddy };
}

test("處理中收到「說完了」：什麼都不做", async () => {
  const { f, buddy } = await busyBuddy();
  assert.equal(f.view.state, "processing");
  const before = [...f.log];
  buddy.speechEnded();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, before);
});

test("確認中收到「說完了」：問題還在等老師回答", async () => {
  const { f, buddy } = await busyBuddy();
  void buddy.askTeacher({ question: "要送出表單嗎？", kind: "confirm" });
  buddy.speechEnded();
  assert.equal(f.view.state, "confirming");
});

test("確認點：點一下開始回答，說完自動結束", async () => {
  const { f, buddy } = await busyBuddy();
  void buddy.askTeacher({ question: "要送出表單嗎？", kind: "confirm" });
  buddy.click();
  assert.equal(f.view.state, "listening");
  f.clock.advance(1500);
  buddy.speechEnded();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log.slice(-2), ["recorder:stop", "cue:stop"]);
});
