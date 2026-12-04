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
