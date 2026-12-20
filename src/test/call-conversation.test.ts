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
  const calls = new LiveCalls({ baseUrl: "https://router.test", apiKey: () => "k", fetch, clock, log: () => {}, newPage: () => page });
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
