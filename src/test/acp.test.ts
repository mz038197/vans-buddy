// The agent connection (ACP client) with its three sessions, tested against a fake ACP agent process. Never the real adapter.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MemberId } from "../core/things";
import { AcpAgent, type AcpAgentOptions } from "../main/acp";
import type { TeamScript } from "./fake-acp-agent";

function makeAgent(t: TestContext, extra: Partial<AcpAgentOptions> = {}, { mode = "ok", team }: { mode?: string; team?: TeamScript } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "acp-test-"));
  const log = path.join(dir, "sent.jsonl");
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_MODE: mode, FAKE_ACP_LOG: log, VCR_API_KEY: "must-not-leak", ...(team && { FAKE_ACP_TEAM: JSON.stringify(team) }) },
    cwd: dir,
    ...extra,
  });
  t.after(() => agent.close());
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const sent = (method: string) => lines().filter((m) => m.method === method).map((m) => m.params);
  let unsent = 0;
  const prompt = (member: MemberId, text = "你好", language: "zh-TW" | "en" = "zh-TW") => agent.prompt(member, text, language, () => void unsent++);
  return { agent, dir, lines, sent, prompt, unsent: () => unsent };
}
const until = async (done: () => boolean) => {
  for (let i = 0; !done(); i++) {
    assert.ok(i < 500, "it took too long");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("start：一個連線程式開三個 session；規則接在 system prompt 後面，只讀專案設定，權限全開；拿不到 VCR_API_KEY", async (t) => {
  const w = makeAgent(t, { instructions: "你是組員。" });
  await w.agent.start();
  const opened = w.sent("session/new");
  assert.equal(opened.length, 3);
  for (const params of opened) {
    assert.equal(params.cwd, w.dir);
    assert.deepEqual(params.mcpServers, []);
    assert.deepEqual(params._meta.systemPrompt, { append: "你是組員。" });
    assert.deepEqual(params._meta.claudeCode.options.settingSources, ["project", "local"]);
  }
  assert.deepEqual(w.sent("session/set_mode").map((one) => one.modeId), Array(3).fill("bypassPermissions"));
  assert.deepEqual(w.lines().filter((one) => one.fakeAgentStarted), [{ fakeAgentStarted: true, hasVcrKey: false }]);
});

test("每個組員有自己的 MCP 和 Claude Code 選項", async (t) => {
  const vans = (member: MemberId) => ({ type: "http" as const, name: "vans", url: `http://127.0.0.1:1/${member}`, headers: [] });
  const w = makeAgent(t, { mcpServers: (member) => [vans(member)], claudeOptions: (member) => ({ settings: { who: member } }) });
  await w.agent.start();
  assert.deepEqual(w.sent("session/new").map((one) => [one.mcpServers[0].url, one._meta.claudeCode.options.settings.who]), ["m1", "m2", "m3"].map((id) => [vans(id as MemberId).url, id]));
});

test("三個組員同時做；步驟說出是哪一個組員（不含 ToolSearch）；做完才結束那一輪", async (t) => {
  const steps: string[] = [];
  const ends: boolean[] = [];
  const w = makeAgent(t, { onStep: (member, title, tool) => steps.push(`${member} ${title} ${tool}`), onToolEnd: (_id, ok) => ends.push(ok) }, { team: { m1: [[[{ tool: "ToolSearch" }], [{ tool: "Read", ms: 300 }]]], m2: [[[{ tool: "Bash", how: "fails" }]]] } });
  await w.agent.start();
  const order: string[] = [];
  await Promise.all([w.prompt("m1").then(() => order.push("m1")), w.prompt("m2").then(() => order.push("m2"))]);
  assert.deepEqual(order, ["m2", "m1"]);
  assert.deepEqual(steps.sort(), ["m1 Read Read", "m2 Bash Bash"]);
  assert.deepEqual(ends.sort(), [false, true, true]);
});

test("插話：那一輪還在時送進去；沒有那一輪時不送，也不自己開一輪", async (t) => {
  const w = makeAgent(t, {}, { team: { m1: [[[{ tool: "Read", ms: 300 }]]], steered: { m1: [[[{ tool: "Edit" }]]] } } });
  await w.agent.start();
  assert.equal(await w.agent.steer("m1", "改成第二章", "zh-TW"), false);
  const turn = w.prompt("m1");
  await until(() => w.lines().some((one) => one.ran === "Read"));
  assert.equal(await w.agent.steer("m1", "改成第二章", "zh-TW"), true);
  await turn;
  assert.deepEqual(w.lines().flatMap((one) => one.ran ?? []), ["Read", "Edit"]);
  assert.deepEqual(w.sent("_session/steering")[1], { sessionId: w.sent("session/prompt")[0].sessionId, prompt: [{ type: "text", text: "改成第二章" }], _meta: { steering: { idleBehavior: "promptRequired" } } });
});

test("附註接在話的後面，插話也有；沒有附註時只送話；附註知道夥伴語言", async (t) => {
  const w = makeAgent(t, { promptContext: (text, language) => (text.includes("課程網站") ? `課程網站 → https://example.edu ${language}` : null) }, { team: { m1: [[], [[{ tool: "Read", ms: 200 }]]] } });
  await w.agent.start();
  await w.prompt("m1", "把 LINE 關掉");
  const turn = w.prompt("m1", "打開課程網站", "en");
  await w.agent.steer("m1", "用課程網站", "zh-TW");
  await turn;
  const texts = [...w.sent("session/prompt"), ...w.sent("_session/steering")].map((one) => one.prompt.map((block: { text: string }) => block.text));
  assert.deepEqual(texts, [["把 LINE 關掉"], ["打開課程網站", "課程網站 → https://example.edu en"], ["用課程網站", "課程網站 → https://example.edu zh-TW"]]);
});

test("cancel 只停那一個組員", async (t) => {
  const w = makeAgent(t, {}, { team: { m1: [[[{ tool: "Read", ms: 60_000 }]]], m2: [[[{ tool: "Read", ms: 200 }], [{ tool: "Edit" }]]] } });
  await w.agent.start();
  const both = Promise.all([w.prompt("m1"), w.prompt("m2")]);
  await until(() => w.lines().filter((one) => one.ran).length === 2);
  w.agent.cancel("m1");
  await both;
  assert.equal(w.sent("session/cancel").length, 1);
  assert.ok(w.lines().some((one) => one.ran === "Edit"));
});

test("Claude Code 還要問權限時，回答取消：權限開關由工具關卡管", async (t) => {
  const w = makeAgent(t, {}, { team: { m1: [[[{ tool: "Bash", permission: true }]]] } });
  await w.agent.start();
  await w.prompt("m1");
  assert.deepEqual(w.lines().flatMap((one) => one.told ?? one.ran ?? []), ["no permission"]);
});

test("開新對話：三個新的 session，再關掉舊的三個；通知一次", async (t) => {
  let conversations = 0;
  const w = makeAgent(t, { onConversation: () => void conversations++ });
  await w.agent.start();
  assert.equal(conversations, 1);
  const old = new Set<string>();
  for (const id of ["m1", "m2", "m3"] as const) await w.prompt(id);
  for (const { sessionId } of w.sent("session/prompt")) old.add(sessionId);
  await w.agent.newConversation();
  assert.equal(conversations, 2);
  assert.deepEqual(new Set(w.sent("session/close").map((one) => one.sessionId)), old);
  await w.prompt("m1");
  assert.ok(!old.has(w.sent("session/prompt").at(-1).sessionId));
});

test("不能啟動：說出原因。沒有登入、連線程式結束、有一個 session 開不起來", async (t) => {
  await assert.rejects(makeAgent(t, {}, { mode: "auth" }).agent.start(), /登入/);
  await assert.rejects(makeAgent(t, {}, { mode: "crash" }).agent.start(), /Claude Code 已結束/);
  const w = makeAgent(t, {}, { mode: "one-fails" });
  await assert.rejects(w.agent.start(), /no more sessions/);
  assert.equal(w.sent("session/close").length, 2);
  await assert.rejects(makeAgent(t).prompt("m1"), /還沒準備好/);
});

test("只有一個組員的 Claude Code 不見了：只通知那一個，別的照樣做；再 start() 只開那一個，用同一個連線程式", async (t) => {
  const lost: string[] = [];
  const w = makeAgent(t, { onExit: (members) => void lost.push(members.join()) }, { team: { m1: [[[{ tool: "Bash", how: "gone" }]]], m2: [[[{ tool: "Read", ms: 300 }]]] } });
  await w.agent.start();
  const other = w.prompt("m2");
  await assert.rejects(w.prompt("m1"), /exited unexpectedly/);
  assert.deepEqual([lost, w.unsent()], [["m1"], 0]);
  await other;
  await w.agent.start();
  assert.equal(w.sent("session/new").length, 4);
  await w.prompt("m1");
  assert.equal(w.lines().filter((one) => one.fakeAgentStarted).length, 1);
});

test("Claude Code 在兩輪之間不見了：下一句說沒有送到", async (t) => {
  const lost: string[] = [];
  const w = makeAgent(t, { onExit: (members) => void lost.push(members.join()) }, { team: { m1: [[[{ tool: "Bash", how: "gone", ms: 50 }]]] } });
  await w.agent.start();
  await w.prompt("m1");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(lost, []);
  await assert.rejects(w.prompt("m1"), /Claude Code 沒有在執行/);
  assert.deepEqual([lost, w.unsent()], [["m1"], 1]);
});

test("連線程式自己結束：三個一起通知一次，再 start() 就有新的；夥伴自己關掉時不通知", async (t) => {
  const lost: string[] = [];
  let conversations = 0;
  const w = makeAgent(t, { onExit: (members) => void lost.push(members.join()), onConversation: () => void conversations++ }, { team: { m1: [[[{ tool: "Bash", how: "exit" }]]], again: {} } });
  await w.agent.start();
  await assert.rejects(w.prompt("m1"), /Claude Code 已結束（代碼 4）/);
  assert.deepEqual(lost, ["m1,m2,m3"]);
  await w.agent.start();
  assert.equal(conversations, 2);
  await w.prompt("m2");
  w.agent.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(lost.length, 1);
});
