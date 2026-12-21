// 新版（通話）: one 對話 over many 通話, and 開新對話 (VC-346). The test plays the 大腦 with `agent`, and the small model with `reader`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import type { CallSetup, DialogueLine, DispatchWords } from "../core/ports";
import { type CallPage, LiveCalls } from "../main/live-call";
import { RouterDispatchReader } from "../main/dispatch-reader";
import { delegation, frontSays, frontSaysWithEcho, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, flush } from "./fakes";

/** The 新版 in a 通話 that is connected now, and that gets the events of `script`. */
async function inCall(script: TimedEvent[] = []) {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  void buddy.start();
  await flush();
  await agent.ready();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  /** The teacher starts the next 通話. */
  const callAgain = async (next: TimedEvent[] = []) => {
    f.calls.plan = { connectMs: 1700, script: next };
    buddy.click();
    await pass(1700);
    return f.calls.started.at(-1)!;
  };
  buddy.click();
  await pass(1700);
  return { ...f, agent, buddy, pass, callAgain, call: f.calls.started[0] };
}
/** The teacher says one sentence, and the 前台 gives a 派工 for it 0.5 s later, with the id `id`. */
const asks = (startMs: number, text: string, id: string) => [
  ...teacherSays(startMs, [text]),
  ...delegation(startMs + text.length * 150 + 500, id),
];
const linesOf = ({ setup }: { setup: CallSetup }) => (setup.history ?? []).map(({ who, text }) => `${who}: ${text}`);

const OPENED = "指令紀錄：「打開水果簡報」。結果：水果簡報打開了。";

// ---- 對話跨越多次通話 ----

test("第二次通話帶著第一次的對話和指令結果，照說的順序；第一次沒有", async () => {
  const t = await inCall([
    ...teacherSays(500, ["幫我", "打開水果簡報"]), ...delegation(2600, "a"), ...frontSays(3000, "好。"), ...frontSaysWithEcho(6500, "水果簡報打開了。"),
  ]);
  t.reader.answer = async () => ({ kind: "command", text: "打開水果簡報" });
  assert.deepEqual(linesOf(t.call), []);
  await t.pass(5000);
  await t.agent.reply("水果簡報打開了。");
  await t.pass(5000);
  t.buddy.click();
  assert.deepEqual(linesOf(await t.callAgain()), ["teacher: 幫我打開水果簡報", "front: 好。", `front: ${OPENED}`, "front: 水果簡報打開了。"]);
});

test("掛斷以後才做完的結果也帶進去；還在做的和排隊的也看得到", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(3500, "把音量調小", "b"), ...asks(6500, "打開小畫家", "c")]);
  await t.pass(9500);
  t.buddy.click();
  await t.agent.reply("三角形畫好了。");
  assert.deepEqual(linesOf(await t.callAgain()).slice(-3), [
    "front: 指令紀錄：「畫一個三角形」。結果：三角形畫好了。", "front: 指令紀錄：「把音量調小」。還在做。", "front: 指令紀錄：「打開小畫家」。還在排隊。",
  ]);
});

test("沒有做成和停掉的指令，也照實帶進去", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(3500, "打開小畫家", "b"), ...teacherSays(9000, ["停"])]);
  await t.pass(7000);
  await t.agent.fail("找不到檔案");
  await t.pass(5000);
  t.buddy.click();
  const lines = linesOf(await t.callAgain());
  assert.ok(lines.includes("front: 指令紀錄：「畫一個三角形」。沒有做成：Claude Code 出錯：找不到檔案"), lines.join("\n"));
  assert.ok(lines.includes("front: 指令紀錄：「打開小畫家」。停掉了：已經停下來了。還沒有做任何一步。"), lines.join("\n"));
});

