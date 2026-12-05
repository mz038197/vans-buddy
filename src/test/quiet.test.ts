// 錄音、插話、停止、失敗時，夥伴立刻安靜 (VC-9), tested at the 夥伴核心 with fakes.
// 「停」, a replaced 指令, a failed 指令, 開新對話 and the 喚醒鍵 while working: see narration.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

/** The teacher holds the 喚醒鍵, speaks, and releases it. */
async function speak(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

test("夥伴念結果時老師按喚醒鍵開始錄音：語音立刻停止", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁" });
  const buddy = new Buddy(f.ports);
  await buddy.start();
  await speak(f, buddy);
  assert.equal(f.speech.now, "下一頁");

  buddy.wakeKeyDown();
  assert.equal(f.speech.now, null);
  assert.equal(f.speech.log.at(-1), "stop");
  assert.equal(f.view.state, "listening");
});

test("確認點的問題完整念出：指令在問題念出時結束，問題也不會被停止", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "夥伴，幫我填好報名表", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  void speak(f, buddy);
  await flush();
  void buddy.askTeacher({ question: "要送出報名表嗎？", kind: "confirm" });
  await flush();
  assert.equal(f.speech.now, "要送出報名表嗎？");

  await agent.fail("連線中斷");
  assert.equal(f.speech.now, "要送出報名表嗎？");
  assert.equal(f.speech.log.at(-1), "speak:要送出報名表嗎？");
  assert.equal(f.view.state, "confirming");
});
