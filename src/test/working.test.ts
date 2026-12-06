// 工作中的喚醒鍵、進度和開新對話 (ticket #8), tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

/** A 夥伴 that runs the 指令 「幫我填好報名表」 and waits in Claude Code. */
async function workingBuddy(opts: { privacyMode?: boolean } = {}) {
  const agent = new FakeAgent();
  // The fake transcriber reads `said.transcript` at each call, so a test can change what the teacher says.
  const said: { transcript?: string; agent: FakeAgent } = { transcript: "夥伴，幫我填好報名表", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  if (opts.privacyMode) buddy.settingsChanged({ privacyMode: true });
  const started = buddy.start();
  await agent.ready();
  await started;
  const first = speak(f, buddy);
  await flush();
  return { f, buddy, agent, first, say: (text: string) => (said.transcript = text) };
}

/** The teacher holds the 喚醒鍵, speaks, and releases it. */
async function speak(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

test("工作中按喚醒鍵說「停」：取消目前的指令（ACP cancel），回到待命", async () => {
  const { f, buddy, agent, first, say } = await workingBuddy();
  assert.equal(f.view.state, "processing");

  say("停");
  await speak(f, buddy);
  await first;
  assert.equal(agent.cancelCalls, 1);
  assert.deepEqual(agent.prompts, ["幫我填好報名表"]);
  assert.equal(f.view.state, "idle");
  assert.equal(f.view.bubble, "已經停下來了。");
  assert.equal(buddy.history()[0].error, "已取消");
});

test("工作中按喚醒鍵說「繼續」：不取消，指令照常完成", async () => {
  const { f, buddy, agent, first, say } = await workingBuddy();
  say("繼續");
  await speak(f, buddy);
  assert.equal(f.view.state, "processing");
  assert.equal(agent.cancelCalls, 0);

  await agent.reply("報名表填好了");
  await first;
  assert.deepEqual(agent.prompts, ["幫我填好報名表"]);
  assert.equal(f.view.bubble, "報名表填好了");
  assert.equal(f.view.state, "idle");
});

test("工作中說其他指令：先問要不要中止；老師說「好」→ 取消並改做新指令", async () => {
  const { f, buddy, agent, first, say } = await workingBuddy();
  say("把 LINE 關掉");
  const switching = speak(f, buddy);
  await flush();
  assert.equal(f.view.state, "confirming");
  assert.equal(f.view.bubble, "要中止目前的工作，改做新的指令嗎？");
  assert.equal(f.spoken.at(-1), "要中止目前的工作，改做新的指令嗎？");
  assert.equal(agent.cancelCalls, 0);

  say("好");
  await speak(f, buddy);
  await flush();
  assert.equal(agent.cancelCalls, 1);
  assert.deepEqual(agent.prompts, ["幫我填好報名表", "把 LINE 關掉"]);
  assert.equal(f.view.state, "processing");

  await agent.reply("LINE 已關閉");
  await Promise.all([first, switching]);
  assert.equal(f.view.bubble, "LINE 已關閉");
  assert.equal(f.view.state, "idle");
  assert.equal(buddy.history()[1].error, "已取消");
  assert.equal(buddy.history()[0].result, "LINE 已關閉");
});

test("工作中說其他指令：老師說「不要」→ 不中止，新指令不送出", async () => {
  const { f, buddy, agent, first, say } = await workingBuddy();
  say("把 LINE 關掉");
  void speak(f, buddy);
  await flush();
  say("不要");
  await speak(f, buddy);
  await flush();
  assert.equal(agent.cancelCalls, 0);
  assert.equal(f.view.state, "processing");

  await agent.reply("報名表填好了");
  await first;
  assert.deepEqual(agent.prompts, ["幫我填好報名表"]);
  assert.equal(f.view.state, "idle");
});

test("「停止播放音樂」是新的指令，不是「停」：先問要不要中止", async () => {
  const { f, buddy, agent, say } = await workingBuddy();
  say("停止播放音樂");
  void speak(f, buddy);
  await flush();
  assert.equal(agent.cancelCalls, 0);
  assert.equal(f.view.state, "confirming");
});

// VC-68: English and Chinese both work, whatever the 夥伴語言.
for (const phrase of ["stop", "Stop.", "cancel", "Never mind", "forget it!", "夥伴，stop"])
  test(`工作中說英文的停止「${phrase}」：取消目前的指令`, async () => {
    const { f, buddy, agent, first, say } = await workingBuddy();
    say(phrase);
    await speak(f, buddy);
    await first;
    assert.equal(agent.cancelCalls, 1);
    assert.equal(f.view.state, "idle");
  });

for (const phrase of ["go on", "Continue.", "keep going", "Go on!"])
  test(`工作中說英文的繼續「${phrase}」：不取消，指令照常進行`, async () => {
    const { f, buddy, agent, say } = await workingBuddy();
    say(phrase);
    await speak(f, buddy);
    assert.equal(agent.cancelCalls, 0);
    assert.equal(f.view.state, "processing");
  });

test("「stop the music」是新的指令，不是停止：先問要不要中止", async () => {
  const { f, buddy, agent, say } = await workingBuddy();
  say("stop the music");
  void speak(f, buddy);
  await flush();
  assert.equal(agent.cancelCalls, 0);
  assert.equal(f.view.state, "confirming");
});

test("工作中按喚醒鍵後說話太短或聽不到：當作繼續", async () => {
  const { f, buddy, agent, say } = await workingBuddy();
  say("");
  await speak(f, buddy);
  assert.equal(agent.cancelCalls, 0);
  assert.equal(f.view.state, "processing");
});

test("老師說話時指令剛好做完：結果記在紀錄裡；說「繼續」後回到待命", async () => {
  const { f, buddy, agent, first, say } = await workingBuddy();
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  await agent.reply("報名表填好了");
  await first;
  assert.equal(f.view.state, "listening");
  assert.equal(buddy.history()[0].result, "報名表填好了");

  say("繼續");
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.equal(f.view.state, "idle");
  assert.equal(agent.cancelCalls, 0);
});

for (const phrase of ["開新對話", "清除對話。"]) {
  test(`說「${phrase}」：不送給 Claude Code，建立新的對話`, async () => {
    const agent = new FakeAgent((t) => `好：${t}`);
    const said: { transcript?: string; agent: FakeAgent } = { transcript: "夥伴，把 LINE 關掉", agent };
    const f = makeFakes(said);
    const buddy = new Buddy(f.ports);
    await buddy.start();
    await speak(f, buddy);
    said.transcript = `夥伴，${phrase}`;
    await speak(f, buddy);
    assert.deepEqual(agent.prompts, ["把 LINE 關掉"]);
    assert.equal(agent.newConversationCalls, 1);
    assert.equal(f.view.bubble, "好，開始新的對話。");
    assert.equal(f.view.state, "idle");
  });
}

test("選單的開新對話（工作中）：取消目前的指令，不說「停下來了」，建立新的對話", async () => {
  const { f, buddy, agent, first } = await workingBuddy();
  await buddy.newConversation();
  await first;
  assert.equal(agent.cancelCalls, 1);
  assert.equal(agent.newConversationCalls, 1);
  assert.equal(f.view.bubble, "好，開始新的對話。");
  assert.equal(f.view.state, "idle");
});

test("確認中選開新對話：問題當作不同意（已取消）結束", async () => {
  const { buddy } = await workingBuddy();
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm" });
  await buddy.newConversation();
  assert.deepEqual(await answer, { kind: "disagree", reason: "cancelled" });
});

test("反問之後直接回答「對」：送到同一個對話，不開新對話", async () => {
  const agent = new FakeAgent((t) => (t === "把那個關掉" ? "你是說 LINE 嗎？" : "LINE 已關閉"));
  const said: { transcript?: string; agent: FakeAgent } = { transcript: "夥伴，把那個關掉", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  await buddy.start();
  await speak(f, buddy);
  assert.equal(f.view.bubble, "你是說 LINE 嗎？");
  said.transcript = "夥伴，對";
  await speak(f, buddy);
  said.transcript = "夥伴，把剛剛那個關掉";
  await speak(f, buddy);
  assert.deepEqual(agent.prompts, ["把那個關掉", "對", "把剛剛那個關掉"]);
  assert.equal(agent.newConversationCalls, 0);
});