test("做到一半收到補充的指令只列一次，名稱有補充的內容", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(4000, "改成圓形", "b")]);
  t.reader.answer = async ({ words }) => (words === "改成圓形" ? { kind: "addition", to: 1, text: words } : { kind: "command", text: words });
  t.agent.cancel = () => {}; // the old step needs some time to stop
  await t.pass(7000);
  t.buddy.click();
  const commands = linesOf(await t.callAgain()).filter((line) => line.includes("指令紀錄"));
  assert.deepEqual(commands, ["front: 指令紀錄：「畫一個三角形；改成圓形」。還在做。"]);
});

test("第三次通話還記得第一次", async () => {
  const t = await inCall(teacherSays(500, ["我們先看水果"]));
  await t.pass(5000);
  t.buddy.click();
  await t.callAgain(teacherSays(500, ["再看蔬菜"]));
  await t.pass(5000);
  t.buddy.click();
  assert.deepEqual(linesOf(await t.callAgain()), ["teacher: 我們先看水果", "teacher: 再看蔬菜"]);
});

// ---- 小模型 ----

test("「把剛剛那個關掉」：小模型看得到上次通話的話和指令，大腦收到清楚的名稱", async () => {
  const t = await inCall([...asks(500, "打開水果簡報", "a"), ...frontSays(3000, "好。")]);
  await t.pass(4000);
  await t.agent.reply("水果簡報打開了。");
  await t.pass(500);
  t.buddy.click();
  const got: { said: DispatchWords; dialogue?: DialogueLine[] }[] = [];
  t.ports.dispatchReader = { read: async (said, dialogue) => {
    got.push({ said, dialogue });
    return { kind: "command", text: `關掉${/打開(.+)/.exec(said.commands!.at(-1)!.text)![1]}` };
  } };
  await t.callAgain([...teacherSays(500, ["今天先講水果"]), ...frontSays(3000, "嗯，我在。"), ...asks(6000, "把剛剛那個關掉", "b")]);
  await t.pass(9000);
  const [{ said: { words, before, commands }, dialogue }] = got;
  assert.equal(words, "把剛剛那個關掉");
  assert.deepEqual(before, ["今天先講水果"]);
  // Not `words` and `before` again, and not the 指令: they are in `commands`.
  assert.deepEqual(dialogue, [{ who: "teacher", text: "打開水果簡報" }, { who: "front", text: "好。" }]);
  assert.deepEqual(commands, [{ id: 1, state: "done", text: "打開水果簡報", result: "水果簡報打開了。" }]);
  assert.equal(t.agent.prompts.at(-1), "關掉水果簡報");
});

test("小模型只拿到最近的話，不是整段對話", async () => {
  const script: TimedEvent[] = [];
  for (let n = 0; n < 60; n++) script.push({ at: 500 + n * 100, event: { type: "words", who: "front", text: `第${n}句${"水果".repeat(20)}`, startMs: n * 100 - 100_000 + n * 1000, endMs: n * 100 - 99_900 + n * 1000 } });
  const t = await inCall([...script, ...asks(9000, "打開小畫家", "a")]);
  let got: DialogueLine[] = [];
  t.ports.dispatchReader = { read: async ({ words }, dialogue) => {
    got = dialogue!;
    return { kind: "command", text: words };
  } };
  await t.pass(12_000);
  assert.ok(got.length >= 5 && got.length <= 20, String(got.length));
  assert.match(got.at(-1)!.text, /^第59句/);
});

test("router 的小模型收到最近的對話", async () => {
  let body = "";
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    body = String(init!.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"kind":"command","text":"關掉水果簡報"}' } }] }));
  }) as typeof globalThis.fetch;
  const reader = new RouterDispatchReader({ baseUrl: "https://router.test", apiKey: () => "k", fetch });
  const said = { words: "把剛剛那個關掉", before: [] };
  const dialogue: DialogueLine[] = [{ who: "teacher", text: "打開水果簡報" }];
  assert.deepEqual(await reader.read(said, dialogue), { kind: "command", text: "關掉水果簡報" });
  const [rules, user] = JSON.parse(body).messages;
  assert.match(rules.content, /`dialogue`/);
  assert.deepEqual(JSON.parse(user.content), { ...said, dialogue });
});

