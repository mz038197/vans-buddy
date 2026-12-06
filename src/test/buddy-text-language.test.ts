// 夥伴語言 (VC-72): the 夥伴's own text follows the 夥伴語言. Tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { buddyText } from "../core/text";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

/** The teacher holds the 喚醒鍵, speaks, and releases it. */
async function speak(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

/** A started 夥伴 with an English 呼叫詞. `said.transcript` is what the teacher says next. */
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

test("English：說 stop 停下指令時，泡泡和語音是英文，新的指令紀錄是 Cancelled", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, fill in the form", agent };
  const { f, buddy } = await englishBuddy(said);
  const first = speak(f, buddy);
  await flush();

  said.transcript = "stop";
  await speak(f, buddy);
  await first;
  assert.equal(f.view.bubble, "Stopped.");
  assert.ok(f.spoken.includes("Stopped."));
  assert.equal(buddy.history()[0].error, "Cancelled");
});

test("English：Claude Code 還在準備時，提示是英文", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "buddy, close LINE", agent });
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["buddy"], endPhrases: { send: [], newLine: [], clear: [] } });
  buddy.languageChanged("en");
  const started = buddy.start();
  await speak(f, buddy);
  assert.equal(f.view.bubble, "I am still getting ready. Please wait.");
  await agent.ready();
  await started;
});

test("English 的隱私模式：結果只顯示並念出 Done", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the grades", agent };
  const { f, buddy } = await englishBuddy(said);
  buddy.settingsChanged({ privacyMode: true });
  const done = speak(f, buddy);
  await flush();
  await agent.reply("The grades of Tom are open.");
  await done;
  assert.equal(f.view.bubble, "Done");
  assert.deepEqual(f.spoken, ["Done"]);
});

test("English 的隱私模式：指令出錯時只顯示 Failed，不顯示原因", async () => {
  const agent = new FakeAgent(() => {
    throw new Error("Tom.xlsx not found");
  });
  const said = { transcript: "buddy, open the grades of Tom", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["buddy"], endPhrases: { send: [], newLine: [], clear: [] } });
  buddy.languageChanged("en");
  await buddy.start();
  buddy.settingsChanged({ privacyMode: true });
  await speak(f, buddy);
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "Failed");
});

test("改成 English 以後，舊的指令紀錄不變，新的項目用 English", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "夥伴，幫我填好報名表", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;

  let running = speak(f, buddy);
  await flush();
  said.transcript = "停";
  await speak(f, buddy);
  await running;
  assert.equal(buddy.history()[0].error, "已取消");

  buddy.languageChanged("en");
  said.transcript = "夥伴，再填一次";
  running = speak(f, buddy);
  await flush();
  said.transcript = "stop";
  await speak(f, buddy);
  await running;
  const errors = buddy.history().map((c) => c.error);
  assert.ok(errors.includes("已取消"));
  assert.ok(errors.includes("Cancelled"));
});

test("English：開新對話的回覆是英文", async () => {
  const agent = new FakeAgent(() => "ok");
  const f = makeFakes({ agent });
  const buddy = new Buddy(f.ports);
  buddy.languageChanged("en");
  await buddy.start();
  await buddy.newConversation();
  assert.equal(f.view.bubble, "OK. A new conversation starts.");
});

/** Every string of a text, with sample values for the sentences that take values. */
function allStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return [String(value("x", "y"))];
  if (value && typeof value === "object") return Object.values(value).flatMap(allStrings);
  return [];
}

test("English 的文字沒有中文，而且和繁體中文的句子一樣多", () => {
  const zh = allStrings(buddyText("zh-TW"));
  const en = allStrings(buddyText("en"));
  assert.equal(en.length, zh.length);
  for (const s of en) assert.doesNotMatch(s, /\p{Script=Han}/u, s);
});

test("English：指令出錯時，錯誤訊息是英文", async () => {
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
  assert.equal(f.view.bubble, "Claude Code error: Tom.xlsx not found");
});

// A 指令 keeps the 夥伴語言 it started with: a change during the 指令 applies to the next one.

test("指令中途改成繁體中文：停下時，泡泡和指令紀錄仍是 English", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, fill in the form", agent };
  const { f, buddy } = await englishBuddy(said);
  const first = speak(f, buddy);
  await flush();
  buddy.languageChanged("zh-TW");

  said.transcript = "stop";
  await speak(f, buddy);
  await first;
  assert.equal(f.view.bubble, "Stopped.");
  assert.equal(buddy.history()[0].error, "Cancelled");
});

test("指令中途改成繁體中文：出錯時，錯誤訊息仍是 English", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the grades of Tom", agent };
  const { f, buddy } = await englishBuddy(said);
  const running = speak(f, buddy);
  await flush();
  buddy.languageChanged("zh-TW");
  await agent.fail("Tom.xlsx not found");
  await running;
  assert.equal(f.view.bubble, "Claude Code error: Tom.xlsx not found");
});

test("隱私模式下指令中途改成繁體中文：結果仍只顯示 Done", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the grades", agent };
  const { f, buddy } = await englishBuddy(said);
  buddy.settingsChanged({ privacyMode: true });
  const running = speak(f, buddy);
  await flush();
  buddy.languageChanged("zh-TW");
  await agent.reply("The grades of Tom are open.");
  await running;
  assert.equal(f.view.bubble, "Done");
});

test("隱私模式下指令中途改成繁體中文：出錯時仍只顯示 Failed", async () => {
  const agent = new FakeAgent();
  const said = { transcript: "buddy, open the grades of Tom", agent };
  const { f, buddy } = await englishBuddy(said);
  buddy.settingsChanged({ privacyMode: true });
  const running = speak(f, buddy);
  await flush();
  buddy.languageChanged("zh-TW");
  await agent.fail("Tom.xlsx not found");
  await running;
  assert.equal(f.view.bubble, "Failed");
});
