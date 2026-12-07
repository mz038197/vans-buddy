// RouterAnswerJudge (VC-91): a model reads the answer to a 確認點 of the 夥伴's own. Tested with a fake fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RouterAnswerJudge } from "../main/answer-judge";

function fakeFetch(reply: { status: number; body: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

const answer = (content: string) => ({ status: 200, body: { choices: [{ message: { role: "assistant", content } }] } });
type Message = { role: string; content: string };
const sent = (f: ReturnType<typeof fakeFetch>) => JSON.parse(String(f.calls[0]!.init.body)) as { model: string; messages: Message[] };
const judge = (f: ReturnType<typeof fakeFetch>) => new RouterAnswerJudge({ baseUrl: "https://router.test/", apiKey: () => "k-test", fetch: f.fetch });

test("判斷送到 router 的 /v1/chat/completions，模型 vcr-auto，帶問題和老師的原文", async () => {
  const f = fakeFetch(answer("agree"));
  assert.equal(await judge(f).judge("要臨時允許一次嗎？", "沒關係，跑吧"), "agree");
  assert.equal(f.calls[0]!.url, "https://router.test/v1/chat/completions");
  assert.equal(new Headers(f.calls[0]!.init.headers).get("authorization"), "Bearer k-test");
  const body = sent(f);
  assert.equal(body.model, "vcr-auto");
  assert.match(body.messages.at(-1)!.content, /要臨時允許一次嗎？/);
  assert.match(body.messages.at(-1)!.content, /沒關係，跑吧/);
});

test("指示：只回一個詞；明確同意才算同意；說不要或同意和不同意混在一起算不同意", async () => {
  const f = fakeFetch(answer("unclear"));
  await judge(f).judge("q", "a");
  const rules = sent(f).messages[0]!;
  assert.equal(rules.role, "system");
  assert.match(rules.content, /agree, disagree or unclear/);
  assert.match(rules.content, /clearly/);
  assert.match(rules.content, /mix/);
});

test("模型的回覆可以有大小寫、空白和句點", async () => {
  assert.equal(await judge(fakeFetch(answer(" Disagree.\n"))).judge("q", "a"), "disagree");
  assert.equal(await judge(fakeFetch(answer("UNCLEAR"))).judge("q", "a"), "unclear");
});

test("回覆不是三個詞之一、不是 JSON、或 router 回錯誤時，失敗（夥伴改用詞表）", async () => {
  await assert.rejects(judge(fakeFetch(answer("I think the teacher agrees"))).judge("q", "a"));
  await assert.rejects(judge(fakeFetch({ status: 500, body: "boom" })).judge("q", "a"));
  const notJson = { fetch: (async () => new Response("<html>", { status: 200 })) as typeof globalThis.fetch };
  await assert.rejects(new RouterAnswerJudge({ apiKey: () => "k", ...notJson }).judge("q", "a"));
});