// ---- 上限 ----

/** How the test counts tokens: the real worst case of common Chinese text is below this. */
const leastTokens = (text: string) => [...text].reduce((sum, c) => sum + (c.charCodeAt(0) < 128 ? 0.3 : 1.2), 0);

async function afterLongTalk(sentence: (n: number) => string, count: number) {
  const script: TimedEvent[] = [];
  for (let n = 0; n < count; n++)
    script.push({ at: 500 + n * 100, event: { type: "words", who: n % 2 ? "front" : "teacher", text: sentence(n), startMs: n * 5000, endMs: n * 5000 + 1000 } });
  const t = await inCall(script);
  await t.pass(count * 100 + 1500);
  t.buddy.click();
  const call = await t.callAgain();
  assert.equal(t.view.state, "in-call");
  return call.setup.history!;
}

test("超過 128 則：丟掉最舊的，通話照樣開始", async () => {
  const history = await afterLongTalk((n) => `第${n}句`, 200);
  assert.equal(history.length, 128);
  assert.equal(history.at(-1)!.text, "第199句");
  assert.equal(history[0].text, "第72句");
});

test("字太多：丟掉最舊的，中文和英文都不超過 32,000 個字元和 8,192 個 token", async () => {
  for (const sentence of [(n: number) => `第${n}句${"水果蔬菜".repeat(100)}`, (n: number) => `${n} ${"fruit and vegetables ".repeat(40)}`]) {
    const history = await afterLongTalk(sentence, 100);
    const all = history.map((h) => h.text).join("");
    assert.ok(all.length <= 32_000, String(all.length));
    assert.ok(leastTokens(all) <= 8192, String(leastTokens(all)));
    assert.ok(history.length >= 8, String(history.length)); // not too careful: the last minutes stay
    assert.ok(history.at(-1)!.text.startsWith(sentence(99).slice(0, 4)));
  }
});

test("最新的一句自己就太長：只留前面的部分，不會整個對話都不見", async () => {
  const history = await afterLongTalk((n) => (n === 2 ? "長".repeat(20_000) : "短"), 3);
  assert.deepEqual(history.slice(0, 2).map((h) => h.text), ["短", "短"]);
  assert.match(history[2].text, /^長{100,2000}…$/);
});

// ---- 真的通話程式 ----

test("真的通話程式用 router 的 `input` 帶對話；沒有對話時不送這一欄", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ data: [{ id: "live-model" }], call_id: "call-1", sdp: "answer" }));
  }) as typeof globalThis.fetch;
  const page: CallPage = { open: async () => "offer", answer: async () => {}, send: () => {}, hear: () => {}, silence: () => {}, close: () => {} };
  const { clock } = makeCallFakes();
  const calls = new LiveCalls({ baseUrl: "https://router.test", apiKey: () => "k", fetch, clock, log: () => {}, newPage: () => page, voice: () => "bailin" });
  t.after(() => calls.endAll());
  for (const history of [[{ who: "teacher", text: "打開水果簡報" }, { who: "front", text: "好。" }], []] satisfies CallSetup["history"][]) {
    calls.start(() => {}, { instructions: "只回應老師。", history });
    for (let i = 0; i < 20; i++) await flush();
  }
  assert.deepEqual(bodies[0].input, [
    { type: "message", role: "user", content: [{ type: "input_text", text: "打開水果簡報" }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "好。" }] },
  ]);
  assert.equal("input" in bodies[1], false);
});

// ---- 開新對話 ----

