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

// ---- the computer voice speaks each sentence in its own language ----

test("English：Claude Code 的回覆用英文語音念", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the class site", agent };
  const { f, buddy } = await englishBuddy(said);
  const running = speak(f, buddy);
  await flush();
  await agent.reply("The class site is open.");
  await running;
  assert.deepEqual(f.speech.said, [{ text: "The class site is open.", language: "en" }]);
});

test("English：旁白用英文語音念，停下時夥伴的「已經停下來了。」用中文語音念", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, draw a cat", agent };
  const { f, buddy } = await englishBuddy(said);
  const running = speak(f, buddy);
  await flush();
  agent.narrate("Opening Paint.");
  agent.step("open Paint");
  f.speech.end();
  said.transcript = "stop";
  await speak(f, buddy);
  await running;
  assert.deepEqual(f.speech.said, [
    { text: "Opening Paint.", language: "en" },
    { text: "已經停下來了。", language: "zh-TW" },
  ]);
});

test("English 的隱私模式：「完成」用中文語音念", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the grades", agent };
  const { f, buddy } = await englishBuddy(said);
  buddy.settingsChanged({ privacyMode: true });
  const running = speak(f, buddy);
  await flush();
  await agent.reply("The grades of Tom are open.");
  await running;
  assert.deepEqual(f.speech.said, [{ text: "完成", language: "zh-TW" }]);
});

test("English：Claude Code 最後沒有說話時，夥伴用中文語音念「完成了。」", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, close LINE", agent };
  const { f, buddy } = await englishBuddy(said);
  const running = speak(f, buddy);
  await flush();
  await agent.reply("");
  await running;
  assert.equal(f.view.bubble, "完成了。");
  assert.deepEqual(f.speech.said, [{ text: "完成了。", language: "zh-TW" }]);
  assert.equal(buddy.history()[0].result, "完成了。");
});

test("English：Claude Code 的確認點用英文語音念；聽不清楚時，「我沒聽清楚。」用中文語音念", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, send the form", agent };
  const { f, buddy } = await englishBuddy(said);
  void speak(f, buddy);
  await flush();
  const answer = buddy.askTeacher({ question: "Send the form?", kind: "confirm" });
  assert.deepEqual(f.speech.said, [{ text: "Send the form?", language: "en" }]);

  f.speech.end();
  said.transcript = "hmm";
  await speak(f, buddy);
  assert.equal(f.view.bubble, "我沒聽清楚。Send the form?");
  f.speech.end();
  await flush();
  assert.deepEqual(f.speech.said.slice(1), [
    { text: "我沒聽清楚。", language: "zh-TW" },
    { text: "Send the form?", language: "en" },
  ]);

  said.transcript = "yes";
  await speak(f, buddy);
  assert.deepEqual(await answer, { kind: "agree" });
});

test("English：權限開關的確認點是夥伴自己的話，用中文語音念", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, run the script", agent };
  const { f, buddy } = await englishBuddy(said);
  buddy.permissionsChanged({ commands: false });
  void speak(f, buddy);
  await flush();
  void buddy.permissionRequest({ tool: "Bash", options: [{ optionId: "a", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }] });
  await flush();
  assert.deepEqual(f.speech.said, [{ text: "「執行指令」被關掉了，要臨時允許一次嗎？", language: "zh-TW" }]);
});
