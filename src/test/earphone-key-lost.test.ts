import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

test("耳機鍵輔助程式意外結束：夥伴待機時立刻出錯，顯示並念出原因", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.earphoneKeyLost();
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "耳機鍵停止運作了，請重新啟動夥伴。");
  assert.deepEqual(f.spoken, ["耳機鍵停止運作了，請重新啟動夥伴。"]);
  f.clock.advance(10000);
  assert.equal(f.view.state, "idle");
});

test("指令進行中耳機鍵輔助程式意外結束：指令照常進行，回到待機才出錯", async () => {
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
  buddy.earphoneKeyLost();
  assert.equal(f.view.state, "processing");
  await agent.reply("LINE 已打開。");
  await done;
  assert.equal(f.view.state, "error");
  assert.deepEqual(f.spoken, ["LINE 已打開。"]);
  f.speech.end();
  await flush();
  assert.deepEqual(f.spoken, ["LINE 已打開。", "耳機鍵停止運作了，請重新啟動夥伴。"]);
});

test("耳機鍵停止運作後，喚醒鍵和點夥伴圖案仍然可以開始聽取", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.earphoneKeyLost();
  f.clock.advance(10000);
  buddy.wakeKeyDown();
  assert.equal(f.view.state, "listening");

  const g = makeFakes();
  const other = new Buddy(g.ports);
  other.earphoneKeyLost();
  g.clock.advance(10000);
  other.click();
  assert.equal(g.view.state, "listening");
});

test("指令進行中喚醒鍵和耳機鍵都停止運作：回到待機後，兩個原因都顯示並念出", async () => {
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
  buddy.earphoneKeyLost();
  await agent.reply("LINE 已打開。");
  await done;
  f.speech.end();
  await flush();
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "喚醒鍵停止運作了，請重新啟動夥伴。");
  f.clock.advance(10000);
  f.speech.end();
  await flush();
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "耳機鍵停止運作了，請重新啟動夥伴。");
  assert.deepEqual(f.spoken, ["LINE 已打開。", "喚醒鍵停止運作了，請重新啟動夥伴。", "耳機鍵停止運作了，請重新啟動夥伴。"]);
  f.clock.advance(10000);
  assert.equal(f.view.state, "idle");
});