test("選單的「開新對話」：結束通話、停掉做到一半和排隊的指令，下次通話是空的對話", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(3500, "把音量調小", "b")]);
  await t.pass(6500);
  void t.buddy.newConversation();
  assert.equal(t.call.endCalls, 1);
  await t.pass(100);
  assert.equal(t.agent.cancelCalls, 1);
  assert.equal(t.agent.newConversationCalls, 1);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形"]);
  assert.deepEqual({ ...t.view }, { state: "idle", bubble: "好，開始新的對話。" });
  const next = await t.callAgain(asks(500, "打開小畫家", "c"));
  assert.deepEqual(linesOf(next), []);
  await t.pass(3000);
  assert.equal(t.agent.prompts.at(-1), "打開小畫家");
  assert.equal(t.reader.got.at(-1)!.commands, undefined); // the small model does not know the old 指令 either
  assert.deepEqual(next.said, []); // and the 前台 hears nothing about them
});

test("不在通話中也可以從選單開新對話", async () => {
  const t = await inCall(teacherSays(500, ["我們先看水果"]));
  await t.pass(3000);
  t.buddy.click();
  await t.buddy.newConversation();
  assert.equal(t.call.endCalls, 1);
  assert.deepEqual(linesOf(await t.callAgain()), []);
});

test("說「開新對話」：派工來了才做", async () => {
  for (const words of ["開新對話", "夥伴，請開一個新的對話。", "开新对话", "清除對話", "Start a new conversation."]) {
    const t = await inCall([...teacherSays(500, [words]), ...delegation(9000, "a")]);
    await t.pass(8900);
    assert.equal(t.call.endCalls, 0, words);
    assert.equal(t.agent.newConversationCalls, 0, words);
  }
  for (const words of ["開新對話", "夥伴，請開一個新的對話。", "开新对话", "清除對話", "Start a new conversation."]) {
    const t = await inCall([...asks(500, words, "a"), ...teacherSays(6500, ["停"])]);
    await t.pass(6000);
    assert.equal(t.call.endCalls, 1, words);
    assert.equal(t.agent.newConversationCalls, 1, words);
    assert.deepEqual(t.agent.prompts, [], words);
    assert.deepEqual(linesOf(await t.callAgain()), [], words);
  }
});

test("開新對話會清掉等著的問題：選單、用說的、掛斷以後，都當作不同意", async () => {
  for (const way of ["menu", "said", "after the hang-up"]) {
    const t = await inCall([...asks(500, "把舊報告刪掉", "a"), ...(way === "said" ? asks(6000, "開新對話", "b") : [])]);
    await t.pass(4000);
    const answers: unknown[] = [];
    for (const question of ["要刪除舊報告嗎？", "備份也要刪嗎？"]) void t.buddy.askTeacher({ question, kind: "confirm" }).then((answer) => answers.push(answer));
    const options = [{ optionId: "yes", kind: "allow_once" as const }, { optionId: "no", kind: "reject_once" as const }];
    void t.buddy.permissionRequest({ tool: "PowerShell", options }).then((option) => answers.push(option));
    await flush();
    assert.match(t.view.bubble!, /要刪除舊報告嗎？/, way);
    assert.deepEqual(answers, [], way);
    if (way === "after the hang-up") t.buddy.click();
    if (way === "said") await t.pass(5000);
    else await t.buddy.newConversation();
    await flush();
    const cancelled = { kind: "disagree", reason: "cancelled" };
    assert.equal(answers.length, 3, way);
    assert.deepEqual(answers.filter((answer) => answer !== "no"), [cancelled, cancelled], way);
    assert.doesNotMatch(t.view.bubble!, /嗎？/, way);
    // Nobody asks the old question again, and 「好」 is a new 指令.
    const next = await t.callAgain(asks(500, "好", "c"));
    await t.pass(3000);
    assert.deepEqual(linesOf(next), [], way);
    assert.deepEqual(next.said.filter((s) => s.text.startsWith("問題：")), [], way);
    assert.equal(t.reader.got.at(-1)!.question, undefined, way);
    assert.equal(t.agent.prompts.at(-1), "好", way);
  }
});

test("講課說到「開新對話」的句子，是一般的指令，不會清掉對話", async () => {
  const t = await inCall(asks(500, "打開新對話的說明", "a"));
  await t.pass(5000);
  assert.equal(t.call.endCalls, 0);
  assert.deepEqual(t.agent.prompts, ["打開新對話的說明"]);
});

