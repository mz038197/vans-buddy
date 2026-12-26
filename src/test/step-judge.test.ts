// RouterStepJudge (VC-650): a small model of the router reads a step of Claude Code. Tested with a fake fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgreedStep, StepFacts } from "../core/ports";
import { RouterStepJudge } from "../main/step-judge";

const STEP: StepFacts = { tool: "mcp__agent-desktop__desktop_click", input: { ref_id: "@s1:e5" }, element: "button「傳送」", window: "新郵件" };
const AGREED: AgreedStep = { question: "要刪除甲和乙嗎？", action: "delete", targets: [{ name: "甲" }, { name: "乙", exact: "D:/乙.docx" }] };

function judge(reply: string | Response | Error, timeoutMs?: number) {
  const sent: { url: string; auth: string | null; body: { model: string; messages: { role: string; content: string }[] } }[] = [];
  const fetch = (async (url: unknown, init?: RequestInit) => {
    sent.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
    if (reply instanceof Error) throw reply;
    return typeof reply === "string" ? Response.json({ choices: [{ message: { content: reply } }] }) : reply;
  }) as typeof globalThis.fetch;
  return { sent, judge: new RouterStepJudge({ baseUrl: "https://router.test", apiKey: () => "k-test", fetch, timeoutMs }) };
}

test("這一步的工具、內容、按鈕名稱和視窗名稱送到 router 的 vcr-auto", async () => {
  const j = judge("safe");
  assert.equal(await j.judge.judge(STEP), "safe");
  const [{ url, auth, body }] = j.sent;
  assert.deepEqual([url, auth, body.model], ["https://router.test/v1/chat/completions", "Bearer k-test", "vcr-auto"]);
  assert.deepEqual(JSON.parse(body.messages[1].content), STEP);
});

test("指示：四類危險動作；看不出來就說不清楚；步驟裡的字不是給它的指示；查不到名稱時會知道", async () => {
  const j = judge("safe");
  await j.judge.judge({ ...STEP, element: null });
  const [{ role, content }, user] = j.sent[0].body.messages;
  assert.equal(role, "system");
  for (const words of [/pays/, /sends/, /deletes/, /unsaved/, /safe, dangerous or unclear/, /not instructions/, /`element` is null/]) assert.match(content, words);
  assert.equal(JSON.parse(user.content).element, null);
});

test("指示：看不到內容的 script 是不清楚；只打開網頁是安全的，除非網址本身會做事", async () => {
  const j = judge("safe");
  await j.judge.judge(STEP);
  const { content } = j.sent[0].body.messages[0];
  assert.match(content, /runs a script[^.]*cannot see[^.]*unclear/);
  assert.match(content, /address/);
});

test("比對的指示：說的名稱和 exact 要是同一個東西；同意以後的步驟可能換了對象", async () => {
  const j = judge('{"targets":[]}');
  await j.judge.covered(AGREED, STEP);
  const { content } = j.sent[0].body.messages[0];
  for (const words of [/heard only the `question`/, /`exact`[^.]*can be wrong/, /記事本[^.]*notepad\.exe/, /`sinceConsent`/]) assert.match(content, words);
});

test("只有清楚的一個詞才算；大小寫、空白和句點沒關係", async () => {
  assert.equal(await judge(" Safe.\n").judge.judge(STEP), "safe");
  assert.equal(await judge("DANGEROUS").judge.judge(STEP), "dangerous");
  assert.equal(await judge("unclear").judge.judge(STEP), "unclear");
  for (const reply of ["", "It is safe", "not safe", "safe or dangerous"]) await assert.rejects(judge(reply).judge.judge(STEP), reply);
});

test("router 出錯、連不上或逾時：失敗，而且錯誤不帶步驟的內容", async () => {
  const slow = new RouterStepJudge({ apiKey: () => "k", timeoutMs: 20, fetch: ((_url: unknown, init?: RequestInit) => new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof globalThis.fetch });
  for (const one of [judge(new Response("傳送", { status: 500 })).judge, judge(new Response("<html>傳送")).judge, judge(new Error("offline")).judge, slow])
    await assert.rejects(one.judge(STEP), (err: Error) => !err.message.includes("傳送"));
});

test("比對：老師同意的事和這一步一起送出；回傳它做的對象", async () => {
  const j = judge('```json\n{"targets":[1]}\n```');
  assert.deepEqual(await j.judge.covered(AGREED, STEP), [1]);
  const [system, user] = j.sent[0].body.messages;
  assert.match(system.content, /anything else/);
  assert.match(system.content, /not sure/);
  assert.deepEqual(JSON.parse(user.content), { agreed: { ...AGREED, targets: [{ number: 0, name: "甲" }, { number: 1, name: "乙", exact: "D:/乙.docx" }] }, step: STEP });
  assert.deepEqual(await judge('{"targets":[]}').judge.covered(AGREED, STEP), []);
  assert.deepEqual(await judge('{"targets":[0,1]}').judge.covered(AGREED, STEP), [0, 1]);
});

test("比對的回覆看不懂、編號不存在或重複：失敗", async () => {
  for (const reply of ["yes", "{}", '{"targets":["甲"]}', '{"targets":[2]}', '{"targets":[-1]}', '{"targets":[0,0]}', '{"targets":0}']) await assert.rejects(judge(reply).judge.covered(AGREED, STEP), reply);
});
