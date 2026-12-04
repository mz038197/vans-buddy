// 指令進行中也能聽寫 (VC-47), tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

/** A 夥伴 that runs the 指令 「幫我打開課程網站」 and waits in Claude Code. */
async function workingBuddy(opts: { transcript?: string; failPaste?: string } = {}) {
  const agent = new FakeAgent();
  const said: { transcript?: string; agent: FakeAgent; failPaste?: string } = { transcript: "幫我打開課程網站", agent, failPaste: opts.failPaste };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  buddy.click();
  f.clock.advance(2000);
  buddy.click();
  const command = buddy.recorded(audio());
  await flush();
  said.transcript = opts.transcript ?? "今天的作業是第三章";
  return { f, buddy, agent, command, say: (text: string) => (said.transcript = text) };
}

/** Start 聽寫 and speak for 2 s. The audio is not delivered yet. */
function startDictation(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.earphoneDoublePress();
  f.clock.advance(2000);
  buddy.speechEnded();
}

test("指令進行中耳機鍵按兩下：開始聽寫，貼上文字，指令不取消也不改變，夥伴回到處理中並顯示指令的工作", async () => {
  const { f, buddy, agent, command } = await workingBuddy();
  agent.narrate("我先打開 Chrome。");
  assert.equal(f.view.state, "processing");

  buddy.earphoneDoublePress();
  assert.equal(f.view.state, "dictating");
  assert.equal(f.view.bubble, null);
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());

  assert.deepEqual(f.pasted, ["今天的作業是第三章"]);
  assert.equal(f.view.state, "processing");
  assert.equal(f.view.bubble, "我先打開 Chrome。");
  assert.equal(agent.cancelCalls, 0);
  assert.deepEqual(agent.prompts, ["幫我打開課程網站"]);

  await agent.reply("課程網站打開了");
  await command;
  assert.equal(f.view.bubble, "課程網站打開了");
  assert.equal(f.view.state, "idle");
  assert.equal(buddy.history()[0]!.result, "課程網站打開了");
});

test("指令進行中聽寫：聲音停下來；聽寫時來的旁白不念也不顯示，聽寫後泡泡顯示最新的旁白", async () => {
  const { f, buddy, agent } = await workingBuddy();
  agent.narrate("我先打開 Chrome。");
  assert.equal(f.speech.now, "我先打開 Chrome。");

  buddy.earphoneDoublePress();
  assert.equal(f.speech.now, null);
  agent.narrate("我找到課程網站了。");
  f.clock.advance(2000);
  buddy.speechEnded();
  agent.narrate("我打開課程網站。");
  assert.equal(f.speech.now, null);
  assert.equal(f.view.bubble, null);
  await buddy.recorded(audio());

  assert.deepEqual(f.spoken, ["我先打開 Chrome。"]);
  assert.equal(f.view.bubble, "我打開課程網站。");
  assert.equal(f.view.state, "processing");
  const narrations = buddy.history()[0]!.entries.filter((e) => e.kind === "narration").map((e) => e.kind === "narration" && e.text);
  assert.deepEqual(narrations, ["我先打開 Chrome。", "我找到課程網站了。", "我打開課程網站。"]);
});

test("指令在聽寫時完成：聽寫不被打斷，貼上後才顯示並念出結果，回到待命", async () => {
  const { f, buddy, agent, command } = await workingBuddy();
  startDictation(f, buddy);
  assert.equal(f.view.state, "processing");

  await agent.reply("課程網站打開了");
  await command;
  assert.equal(f.view.bubble, null);
  assert.deepEqual(f.spoken, []);
  assert.equal(buddy.history()[0]!.result, "課程網站打開了");

  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["今天的作業是第三章"]);
  assert.equal(f.view.bubble, "課程網站打開了");
  assert.deepEqual(f.spoken, ["課程網站打開了"]);
  assert.equal(f.view.state, "idle");
});

test("指令在聽寫時出錯：貼上後才顯示出錯", async () => {
  const { f, buddy, agent, command } = await workingBuddy();
  buddy.earphoneDoublePress();
  await agent.fail("連線中斷");
  await command;
  assert.equal(f.view.state, "dictating");

  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["今天的作業是第三章"]);
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "Claude Code 出錯：連線中斷");
});
