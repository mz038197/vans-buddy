import { test } from "node:test";
import assert from "node:assert/strict";
import { loggedTranscriber, RouterTranscriber } from "../main/transcriber";

function fakeFetch(reply: { status: number; body: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

test("轉錄送到 router 的 /v1/audio/transcriptions，模型 openai@gpt-transcribe，附上 prompt", async () => {
  const f = fakeFetch({ status: 200, body: { text: " 把 LINE 關掉 " } });
  const t = new RouterTranscriber({ baseUrl: "https://router.test/", apiKey: () => "k-test", fetch: f.fetch });
  const text = await t.transcribe({ audio: new Uint8Array([1, 2, 3]), mime: "audio/webm;codecs=opus", prompt: "目前開著的視窗：LINE", language: "zh-TW" });

  assert.equal(text, "把 LINE 關掉");
  assert.equal(f.calls[0]!.url, "https://router.test/v1/audio/transcriptions");
  assert.equal(f.calls[0]!.init.method, "POST");
  assert.equal(new Headers(f.calls[0]!.init.headers).get("authorization"), "Bearer k-test");
  const form = f.calls[0]!.init.body as FormData;
  assert.equal(form.get("model"), "openai@gpt-transcribe");
  assert.equal(form.get("prompt"), "目前開著的視窗：LINE");
  assert.equal((form.get("file") as File).name, "audio.webm");
});

for (const [language, code] of [["zh-TW", "zh-tw"], ["en", "en"]] as const) {
  test(`夥伴語言 ${language}：送一個 languages[] 欄位，值是 ${code}；不送 language`, async () => {
    const f = fakeFetch({ status: 200, body: { text: "x" } });
    const t = new RouterTranscriber({ baseUrl: "https://router.test", apiKey: () => "k", fetch: f.fetch });
    await t.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", prompt: "", language });
    const form = f.calls[0]!.init.body as FormData;
    assert.deepEqual(form.getAll("languages[]"), [code]);
    assert.equal(form.has("language"), false);
  });
}

test("router 回應錯誤時，錯誤訊息帶狀態碼", async () => {
  const f = fakeFetch({ status: 401, body: { error: "bad key" } });
  const t = new RouterTranscriber({ baseUrl: "https://router.test", apiKey: () => "k", fetch: f.fetch });
  await assert.rejects(t.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", prompt: "", language: "zh-TW" }), /401/);
});

test("沒有 API Key 時不呼叫 router，並說明要去設定輸入", async () => {
  const f = fakeFetch({ status: 200, body: { text: "x" } });
  const t = new RouterTranscriber({ baseUrl: "https://router.test", apiKey: () => null, fetch: f.fetch });
  await assert.rejects(t.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", prompt: "", language: "zh-TW" }), /API Key/);
  assert.equal(f.calls.length, 0);
});

test("router 一直不回應時，超過時間上限就失敗，不會一直等", async () => {
  const fetch = ((_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof globalThis.fetch;
  const t = new RouterTranscriber({ baseUrl: "https://router.test", apiKey: () => "k", fetch, timeoutMs: 20 });
  await assert.rejects(t.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", prompt: "", language: "zh-TW" }), /逾時/);
});

test("buddy.log：回答和插話的轉錄記開始、結束與失敗原因；從休息開始的聽取不記，失敗原因只由夥伴核心記一行", async () => {
  const lines: string[] = [];
  const failing = { transcribe: async () => { throw new Error("連線逾時"); } };
  const t = loggedTranscriber((line: string) => void lines.push(line), failing);
  await assert.rejects(t.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", prompt: "", language: "zh-TW", fromRest: true }), /連線逾時/);
  assert.deepEqual(lines, []);
  await assert.rejects(t.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", prompt: "", language: "zh-TW" }), /連線逾時/);
  assert.equal(lines.length, 2);
  assert.match(lines[1]!, /^transcribe failed \d+ms: 連線逾時$/);
});

test("夥伴語言是 English 時，沒有 API Key 的錯誤訊息仍是繁體中文", async () => {
  const f = fakeFetch({ status: 200, body: { text: "x" } });
  const t = new RouterTranscriber({ baseUrl: "https://router.test", apiKey: () => null, fetch: f.fetch });
  await assert.rejects(t.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", prompt: "", language: "en" }), /^Error: 沒有 API Key/);
});
