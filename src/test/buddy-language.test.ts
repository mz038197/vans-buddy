// 夥伴語言 (VC-73): it changes only 聽寫 and what Claude Code says in a 指令. The 夥伴's own text is always 繁體中文,
// and the computer voice speaks each sentence in its own language. Tested at the 夥伴核心 with fakes.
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

/** A started 夥伴 in English with an English 呼叫詞. `said.transcript` is what the teacher says next. */
async function englishBuddy(said: { transcript?: string; agent: FakeAgent }) {
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["buddy"], endPhrases: { send: [], newLine: [], clear: [] } });
  buddy.languageChanged("en");
  const started = buddy.start();
  await said.agent.ready();
  await started;
  return { f, buddy };
}
// ---- the 夥伴's own text is 繁體中文 in both 夥伴語言 ----

test("English：說 stop 停下指令時，泡泡、語音和指令紀錄都是繁體中文", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, fill in the form", agent };
  const { f, buddy } = await englishBuddy(said);
  const first = speak(f, buddy);
  await flush();

  said.transcript = "stop";
  await speak(f, buddy);
  await first;
  assert.equal(f.view.bubble, "已經停下來了。");
  assert.ok(f.spoken.includes("已經停下來了。"));
  assert.equal(buddy.history()[0].error, "已取消");
});

test("English：Claude Code 還在準備時，提示是繁體中文", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "buddy, close LINE", agent });
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["buddy"], endPhrases: { send: [], newLine: [], clear: [] } });
  buddy.languageChanged("en");
  const started = buddy.start();
  await speak(f, buddy);
  assert.equal(f.view.bubble, "我還在準備，請稍等一下。");
  await agent.ready();
  await started;
});

test("English：開新對話的回覆是繁體中文", async () => {
  const f = makeFakes({ agent: new FakeAgent(() => "ok") });
  const buddy = new Buddy(f.ports);
  buddy.languageChanged("en");
  await buddy.start();
  await buddy.newConversation();
  assert.equal(f.view.bubble, "好，開始新的對話。");
});

test("English：指令出錯時，錯誤訊息是繁體中文", async () => {
  const agent = new FakeAgent(() => {
    throw new Error("Tom.xlsx not found");
  });
  const f = makeFakes({ transcript: "buddy, open the grades of Tom", agent });
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["buddy"], endPhrases: { send: [], newLine: [], clear: [] } });
  buddy.languageChanged("en");
  await buddy.start();
  await speak(f, buddy);
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "Claude Code 出錯：Tom.xlsx not found");
});

test("English 的隱私模式：結果只顯示並念出「完成」", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the grades", agent };
  const { f, buddy } = await englishBuddy(said);
  buddy.settingsChanged({ privacyMode: true });
  const done = speak(f, buddy);
  await flush();
  await agent.reply("The grades of Tom are open.");
  await done;
  assert.equal(f.view.bubble, "完成");
  assert.deepEqual(f.spoken, ["完成"]);
});

test("English 的隱私模式：指令出錯時只顯示「失敗」，不顯示原因", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the grades of Tom", agent };
  const { f, buddy } = await englishBuddy(said);
  buddy.settingsChanged({ privacyMode: true });
  const running = speak(f, buddy);
  await flush();
  await agent.fail("Tom.xlsx not found");
  await running;
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "失敗");
});

test("English：指令照原文交給 Claude Code，並帶著 English", async () => {
  const agent = new FakeAgent(() => "Done, the site is open.");
  const said = { transcript: "buddy, open the class site", agent };
  const { f, buddy } = await englishBuddy(said);
  await speak(f, buddy);
  assert.deepEqual(agent.prompts, ["open the class site"]);
  assert.deepEqual(agent.promptLanguages, ["en"]);
});
