// RouterTranslator (VC-74): translates a 聽寫 through the chat endpoint of vans_coding_router. Tested with a fake fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RouterTranslator } from "../main/translator";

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

test("翻譯送到 router 的 /v1/chat/completions，模型 vcr-auto，用同一把 API key，回傳譯文", async () => {
  const f = fakeFetch(answer(" Open LINE. \n"));
  const t = new RouterTranslator({ baseUrl: "https://router.test/", apiKey: () => "k-test", fetch: f.fetch });
  const text = await t.translate("打開 LINE。", "en");

  assert.equal(text, "Open LINE.");
  assert.equal(f.calls[0]!.url, "https://router.test/v1/chat/completions");
  assert.equal(f.calls[0]!.init.method, "POST");
  const headers = new Headers(f.calls[0]!.init.headers);
  assert.equal(headers.get("authorization"), "Bearer k-test");
  assert.equal(headers.get("content-type"), "application/json");
  const body = sent(f);
  assert.equal(body.model, "vcr-auto");
  assert.equal(body.messages.at(-1)!.content, "打開 LINE。");
});

test("English：指示要英文、只回譯文、專有名詞和網址保留原文", async () => {
  const f = fakeFetch(answer("x"));
  await new RouterTranslator({ baseUrl: "https://router.test", apiKey: () => "k", fetch: f.fetch }).translate("你好", "en");
  const rules = sent(f).messages[0]!;
  assert.equal(rules.role, "system");
  assert.match(rules.content, /English/);
  assert.match(rules.content, /only the translation/i);
  assert.match(rules.content, /URL/);
});

test("繁體中文：指示要台灣的繁體中文、台灣的說法、不用簡體字", async () => {
  const f = fakeFetch(answer("x"));
  await new RouterTranslator({ baseUrl: "https://router.test", apiKey: () => "k", fetch: f.fetch }).translate("hello", "zh-TW");
  const rules = sent(f).messages[0]!.content;
  assert.match(rules, /Traditional Chinese/);
  assert.match(rules, /Taiwan/);
  assert.match(rules, /Simplified/);
});

test("router 回應錯誤時失敗，錯誤訊息帶狀態碼", async () => {
  const f = fakeFetch({ status: 502, body: { error: "upstream" } });
  const t = new RouterTranslator({ baseUrl: "https://router.test", apiKey: () => "k", fetch: f.fetch });
  await assert.rejects(t.translate("你好", "en"), /502/);
});

test("回覆沒有譯文時失敗，讓夥伴貼上原文", async () => {
  const f = fakeFetch(answer("  "));
  const t = new RouterTranslator({ baseUrl: "https://router.test", apiKey: () => "k", fetch: f.fetch });
  await assert.rejects(t.translate("你好", "en"));
});

for (const content of [42, { text: "Hello" }, ["Hello"], null]) {
  test(`回覆的譯文不是字串（${JSON.stringify(content)}）時失敗，讓夥伴貼上原文`, async () => {
    const f = fakeFetch({ status: 200, body: { choices: [{ message: { role: "assistant", content } }] } });
    const t = new RouterTranslator({ baseUrl: "https://router.test", apiKey: () => "k", fetch: f.fetch });
    await assert.rejects(t.translate("你好", "en"));
  });
}

test("沒有 API Key 時不呼叫 router", async () => {
  const f = fakeFetch(answer("x"));
  const t = new RouterTranslator({ baseUrl: "https://router.test", apiKey: () => null, fetch: f.fetch });
  await assert.rejects(t.translate("你好", "en"), /API Key/);
  assert.equal(f.calls.length, 0);
});

test("router 一直不回應時，超過時間上限就失敗", async () => {
  const fetch = ((_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof globalThis.fetch;
  const t = new RouterTranslator({ baseUrl: "https://router.test", apiKey: () => "k", fetch, timeoutMs: 20 });
  await assert.rejects(t.translate("你好", "en"), /逾時/);
});
