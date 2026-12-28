// The agent connection (ACP client), tested against a fake ACP agent process. Never the real adapter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AcpAgent, lastLineIn, type AcpAgentOptions } from "../main/acp";
import type { AgentProgress } from "../core/ports";
import type { FakeStep, LeadScript } from "./fake-acp-agent";

/** Progress that a test does not look at. */
const ignore: AgentProgress = { onStep: () => {}, onNarration: () => {} };

const FAKE = path.join(__dirname, "fake-acp-agent.js");

/** `lead`: the fake agent is a 組長 that does this. */
function makeAgent(mode = "ok", extra: Partial<AcpAgentOptions> = {}, lead?: LeadScript) {
  const dir = mkdtempSync(path.join(tmpdir(), "acp-test-"));
  const log = path.join(dir, "sent.jsonl");
  const agent = new AcpAgent({
    command: process.execPath,
    args: [FAKE],
    env: { ...process.env, FAKE_ACP_MODE: mode, FAKE_ACP_LOG: log, VCR_API_KEY: "must-not-leak", ...(lead && { FAKE_ACP_LEAD: JSON.stringify(lead) }) },
    cwd: dir,
    ...extra,
  });
  const sent = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { agent, dir, sent };
}

test("start 建立新的 session：cwd 是工作資料夾，不帶 system prompt（規則只在 CLAUDE.md），只讀專案設定，權限全開", async (t) => {
  const { agent, dir, sent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();

  const newSession = sent().find((m) => m.method === "session/new");
  assert.equal(newSession.params.cwd, dir);
  assert.deepEqual(newSession.params.mcpServers, []);
  assert.equal("systemPrompt" in newSession.params, false);
  assert.deepEqual(newSession.params._meta.claudeCode.options.settingSources, ["project", "local"]);
  const setMode = sent().find((m) => m.method === "session/set_mode");
  assert.equal(setMode.params.modeId, "bypassPermissions");
  assert.equal(setMode.params.sessionId, agent.sessionId);
});

test("prompt 回傳完整回覆；工具呼叫變成步驟（不含 ToolSearch）", async (t) => {
  const { agent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  const steps: string[] = [];
  const reply = await agent.prompt("現在幾點", { ...ignore, onStep: (s) => steps.push(s.title) });
  assert.equal(reply, "你說「現在幾點」，之前說過 0 句。");
  assert.deepEqual(steps, ["date"]);
});

test("工具呼叫之前的話是旁白：在工具呼叫出現時依順序回報；結果只有最後一次工具呼叫之後的話", async (t) => {
  const { agent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  const events: string[] = [];
  const reply = await agent.prompt("畫一張圖（旁白）", {
    onStep: (s) => events.push(`步驟 ${s.title}`),
    onNarration: (n) => events.push(`旁白 ${n}`),
  });
  assert.equal(reply, "畫好了。");
  assert.deepEqual(events, ["步驟 date", "旁白 正在打開小畫家。", "步驟 open paint", "步驟 click", "旁白 正在畫圖。", "步驟 draw"]);
});

test("中文的一行可以帶英文名稱；英文的工作筆記帶幾個中文字仍然丟掉", () => {
  assert.equal(lastLineIn("我的分頁裡沒有 Example Domain。", "zh-TW"), "我的分頁裡沒有 Example Domain。");
  assert.equal(lastLineIn("正在用 Microsoft Edge 打開 Google Chrome 說明。", "zh-TW"), "正在用 Microsoft Edge 打開 Google Chrome 說明。");
  assert.equal(lastLineIn("Now read the 歷史 section heading and following text.", "zh-TW"), "");
  assert.equal(lastLineIn("Resize dialog is Ctrl+W in Paint.", "zh-TW"), "");
  assert.equal(lastLineIn("Now unchecked. Set width and height.\n\n正在輸入寬和高。", "zh-TW"), "正在輸入寬和高。");
});

test("旁白和結果只留中文：英文的工作筆記丟掉；結果只有最後一段", async (t) => {
  const { agent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  const narrations: string[] = [];
  const reply = await agent.prompt("畫一張圖（英文）", { onStep: () => {}, onNarration: (n) => narrations.push(n) });
  assert.deepEqual(narrations, ["正在打開小畫家。"]);
  assert.equal(reply, "畫好了。");
});

test("最後一次工具呼叫之後沒有話時，結果是空的（夥伴自己說「完成了。」）", async (t) => {
  const { agent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  const reply = await agent.prompt("畫一張圖（旁白、沒結果）", ignore);
  assert.equal(reply, "");
});

test("連續兩個指令在同一個 session 裡", async (t) => {
  const { agent, sent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  await agent.prompt("打開 LINE", ignore);
  const second = await agent.prompt("把剛剛那個關掉", ignore);
  assert.equal(second, "你說「把剛剛那個關掉」，之前說過 1 句。");
  const prompts = sent().filter((m) => m.method === "session/prompt");
  assert.deepEqual(prompts.map((m) => m.params.sessionId), [agent.sessionId, agent.sessionId]);
});

test("每次啟動都是新的 session", async (t) => {
  const a = makeAgent();
  const b = makeAgent();
  t.after(() => { a.agent.close(); b.agent.close(); });
  await a.agent.start();
  await b.agent.start();
  assert.ok(a.agent.sessionId);
  assert.notEqual(a.agent.sessionId, b.agent.sessionId);
});

test("每個新的 session（啟動和開新對話）都通知 onSession，夥伴用它給夥伴的分頁群組取新名稱", async (t) => {
  const ids: string[] = [];
  const { agent } = makeAgent("ok", { onSession: (id) => ids.push(id) });
  t.after(() => agent.close());
  await agent.start();
  await agent.newConversation();
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(ids[1], agent.sessionId);
});

test("權限請求預設回答允許一次（權限開關預設全開）", async (t) => {
  const { agent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  const reply = await agent.prompt("需要權限的事", ignore);
  assert.match(reply, /^權限=allow-once。/);
});

test("Claude 沒有登入時，start 失敗並說明要先登入", async (t) => {
  const { agent } = makeAgent("auth");
  t.after(() => agent.close());
  await assert.rejects(agent.start(), /登入/);
});

test("adapter 程序結束時，start 失敗並說明原因", async (t) => {
  const { agent } = makeAgent("crash");
  t.after(() => agent.close());
  await assert.rejects(agent.start(), /Claude Code 已結束/);
});

test("adapter 不會拿到 VCR_API_KEY", async (t) => {
  const { agent, sent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  assert.deepEqual(sent()[0], { fakeAgentStarted: true, hasVcrKey: false });
});

test("session/new 帶上夥伴 MCP 項目", async (t) => {
  const vans = { type: "http" as const, name: "vans", url: "http://127.0.0.1:1/mcp", headers: [{ name: "Authorization", value: "Bearer x" }] };
  const { agent, sent } = makeAgent("ok", { mcpServers: () => [vans] });
  t.after(() => agent.close());
  await agent.start();
  assert.deepEqual(sent().find((m) => m.method === "session/new").params.mcpServers, [vans]);
});

test("promptContext 的附註接在指令後面送出；沒有附註時只送指令", async (t) => {
  const { agent, sent } = makeAgent("ok", { promptContext: (text) => (text.includes("課程網站") ? "課程網站 → https://example.edu" : null) });
  t.after(() => agent.close());
  await agent.start();
  await agent.prompt("打開課程網站", ignore, "zh-TW");
  await agent.prompt("把 LINE 關掉", ignore, "zh-TW");
  const prompts = sent().filter((m) => m.method === "session/prompt").map((m) => m.params.prompt);
  assert.deepEqual(prompts, [
    [{ type: "text", text: "打開課程網站" }, { type: "text", text: "課程網站 → https://example.edu" }],
    [{ type: "text", text: "把 LINE 關掉" }],
  ]);
});

test("promptContext 收到這個指令的夥伴語言", async (t) => {
  const { agent, sent } = makeAgent("ok", { promptContext: (_text, language) => `夥伴語言=${language}` });
  t.after(() => agent.close());
  await agent.start();
  await agent.prompt("打開 LINE", ignore, "zh-TW");
  await agent.prompt("close LINE", ignore, "en");
  const notes = sent().filter((m) => m.method === "session/prompt").map((m) => m.params.prompt[1].text);
  assert.deepEqual(notes, ["夥伴語言=zh-TW", "夥伴語言=en"]);
});

test("English 的指令：旁白和結果只留英文的行；中文的工作筆記丟掉", async (t) => {
  const { agent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  const narrations: string[] = [];
  const reply = await agent.prompt("draw a picture (English)", { onStep: () => {}, onNarration: (n) => narrations.push(n) }, "en");
  assert.deepEqual(narrations, ["Opening Paint."]);
  assert.equal(reply, "Done. The 長方形 is red.");
});

test("開新對話：建立新的 session，再關掉舊的；之前的指令不會帶進來", async (t) => {
  const { agent, sent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  await agent.prompt("打開 LINE", ignore);
  const old = agent.sessionId;
  await agent.newConversation();
  assert.notEqual(agent.sessionId, old);
  assert.deepEqual(sent().find((m) => m.method === "session/close")?.params, { sessionId: old });
  assert.equal(await agent.prompt("把剛剛那個關掉", ignore), "你說「把剛剛那個關掉」，之前說過 0 句。");
});

test("cancel 送出 session/cancel；prompt 結束並回傳目前為止的回覆", async (t) => {
  const { agent, sent } = makeAgent();
  t.after(() => agent.close());
  await agent.start();
  const reply = agent.prompt("慢慢做", ignore);
  await new Promise((r) => setTimeout(r, 200));
  agent.cancel();
  assert.equal(await reply, "做到一半");
  assert.deepEqual(sent().find((m) => m.method === "session/cancel")?.params, { sessionId: agent.sessionId });
});

test("cancel 時，還沒回答的權限請求回答 cancelled（只回答一次）", async (t) => {
  let release: (id: string) => void = () => {};
  const { agent, sent } = makeAgent("ok", { onPermission: () => new Promise((r) => (release = r)) });
  t.after(() => agent.close());
  await agent.start();
  const reply = agent.prompt("需要權限的事", ignore);
  await new Promise((r) => setTimeout(r, 200));
  agent.cancel();
  release("allow-once"); // too late: cancel already answered
  await reply;
  const answers = sent().filter((m) => m.id === 1000);
  assert.deepEqual(answers.map((m) => m.result), [{ outcome: { outcome: "cancelled" } }]);
});

test("English 的指令：Claude Code 還沒準備好的錯誤仍是繁體中文", async () => {
  const { agent } = makeAgent("ok");
  await assert.rejects(agent.prompt("hi", ignore, "en"), /Claude Code 還沒準備好/);
});

test("English 的指令進行中 adapter 結束時，錯誤仍是繁體中文", async (t) => {
  const { agent } = makeAgent("ok");
  t.after(() => agent.close());
  await agent.start();
  await assert.rejects(agent.prompt("exit now (結束程序)", ignore, "en"), /Claude Code 已結束（代碼 4）/);
});

/** The 組長 starts a background 組員, which does `inside`. */
const oneMember = (inside: FakeStep[][]): LeadScript => ({ prompts: [[[{ tool: "Agent", member: "m1", inside }]]] });
/** Real time, for the process of the fake agent. */
const until = async (done: () => boolean) => {
  for (let i = 0; !done(); i++) {
    assert.ok(i < 500, "it took too long");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("onMember：組長那一輪先結束，組員之後做的步驟照樣回報，並說是哪個組員；組員開始和做完都通知", async (t) => {
  const seen: string[] = [];
  const { agent, sent } = makeAgent("ok", {
    onMember: (id, working) => seen.push(`${id} ${working ? "開始" : "做完"}`),
    onToolCall: (_id, by) => seen.push(`步驟 ${by}`),
    onToolEnd: (_id, ok) => seen.push(`步驟結束 ${ok}`),
  }, oneMember([[{ tool: "Read", ms: 100 }], [{ tool: "Bash" }]]));
  t.after(() => agent.close());
  await agent.start();
  await agent.prompt("打開講義", ignore);
  assert.ok(!seen.includes("m1 做完"), "組長那一輪結束時，組員還在做");
  await until(() => seen.includes("m1 做完"));
  assert.deepEqual(seen.filter((s) => s !== "步驟結束 true"), ["m1 開始", "步驟 m1", "步驟 m1", "m1 做完"]);
  assert.equal(seen.filter((s) => s === "步驟結束 true").length, 2);
  assert.deepEqual(sent().find((m) => m.method === "initialize")?.params.clientCapabilities.subagents, {});
});

test("onMember：組長在沒有 prompt 時做的步驟也回報；組長寫的文字不變成旁白", async (t) => {
  const calls: (string | undefined)[] = [];
  const narrations: string[] = [];
  const script: LeadScript = { ...oneMember([[{ tool: "Read" }]]), ends: [[[{ tool: "TaskStop", writes: "做完了，我想一下。" }]]] };
  const { agent } = makeAgent("ok", {
    onMember: () => {},
    onToolCall: (_id, by) => calls.push(by),
  }, script);
  t.after(() => agent.close());
  await agent.start();
  await agent.prompt("打開講義", { ...ignore, onNarration: (text) => narrations.push(text) });
  await until(() => calls.length === 2);
  assert.deepEqual(calls, ["m1", undefined]);
  assert.deepEqual(narrations, []);
});

test("沒有 onMember 時（現在的新版和舊版），不宣告 subagents，prompt 等組員做完才結束", async (t) => {
  const ended: boolean[] = [];
  const { agent, sent } = makeAgent("ok", { onToolEnd: (_id, ok) => ended.push(ok) }, oneMember([[{ tool: "Read", ms: 50 }]]));
  t.after(() => agent.close());
  await agent.start();
  await agent.prompt("打開講義", ignore);
  assert.equal("subagents" in sent().find((m) => m.method === "initialize").params.clientCapabilities, false);
  assert.deepEqual(ended, [true, true]);
});

test("instructions 接在 Claude Code 原來的 system prompt 後面", async (t) => {
  const { agent, sent } = makeAgent("ok", { instructions: "你是組長。" });
  t.after(() => agent.close());
  await agent.start();
  assert.deepEqual(sent().find((m) => m.method === "session/new").params._meta.systemPrompt, { append: "你是組長。" });
});

test("只有 Claude Code 不見了、連線程式還在：組員變成 idle 以前通知一次；再 start() 有新的 session，用同一個連線程式", async (t) => {
  const seen: string[] = [];
  const { agent, sent } = makeAgent("ok", { onExit: () => void seen.push("不見了"), onMember: (id, working) => void seen.push(`${id} ${working}`) }, oneMember([[{ tool: "Bash", ms: 100 }], [{ tool: "Bash", how: "gone" }]]));
  t.after(() => agent.close());
  await agent.start();
  const first = agent.sessionId;
  await agent.prompt("你好", ignore);
  await until(() => seen.includes("不見了"));
  await agent.start();
  assert.notEqual(agent.sessionId, first);
  await agent.prompt("你好", ignore);
  assert.deepEqual(seen, ["m1 true", "不見了"]);
  assert.equal(sent().filter((m) => m.fakeAgentStarted).length, 1);
});

test("只有 Claude Code 不見了：開著的話失敗；之後的話說沒有送到。兩種都先通知", async (t) => {
  for (const [ms, notSent] of [[0, false], [50, true]] as const) {
    const seen: string[] = [];
    const { agent } = makeAgent("ok", { onExit: () => void seen.push("不見了") }, { prompts: [[[{ tool: "ToolSearch", how: "gone", ms }, ...(ms ? [] : [{ tool: "ToolSearch", ms: 5000 }])]]] });
    t.after(() => agent.close());
    await agent.start();
    const prompt = () => agent.prompt("你好", { ...ignore, onNotSent: () => void seen.push("沒有送到") });
    if (notSent) {
      await prompt();
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.deepEqual(seen, []);
    }
    await assert.rejects(prompt(), notSent ? /Claude Code 沒有在執行/ : /exited unexpectedly/);
    assert.deepEqual(seen, notSent ? ["沒有送到", "不見了"] : ["不見了"]);
  }
});

test("Claude Code 自己結束時通知一次，再 start() 就有新的 session；夥伴自己關掉時不通知", async (t) => {
  let exits = 0;
  const { agent } = makeAgent("ok", { onExit: () => void exits++ });
  t.after(() => agent.close());
  await agent.start();
  const first = agent.sessionId;
  await assert.rejects(agent.prompt("結束程序", ignore), /Claude Code 已結束（代碼 4）/);
  assert.equal(exits, 1);
  await agent.start();
  assert.notEqual(agent.sessionId, first);
  assert.match(await agent.prompt("你好", ignore), /你說「你好」/);
  agent.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(exits, 1);
});
