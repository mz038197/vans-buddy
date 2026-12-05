// The 聽寫鍵 stays until VC-62 removes it. Until then it starts the one listening (一種聽取), like the 喚醒鍵.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, makeFakes } from "./fakes";

test("按住聽寫鍵說話，放開才結束；沒有呼叫詞的話照原文貼上", async () => {
  const f = makeFakes({ transcript: "請翻到第五頁" });
  const buddy = new Buddy(f.ports);
  buddy.dictationKeyDown();
  assert.equal(f.view.state, "listening");
  f.clock.advance(1000);
  buddy.speechEnded(); // a pause while the key is held does not end the listening
  assert.equal(f.view.state, "listening");
  f.clock.advance(1000);
  buddy.dictationKeyUp();
  assert.equal(f.view.state, "processing");
  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["請翻到第五頁"]);
  assert.deepEqual(f.agent.prompts, []);
});

test("聽寫鍵開始的聽取，以呼叫詞開頭時也是指令", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁" });
  const buddy = new Buddy(f.ports);
  buddy.dictationKeyDown();
  f.clock.advance(150);
  buddy.dictationKeyUp();
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
  assert.deepEqual(f.agent.prompts, ["下一頁"]);
  assert.deepEqual(f.pasted, []);
});
