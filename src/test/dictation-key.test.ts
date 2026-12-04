import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, makeFakes } from "./fakes";

test("按住聽寫鍵說話，放開就結束聽寫，文字貼到游標位置（按住說話）", async () => {
  const f = makeFakes({ transcript: "請翻到第五頁" });
  const buddy = new Buddy(f.ports);
  buddy.dictationKeyDown();
  assert.equal(f.view.state, "dictating");
  f.clock.advance(1000);
  buddy.speechEnded(); // a pause while the key is held does not end 聽寫
  assert.equal(f.view.state, "dictating");
  f.clock.advance(1000);
  buddy.dictationKeyUp();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["請翻到第五頁"]);
  assert.deepEqual(f.agent.prompts, []);
  assert.equal(f.view.state, "idle");
});

test("短按一下聽寫鍵開始聽寫，說完自動結束", async () => {
  const f = makeFakes({ transcript: "下課前交作業" });
  const buddy = new Buddy(f.ports);
  buddy.dictationKeyDown();
  f.clock.advance(150);
  buddy.dictationKeyUp();
  assert.equal(f.view.state, "dictating");
  f.clock.advance(3000);
  buddy.speechEnded();
  assert.equal(f.view.state, "processing");
  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["下課前交作業"]);
});

test("短按一下開始聽寫，再短按一下結束；按住時的自動重複被忽略", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.dictationKeyDown();
  buddy.dictationKeyDown();
  buddy.dictationKeyUp();
  f.clock.advance(3000);
  assert.equal(f.view.state, "dictating");
  buddy.dictationKeyDown();
  assert.equal(f.view.state, "processing");
  buddy.dictationKeyDown();
  f.clock.advance(150);
  buddy.dictationKeyUp();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("聽取指令時，聽寫鍵不做任何事", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  buddy.wakeKeyUp();
  buddy.dictationKeyDown();
  f.clock.advance(1000);
  buddy.dictationKeyUp();
  assert.equal(f.view.state, "listening");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
});

test("聽寫聽取中，喚醒鍵不做任何事", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.dictationKeyDown();
  buddy.dictationKeyUp();
  buddy.wakeKeyDown();
  f.clock.advance(1000);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "dictating");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
});
