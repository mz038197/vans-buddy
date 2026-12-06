// 確認點和反問 (ticket #7), tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

/** A 夥伴 that runs a 指令 and waits in Claude Code, so a question can come in. */
async function busyBuddy() {
  const agent = new FakeAgent();
  // The fake transcriber reads `said.transcript` at each call, so a test can change what the teacher says.
  const said: { transcript?: string; agent: FakeAgent } = { transcript: "夥伴，幫我填好報名表", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  const done = answerByVoice(f, buddy);
  await flush();
  return { f, buddy, agent, done, say: (text: string) => (said.transcript = text) };
}

/** The teacher holds the 喚醒鍵, speaks, and releases it. */
async function answerByVoice(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

test("確認點：念出問題、圖案進入確認中；老師說「好」→ 回傳同意", async () => {
  const { f, buddy, say } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "表單填好了，要送出嗎？", kind: "confirm" });
  assert.equal(f.view.state, "confirming");
  assert.equal(f.view.bubble, "表單填好了，要送出嗎？");
  assert.deepEqual(f.spoken.at(-1), "表單填好了，要送出嗎？");

  say("好");
  await answerByVoice(f, buddy);
  assert.deepEqual(await answer, { kind: "agree" });
  assert.equal(f.view.state, "processing");
});

test("確認點：老師說「不要」→ 回傳不同意，問題收起，回到處理中，泡泡顯示老師的回答", async () => {
  const { f, buddy, say } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "要送出表單嗎？", kind: "confirm" });
  say("不要");
  await answerByVoice(f, buddy);
  assert.deepEqual(await answer, { kind: "disagree", reason: "said" });
  assert.equal(f.view.state, "processing");
  assert.equal(f.view.bubble, "不要");
});

test("確認點：聽不清楚時再問一次，不猜；第二次說「可以」才回傳同意", async () => {
  const { f, buddy, say } = await busyBuddy();
  let settled = false;
  const answer = buddy.askTeacher({ question: "要刪除這個檔案嗎？", kind: "confirm" });
  void answer.then(() => (settled = true));

  say("嗯那個我想一下");
  await answerByVoice(f, buddy);
  await flush();
  assert.equal(settled, false);
  assert.equal(f.view.state, "confirming");
  assert.equal(f.view.bubble, "我沒聽清楚。要刪除這個檔案嗎？");
  assert.equal(f.spoken.at(-1), "我沒聽清楚。要刪除這個檔案嗎？");

  say("可以");
  await answerByVoice(f, buddy);
  assert.deepEqual(await answer, { kind: "agree" });
});

// VC-68: English and Chinese answers both work, whatever the 夥伴語言.
for (const said of ["yes", "Yes!", "sure", "OK.", "go ahead", "Sure, go ahead."])
  test(`確認點：老師說英文的同意「${said}」→ 回傳同意`, async () => {
    const { f, buddy, say } = await busyBuddy();
    const answer = buddy.askTeacher({ question: "要送出表單嗎？", kind: "confirm" });
    say(said);
    await answerByVoice(f, buddy);
    assert.deepEqual(await answer, { kind: "agree" });
  });

for (const said of ["no", "No.", "don't", "Don't do it", "not now", "no, ok", "OK, no", "好，don't"])
  test(`確認點：老師說英文或混合的不同意「${said}」→ 回傳不同意`, async () => {
    const { f, buddy, say } = await busyBuddy();
    const answer = buddy.askTeacher({ question: "要送出表單嗎？", kind: "confirm" });
    say(said);
    await answerByVoice(f, buddy);
    assert.deepEqual(await answer, { kind: "disagree", reason: "said" });
  });

for (const said of ["maybe", "let me think", "hmm"])
  test(`確認點：不清楚的英文回答「${said}」→ 再問一次，不猜`, async () => {
    const { f, buddy, say } = await busyBuddy();
    let settled = false;
    const answer = buddy.askTeacher({ question: "要刪除這個檔案嗎？", kind: "confirm" });
    void answer.then(() => (settled = true));
    say(said);
    await answerByVoice(f, buddy);
    await flush();
    assert.equal(settled, false);
    assert.equal(f.view.bubble, "我沒聽清楚。要刪除這個檔案嗎？");
  });

test("確認點：轉錄失敗或錄音太短也算聽不清楚，再問一次", async () => {
  const { f, buddy } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "要關掉沒存檔的文件嗎？", kind: "confirm" });
  buddy.wakeKeyDown();
  f.clock.advance(100);
  buddy.wakeKeyUp();
  buddy.wakeKeyDown(); // short press toggles: a 200 ms recording
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.equal(f.view.state, "confirming");
  assert.match(f.view.bubble ?? "", /^我沒聽清楚。/);
  f.clock.advance(60_000);
  assert.deepEqual(await answer, { kind: "disagree", reason: "timeout" });
});

