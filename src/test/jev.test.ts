// Jev (VC-794): the question for the router, each decision, and a router that does not answer. With a fake fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, jevAnswers, jevRequest, type JevRow } from "../core/jev";
import { RouterJev } from "../main/jev";

const row = (name: string, more: Partial<JevRow> = {}): JevRow => ({ name, words: `幫我${name}`, step: "正在做", waiting: false, screen: false, done: false, ...more });
const TABLE = [row("查天氣"), row("做簡報", { screen: true })];
const WEATHER = "第1件：查天氣";
/** The reply of the router. `mentioned`: one number for each row. */
const reply = (choice: string, { p = 0.9, mentioned = [0, 0], isNew = 0, all = 0 } = {}) => ({
  answers: {
    which: { choice, probabilities: { [choice]: p } },
    ...Object.fromEntries(mentioned.map((noul, i) => [`t${i + 1}`, { noul }])),
    new_thing: { noul: isNew },
    all: { noul: all },
  },
});
const decided = (...args: Parameters<typeof reply>) => decide(TABLE, jevAnswers(reply(...args), TABLE.length));

test("每一種選項各有一個結果", () => {
  assert.deepEqual(decided(WEATHER), { act: "give", rows: [0], isNew: false });
  assert.deepEqual(decided("新的事"), { act: "give", rows: [], isNew: true });
  assert.deepEqual(decided("要停"), { act: "stop", rows: [], all: false, isNew: false });
  assert.deepEqual(decided("分不出來"), { act: "ask" });
  assert.deepEqual(decided("不是對夥伴說的"), { act: "not" });
});

test("機率不到 0.5 就問老師；剛好 0.5 算確定", () => {
  assert.deepEqual(decided(WEATHER, { p: 0.49 }), { act: "ask" });
  assert.deepEqual(decided("要停", { p: 0.49 }), { act: "ask" });
  assert.deepEqual(decided("不是對夥伴說的", { p: 0.49 }), { act: "ask" });
  assert.deepEqual(decided(WEATHER, { p: 0.5 }), { act: "give", rows: [0], isNew: false });
});

test("講到兩件以上，或一件加新的事：每一件都收到", () => {
  assert.deepEqual(decided(WEATHER, { mentioned: [0.8, 0.7] }), { act: "give", rows: [0, 1], isNew: false });
  assert.deepEqual(decided("新的事", { mentioned: [0.8, 0], isNew: 0.9 }), { act: "give", rows: [0], isNew: true });
});

test("講到登記表的一件事時，「還有新的事」要 0.8 才算；沒有講到時 0.5 就算", () => {
  // The numbers of 「把植物的那個網頁關掉」 for the thing 「搜尋玫瑰」: it went to two 組員, and both asked the teacher.
  assert.deepEqual(decided(WEATHER, { p: 0.74, mentioned: [0.93, 0], isNew: 0.68 }), { act: "give", rows: [0], isNew: false });
  assert.deepEqual(decided(WEATHER, { mentioned: [0.93, 0], isNew: 0.8 }), { act: "give", rows: [0], isNew: true });
  assert.deepEqual(decided("要停", { mentioned: [0.9, 0], isNew: 0.68 }), { act: "stop", rows: [0], all: false, isNew: false });
  assert.deepEqual(decided("要停", { isNew: 0.5 }), { act: "stop", rows: [], all: false, isNew: true });
});

test("要停：有講到的那一件、全部，或再加新的事", () => {
  assert.deepEqual(decided("要停", { mentioned: [0, 0.9] }), { act: "stop", rows: [1], all: false, isNew: false });
  assert.deepEqual(decided("要停", { mentioned: [0.9, 0.9], all: 0.9 }), { act: "stop", rows: [], all: true, isNew: false });
  assert.deepEqual(decided("要停", { isNew: 0.9 }), { act: "stop", rows: [], all: false, isNew: true });
});

test("只送這句話和登記表，每一段最多 200 個字；剛做完的事寫「剛做完」", () => {
  const long = "字".repeat(300);
  const body = jevRequest([row("查天氣", { words: long, done: true }), row("報名", { waiting: true, question: "要送出嗎？" })], long) as {
    model: string; state: Record<string, unknown>; questions: Record<string, { criteria?: object }>;
  };
  assert.equal(body.model, "openrouter@typesafe/jev-1.16");
  assert.deepEqual(body.state, {
    登記表: [
      { 交代的順序: 1, 名稱: "查天氣", 老師的原話: "字".repeat(200), 現在做到哪一步: "剛做完", 在等老師回答: false, 正在用畫面: false },
      { 交代的順序: 2, 名稱: "報名", 老師的原話: "幫我報名", 現在做到哪一步: "正在做", 在等老師回答: true, 夥伴問老師的問題: "要送出嗎？", 正在用畫面: false },
    ],
    老師剛說的話: "字".repeat(200),
  });
  assert.deepEqual(Object.keys(body.questions), ["which", "t1", "t2", "new_thing", "all"]);
  assert.deepEqual(Object.keys(body.questions.which!.criteria!), [WEATHER, "第2件：報名", "新的事", "要停", "分不出來", "不是對夥伴說的"]);
});

test("回覆少了欄位就算沒有回答", () => {
  for (const bad of [null, {}, { answers: {} }, { answers: { ...reply(WEATHER).answers, t2: {} } }, { answers: { ...reply(WEATHER).answers, which: { choice: WEATHER } } }])
    assert.throws(() => jevAnswers(bad, 2), /缺少/);
});

// ---- the router ----

const jev = (fetch: (url: string, init: RequestInit) => Promise<Response>, timeoutMs?: number) =>
  new RouterJev({ baseUrl: "https://router.test", apiKey: () => "k-test", fetch: fetch as typeof globalThis.fetch, timeoutMs });

test("送到 router 的 /v1/decisions，用同一把 API key", async () => {
  const sent: [string, RequestInit][] = [];
  const answer = await jev(async (url, init) => (sent.push([url, init]), Response.json({ ok: 1 }))).ask({ a: 1 });
  assert.deepEqual(answer, { ok: 1 });
  assert.equal(sent[0]![0], "https://router.test/v1/decisions");
  assert.equal(new Headers(sent[0]![1].headers).get("authorization"), "Bearer k-test");
  assert.equal(sent[0]![1].body, '{"a":1}');
});

test("API key 沒有這個模型、連不上、太慢或回覆不是 JSON：失敗，訊息沒有回覆的內容", async () => {
  await assert.rejects(jev(async () => new Response("老師的話", { status: 403 })).ask({}), (err: Error) => /403/.test(err.message) && !/老師的話/.test(err.message));
  await assert.rejects(jev(async () => { throw new TypeError("fetch failed"); }).ask({}), /fetch failed/);
  await assert.rejects(jev(async () => new Response("老師的話")).ask({}), (err: Error) => !/老師的話/.test(err.message));
  // AbortSignal.timeout() does not keep Node.js alive.
  const alive = setTimeout(() => {}, 5000);
  const slow = (_: string, { signal }: RequestInit) => new Promise<Response>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
  await assert.rejects(jev(slow, 20).ask({}));
  clearTimeout(alive);
});
