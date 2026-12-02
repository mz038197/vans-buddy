// 錄音、插話、停止、失敗時，夥伴立刻安靜 (VC-9), tested at the 夥伴核心 with fakes.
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
  const f = makeFakes({ transcript: "下一頁" });
  const buddy = new Buddy(f.ports);
  await buddy.start();
  await speak(f, buddy);
  assert.equal(f.speech.now, "下一頁");

  buddy.wakeKeyDown();
  assert.equal(f.speech.now, null);
  assert.equal(f.speech.log.at(-1), "stop");
  assert.equal(f.view.state, "listening");
});

/** A 夥伴 that runs the 指令 「幫我填好報名表」 and waits in Claude Code. */
async function workingBuddy() {
  const agent = new FakeAgent();
  const said: { transcript?: string; agent: FakeAgent } = { transcript: "幫我填好報名表", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  const first = speak(f, buddy);
  await flush();
  return { f, buddy, agent, first, say: (text: string) => (said.transcript = text) };
}

/** The teacher holds the 喚醒鍵 and speaks. The recording is not delivered yet. */
function press(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
}

/** The number of times the speech port was told to stop. */
const stops = (f: ReturnType<typeof makeFakes>) => f.speech.log.filter((e) => e === "stop").length;

test("指令進行中按喚醒鍵插話：語音立刻停止", async () => {
  const { f, buddy } = await workingBuddy();
  const before = stops(f);
  buddy.wakeKeyDown();
  assert.equal(f.view.state, "listening");
  assert.equal(stops(f), before + 1);
});

test("老師說「停」：取消指令時語音停止，然後念「已經停下來了」", async () => {
  const { f, buddy, first, say } = await workingBuddy();
  say("停");
  press(f, buddy);
  const before = stops(f);
  await buddy.recorded(audio());
  await first;
  assert.ok(stops(f) > before);
  assert.equal(f.speech.log.at(-1), "speak:已經停下來了。");
});

test("新的指令取代目前的指令：語音停止", async () => {
  const { f, buddy, agent, say } = await workingBuddy();
  say("把 LINE 關掉");
  void speak(f, buddy);
  await flush();
  say("好");
  press(f, buddy);
  const before = stops(f);
  await buddy.recorded(audio());
  await flush();
  assert.equal(agent.cancelCalls, 1);
  assert.ok(stops(f) > before);
});

test("指令失敗：語音停止，顯示出錯", async () => {
  const { f, agent } = await workingBuddy();
  const before = stops(f);
  await agent.fail("連線中斷");
  assert.equal(f.view.state, "error");
  assert.equal(stops(f), before + 1);
});

test("選單的開新對話：語音停止，然後念「好，開始新的對話」", async () => {
  const { f, buddy, first } = await workingBuddy();
  const before = stops(f);
  await buddy.newConversation();
  await first;
  assert.ok(stops(f) > before);
  assert.equal(f.speech.now, "好，開始新的對話。");
});

test("確認點的問題完整念出：指令在問題念出時結束，問題也不會被停止", async () => {
  const { f, buddy, agent } = await workingBuddy();
  void buddy.askTeacher({ question: "要送出報名表嗎？", kind: "confirm" });
  await flush();
  assert.equal(f.speech.now, "要送出報名表嗎？");

  await agent.fail("連線中斷");
  assert.equal(f.speech.now, "要送出報名表嗎？");
  assert.equal(f.speech.log.at(-1), "speak:要送出報名表嗎？");
  assert.equal(f.view.state, "confirming");
});