test("確認點：60 秒沒有回答 → 回傳不同意", async () => {
  const { f, buddy } = await busyBuddy();
  let settled = false;
  const answer = buddy.askTeacher({ question: "要付款嗎？", kind: "confirm" });
  void answer.then(() => (settled = true));
  f.clock.advance(59_000);
  await flush();
  assert.equal(settled, false);
  assert.equal(f.view.state, "confirming");
  f.clock.advance(1_000);
  assert.deepEqual(await answer, { kind: "disagree", reason: "timeout" });
  assert.equal(f.view.state, "processing");
});

test("確認點：老師開始回答後，60 秒的計時停止", async () => {
  const { f, buddy, say } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm" });
  f.clock.advance(58_000);
  buddy.wakeKeyDown();
  f.clock.advance(5_000);
  buddy.wakeKeyUp();
  say("好的");
  await buddy.recorded(audio());
  assert.deepEqual(await answer, { kind: "agree" });
});

test("確認點：一般語音回覆關掉、隱私模式開著時，問題仍然顯示並念出", async () => {
  const { f, buddy } = await busyBuddy();
  buddy.settingsChanged({ voiceReplies: false, privacyMode: true });
  const before = f.spoken.length;
  void buddy.askTeacher({ question: "要用老師的帳號發文嗎？", kind: "confirm" });
  assert.equal(f.view.bubble, "要用老師的帳號發文嗎？");
  assert.deepEqual(f.spoken.slice(before), ["要用老師的帳號發文嗎？"]);
});

test("確認點：用滑鼠點圖案也能回答", async () => {
  const { f, buddy, say } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm" });
  buddy.click();
  assert.equal(f.view.state, "listening");
  f.clock.advance(1200);
  buddy.click();
  say("不行");
  await buddy.recorded(audio());
  assert.deepEqual(await answer, { kind: "disagree", reason: "said" });
});

test("確認點的回答不會變成新的指令送給 Claude Code", async () => {
  const { f, buddy, agent, say } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm" });
  say("好");
  await answerByVoice(f, buddy);
  await answer;
  assert.deepEqual(agent.prompts, ["幫我填好報名表"]);
});

test("反問：回傳老師說的話", async () => {
  const { f, buddy, say } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "要關哪一個 Chrome 視窗？", kind: "ask_back" });
  assert.equal(f.view.state, "confirming");
  assert.equal(f.spoken.at(-1), "要關哪一個 Chrome 視窗？");
  say("有 YouTube 的那個");
  await answerByVoice(f, buddy);
  assert.deepEqual(await answer, { kind: "reply", text: "有 YouTube 的那個" });
  assert.equal(f.view.state, "processing");
  assert.equal(f.view.bubble, "有 YouTube 的那個");
});

test("回答後泡泡顯示老師的回答，不顯示問題前的舊旁白；下一句旁白再取代它", async () => {
  const { f, buddy, agent, say } = await busyBuddy();
  agent.narrate("正在找視窗。");
  await flush();
  const answer = buddy.askTeacher({ question: "要關哪一個 Chrome 視窗？", kind: "ask_back" });
  say("有 YouTube 的那個");
  await answerByVoice(f, buddy);
  await answer;
  assert.equal(f.view.bubble, "有 YouTube 的那個");
  agent.narrate("正在關掉視窗。");
  await flush();
  assert.equal(f.view.bubble, "正在關掉視窗。");
});

test("Claude Code 取消呼叫時，問題結束並回傳不同意", async () => {
  const { f, buddy } = await busyBuddy();
  const abort = new AbortController();
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm", signal: abort.signal });
  abort.abort();
  assert.deepEqual(await answer, { kind: "disagree", reason: "cancelled" });
  assert.equal(f.view.state, "processing");
});

test("一次只問一個問題：第二個問題等第一個回答後才問", async () => {
  const { f, buddy, say } = await busyBuddy();
  const first = buddy.askTeacher({ question: "第一題？", kind: "confirm" });
  const second = buddy.askTeacher({ question: "第二題？", kind: "confirm" });
  assert.equal(f.view.bubble, "第一題？");
  say("好");
  await answerByVoice(f, buddy);
  assert.deepEqual(await first, { kind: "agree" });
  assert.equal(f.view.bubble, "第二題？");
  assert.equal(f.view.state, "confirming");
  say("不要");
  await answerByVoice(f, buddy);
  assert.deepEqual(await second, { kind: "disagree", reason: "said" });
});

test("指令結束後回到待命", async () => {
  const { f, buddy, agent, done, say } = await busyBuddy();
  const answer = buddy.askTeacher({ question: "要送出嗎？", kind: "confirm" });
  say("不要");
  await answerByVoice(f, buddy);
  await answer;
  await agent.reply("沒有送出表單。");
  await done;
  assert.equal(f.view.state, "idle");
  assert.equal(f.view.bubble, "沒有送出表單。");
});