test("停得很慢的舊指令，它的結果不會進到新對話", async () => {
  const t = await inCall(asks(500, "畫一個三角形", "a"));
  await t.pass(4000);
  // Claude Code ends the old prompt only later.
  t.agent.cancel = () => void t.agent.cancelCalls++;
  await t.buddy.newConversation();
  const next = await t.callAgain();
  t.agent.narrate("正在畫三角形");
  await t.agent.reply("三角形畫好了。");
  await t.pass(100);
  assert.deepEqual(next.said, []);
  assert.doesNotMatch(t.view.bubble!, /三角形/);
  assert.equal(t.buddy.history()[0].error, "已取消");
  t.buddy.click();
  assert.deepEqual(linesOf(await t.callAgain()), []);
});

test("新的指令等 Claude Code 的新對話打開才做", async () => {
  const t = await inCall();
  let opened = () => {};
  t.agent.newConversation = () => new Promise((resolve) => (opened = resolve));
  void t.buddy.newConversation();
  await t.callAgain(asks(500, "打開小畫家", "a"));
  await t.pass(4000);
  assert.deepEqual(t.agent.prompts, []);
  opened();
  await t.pass(100);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
});

test("換頁還沒有結果時開新對話：舊的那句話不會變成新對話的指令", async () => {
  const t = await inCall(asks(500, "下一頁", "a"));
  let noShow = () => {};
  t.slides.answer = () => new Promise((resolve) => (noShow = () => resolve(false)));
  await t.pass(3000);
  assert.deepEqual(t.slides.turns, ["next"]);
  await t.buddy.newConversation();
  noShow();
  await t.pass(1000);
  assert.deepEqual(t.reader.got, []);
  assert.deepEqual(t.agent.prompts, []);
});

test("連按兩次「開新對話」，只開一個新的 session", async () => {
  const t = await inCall();
  let opened = () => {};
  let calls = 0;
  t.agent.newConversation = () => (calls++, new Promise((resolve) => (opened = resolve)));
  const both = [t.buddy.newConversation(), t.buddy.newConversation()];
  await flush();
  opened();
  await Promise.all(both);
  assert.equal(calls, 1);
});

test("Claude Code 打不開新對話：說明原因，之後的指令照樣做", async () => {
  const t = await inCall(teacherSays(500, ["我們先看水果"]));
  await t.pass(3000);
  t.agent.newConversation = () => Promise.reject(new Error("壞了"));
  await t.buddy.newConversation();
  assert.deepEqual({ ...t.view }, { state: "error", bubble: "開新對話失敗：壞了" });
  assert.deepEqual(linesOf(await t.callAgain(asks(500, "打開小畫家", "a"))), []);
  await t.pass(4000);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
});

test("Claude Code 還沒準備好時也能開新對話：等著的指令不做，也不多開一個 session", async () => {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script: asks(500, "畫一個三角形", "a") } });
  const buddy = createBuddy(true, f.ports);
  void buddy.start();
  await flush();
  buddy.click();
  for (let i = 0; i < 60; i++) { f.clock.advance(100); await flush(); }
  assert.equal(f.reader.got.length, 1);
  await buddy.newConversation();
  await agent.ready();
  assert.equal(agent.newConversationCalls, 0);
  assert.deepEqual(agent.prompts, []);
});

test("重新開啟夥伴就是空的對話，說過的話不在 buddy.log", async () => {
  const t = await inCall(asks(500, "打開水果簡報", "a"));
  await t.pass(4000);
  await t.agent.reply("水果簡報打開了。");
  t.buddy.click();
  assert.equal(linesOf(await t.callAgain()).length, 2);
  assert.doesNotMatch(t.logLines.join("\n"), /水果/);
  const again = createBuddy(true, t.ports);
  again.click();
  assert.deepEqual(linesOf(t.calls.started.at(-1)!), []);
});
