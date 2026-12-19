// A fake ACP adapter for the tests and the rehearsal of trial B: each session "uses Chrome" with plain HTTP calls to the test page.
// TRIAL_FAKE: "ok" | "shared-tab" (both sessions use one tab) | "swap" (session 2 types in the page of session 1)
// | "disconnect" (a tool gives TRIAL_FAKE_ERROR) | "hang" (never ends before a cancel)
// | "no-tools" (Claude has no Chrome tools and only says so) | "limit" (the account can do no more now: an error)
// | "split" (the real adapter can send the status and the text of a tool call in two messages, and one of them twice).
import { createInterface } from "node:readline";

const mode = process.env.TRIAL_FAKE ?? "ok";
const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const cancels = new Map<string, () => void>();
let sessions = 0;
let running = 0;
let mostRunning = 0;

const post = (url: string, data: Record<string, string>) => fetch(url, { method: "POST", body: new URLSearchParams(data) }).then((r) => r.text());

async function prompt(sid: string, text: string): Promise<string> {
  const tool = (id: string, name: string, status: string, result: string) => {
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: id, title: name, status: "pending", _meta: { claudeCode: { toolName: name } } } } });
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: id, status, content: [{ type: "content", content: { type: "text", text: result } }] } } });
  };
  if (mode === "hang") {
    await new Promise<void>((resolve) => cancels.set(sid, resolve));
    return "";
  }
  if (mode === "disconnect" && sid === "s2") tool("t1", "mcp__claude-in-chrome__navigate", "completed", process.env.TRIAL_FAKE_ERROR!);
  if (mode === "no-tools") return "我沒有 Chrome 的工具";
  const page = /http:\S+/.exec(text);
  if (!page) {
    // The check before the rounds.
    tool("t0", "mcp__claude-in-chrome__tabs_context_mcp", "completed", "No tab group exists");
    return "OK";
  }
  if (mode === "split") {
    const part = (update: object) => send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "t9", ...update } } });
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "t9", title: "navigate", _meta: { claudeCode: { toolName: "mcp__claude-in-chrome__navigate" } } } } });
    part({ rawOutput: "Browser extension is not connected" });
    part({ status: "failed" });
    part({ status: "failed" });
  }
  tool("t2", "mcp__claude-in-chrome__find", "failed", "Element not found");
  tool("t3", "ToolSearch", "failed", "not a Chrome tool");
  let url = page[0];
  const word = /輸入 (\S+) /.exec(text)![1];
  if (mode === "swap" && sid === "s2") url = url.replace("/1/", "/0/");
  const tab = mode === "shared-tab" ? "one" : sid;
  if (!(await fetch(url)).ok) throw new Error("no page");
  await post(`${url}/open`, { tab });
  return post(`${url}/submit`, { tab, word });
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "session/new") return send({ id, result: { sessionId: `s${++sessions}` } });
  if (method === "session/cancel") return cancels.get(params.sessionId)?.();
  if (method !== "session/prompt") return send({ id, result: {} });
  if (mode === "limit") return send({ id, error: { code: -32603, message: "You've hit your limit", data: { errorKind: "rate_limit" } } });
  mostRunning = Math.max(mostRunning, ++running);
  await new Promise((r) => setTimeout(r, 20));
  const code = await prompt(params.sessionId, params.prompt[0].text);
  running--;
  send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `確認碼 ${code}，同時 ${mostRunning}` } } } });
  send({ id, result: { stopReason: "end_turn" } });
});
