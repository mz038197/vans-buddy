// 夥伴一邊念旁白一邊做事 (VC-10), tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy, STILL_STARTING } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

/** A 夥伴 that runs the 指令 「畫一隻貓」 and waits in Claude Code. */
async function workingBuddy(opts: { privacyMode?: boolean; voiceReplies?: boolean } = {}) {
  const agent = new FakeAgent();
  const said: { transcript?: string; agent: FakeAgent } = { transcript: "畫一隻貓", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  buddy.settingsChanged(opts);
  const started = buddy.start();
  await agent.ready();
  await started;
  const first = speak(f, buddy);
  await flush();
  return { f, buddy, agent, first, speech: f.speech, say: (text: string) => (said.transcript = text) };
}

/** The teacher holds the 喚醒鍵, speaks, and releases it. */
async function speak(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

test("旁白：泡泡顯示最新的旁白，並念出來；第一句旁白之前泡泡顯示指令", async () => {
  const { f, agent, speech } = await workingBuddy();
  agent.step("列出視窗");
  agent.step("讀取畫面");
  agent.step("找按鈕");
  assert.equal(f.view.bubble, "畫一隻貓");
  agent.narrate("正在打開小畫家。");
  assert.equal(f.view.bubble, "正在打開小畫家。");
  assert.equal(speech.now, "正在打開小畫家。");
  agent.step("打開小畫家");
  assert.equal(f.view.bubble, "正在打開小畫家。");
});

test("第一句旁白之前，泡泡一直顯示指令，超過 5 秒也不收起", async () => {
  const { f, agent } = await workingBuddy();
  f.clock.advance(6000);
  assert.equal(f.view.bubble, "畫一隻貓");
  agent.step("列出視窗");
  f.clock.advance(30_000);
  assert.equal(f.view.bubble, "畫一隻貓");
});

test("確認點結束、指令繼續：泡泡顯示老師的回答，不顯示問題前的旁白", async () => {
  const { f, buddy, agent, say } = await workingBuddy();
  agent.narrate("正在填寫表單。");
  agent.narrate("正在檢查內容。");
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm" });
  say("好");
  await speak(f, buddy);
  assert.deepEqual(await answer, { kind: "agree" });
  assert.equal(f.view.state, "processing");
  assert.equal(f.view.bubble, "好");
});

test("反問結束、指令繼續、還沒有旁白：泡泡顯示老師的回答，直到下一句旁白", async () => {
  const { f, buddy, say } = await workingBuddy();
  const answer = buddy.askTeacher({ question: "要畫哪一種貓？", kind: "ask_back" });
  say("橘貓");
  await speak(f, buddy);
  assert.deepEqual(await answer, { kind: "reply", text: "橘貓" });
  assert.equal(f.view.bubble, "橘貓");
  f.clock.advance(6000);
  assert.equal(f.view.bubble, "橘貓");
});

test("隱私模式：確認點結束後泡泡不顯示指令", async () => {
  const { f, buddy, say } = await workingBuddy({ privacyMode: true });
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm" });
  say("好");
  await speak(f, buddy);
  await answer;
  assert.equal(f.view.bubble, null);
});

test("隱私模式：反問結束後泡泡不顯示老師的回答", async () => {
  const { f, buddy, say } = await workingBuddy({ privacyMode: true });
  const answer = buddy.askTeacher({ question: "要畫哪一種貓？", kind: "ask_back" });
  say("橘貓");
  await speak(f, buddy);
  await answer;
  assert.equal(f.view.bubble, null);
});

test("旁白排隊：一次念一句，不切斷；最多留最新的一句等著，舊的跳過", async () => {
  const { agent, speech } = await workingBuddy();
  const logStart = speech.log.length;
  agent.narrate("正在打開小畫家。");
  agent.narrate("正在設定畫布。");
  agent.narrate("正在選紅色。");
  assert.equal(speech.now, "正在打開小畫家。");
  assert.deepEqual(speech.spoken, ["正在打開小畫家。"]);

  speech.end();
  await flush();
  assert.equal(speech.now, "正在選紅色。");
  speech.end();
  await flush();
  assert.equal(speech.now, null);
  assert.deepEqual(speech.spoken, ["正在打開小畫家。", "正在選紅色。"]);
  assert.ok(!speech.log.slice(logStart).includes("stop"));
});

test("結果等正在念的旁白念完，丟掉等著的旁白，再念；結果只有最後一段話", async () => {
  const { f, buddy, agent, first, speech } = await workingBuddy();
  agent.narrate("正在打開小畫家。");
  agent.step("打開小畫家");
  agent.narrate("正在畫貓。");
  agent.step("畫圖");
  await agent.reply("畫好了。");
  await first;
  assert.equal(f.view.bubble, "畫好了。");
  assert.equal(speech.now, "正在打開小畫家。");

  speech.end();
  await flush();
  assert.equal(speech.now, "畫好了。");
  speech.end();
  await flush();
  assert.deepEqual(speech.spoken, ["正在打開小畫家。", "畫好了。"]);
  assert.equal(buddy.history()[0].result, "畫好了。");
});

for (const kind of ["confirm", "ask_back"] as const) {
  test(`${kind === "confirm" ? "確認點" : "反問"}的問題等正在念的旁白念完，丟掉等著的旁白；旁白不切斷問題`, async () => {
    const { f, buddy, agent, speech } = await workingBuddy();
    agent.narrate("正在填寫表單。");
    agent.narrate("正在檢查內容。");
    void buddy.askTeacher({ question: "要送出嗎？", kind });
    assert.equal(f.view.bubble, "要送出嗎？");
    assert.equal(speech.now, "正在填寫表單。");

    speech.end();
    await flush();
    assert.equal(speech.now, "要送出嗎？");
    agent.narrate("正在等老師。");
    assert.equal(speech.now, "要送出嗎？");
    assert.equal(f.view.bubble, "要送出嗎？");
    speech.end();
    await flush();
    assert.deepEqual(speech.spoken, ["正在填寫表單。", "要送出嗎？"]);
  });
}

test("隱私模式：旁白不顯示也不念；結果還是「完成」", async () => {
  const { f, agent, first, speech } = await workingBuddy({ privacyMode: true });
  agent.narrate("正在打開成績表。");
  agent.step("打開 Excel");
  assert.equal(f.view.bubble, null);
  assert.deepEqual(speech.spoken, []);
  await agent.reply("成績表打開了。");
  await first;
  assert.equal(f.view.bubble, "完成");
  assert.deepEqual(speech.spoken, ["完成"]);
});

test("「念出一般回覆」關閉：旁白只顯示，不念", async () => {
  const { f, agent, speech } = await workingBuddy({ voiceReplies: false });
  agent.narrate("正在打開小畫家。");
  assert.equal(f.view.bubble, "正在打開小畫家。");
  assert.deepEqual(speech.spoken, []);
});

test("指令紀錄依順序記下旁白和步驟", async () => {
  const { buddy, agent, first, f } = await workingBuddy();
  agent.step("列出視窗");
  f.clock.advance(1000);
  agent.narrate("正在打開小畫家。");
  agent.step("打開小畫家");
  agent.narrate("正在畫貓。");
  agent.step("畫圖");
  await agent.reply("畫好了。");
  await first;
  const entries = buddy.history()[0].entries.map((e) => (e.kind === "narration" ? `旁白:${e.text}` : e.title));
  assert.deepEqual(entries, ["列出視窗", "旁白:正在打開小畫家。", "打開小畫家", "旁白:正在畫貓。", "畫圖"]);
});

/** One 旁白 speaks and one waits. */
function twoNarrations(agent: FakeAgent) {
  agent.narrate("正在打開小畫家。");
  agent.narrate("正在畫貓。");
}

test("工作中按喚醒鍵：語音立刻停，等著的旁白清掉，聽的時候旁白不念也不顯示", async () => {
  const { f, buddy, agent, speech } = await workingBuddy();
  twoNarrations(agent);
  buddy.wakeKeyDown();
  assert.equal(speech.now, null);
  agent.narrate("正在選顏色。");
  await flush();
  assert.equal(f.view.state, "listening");
  assert.equal(f.view.bubble, null);
  assert.deepEqual(speech.spoken, ["正在打開小畫家。"]);
});

test("說「停」：語音立刻停，等著的旁白清掉，只念「已經停下來了。」", async () => {
  const { f, buddy, agent, first, speech, say } = await workingBuddy();
  twoNarrations(agent);
  say("停");
  await speak(f, buddy);
  await first;
  await flush();
  assert.equal(speech.now, "已經停下來了。");
  speech.end();
  await flush();
  assert.deepEqual(speech.spoken, ["正在打開小畫家。", "已經停下來了。"]);
});

test("新指令取代舊指令：舊指令等著的旁白清掉，不再念", async () => {
  const { f, buddy, agent, first, speech, say } = await workingBuddy();
  twoNarrations(agent);
  say("把 LINE 關掉");
  const switching = speak(f, buddy);
  await flush();
  speech.end(); // the 確認點 question ends
  await flush();
  say("好");
  await speak(f, buddy);
  await flush();
  assert.deepEqual(agent.prompts, ["畫一隻貓", "把 LINE 關掉"]);
  agent.narrate("正在關掉 LINE。");
  assert.equal(speech.now, "正在關掉 LINE。");
  speech.end();
  await flush();
  assert.equal(speech.now, null);
  assert.ok(!speech.spoken.includes("正在畫貓。"));
  await agent.reply("LINE 關掉了。");
  await Promise.all([first, switching]);
});

test("指令失敗：語音立刻停，等著的旁白清掉，顯示出錯", async () => {
  const { f, agent, first, speech } = await workingBuddy();
  twoNarrations(agent);
  await agent.fail("連線中斷");
  await first;
  assert.equal(speech.now, null);
  assert.equal(f.view.state, "error");
  speech.end();
  await flush();
  assert.deepEqual(speech.spoken, ["正在打開小畫家。"]);
});

test("開新對話：語音立刻停，等著的旁白清掉", async () => {
  const { buddy, agent, first, speech } = await workingBuddy();
  twoNarrations(agent);
  await buddy.newConversation();
  await first;
  assert.equal(speech.now, "好，開始新的對話。");
  speech.end();
  await flush();
  assert.deepEqual(speech.spoken, ["正在打開小畫家。", "好，開始新的對話。"]);
});

test("準備中連按喚醒鍵：「我還在準備」只念一次，不會一直排隊", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ agent });
  const buddy = new Buddy(f.ports);
  void buddy.start();
  for (let i = 0; i < 3; i++) {
    buddy.wakeKeyDown();
    buddy.wakeKeyUp();
  }
  assert.equal(f.speech.now, STILL_STARTING);
  f.speech.end();
  await flush();
  assert.equal(f.speech.now, null);
  assert.deepEqual(f.speech.spoken, [STILL_STARTING]);
});
