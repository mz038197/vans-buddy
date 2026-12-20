// A fake ACP agent for tests: speaks JSON-RPC lines on stdio like claude-agent-acp, with no Claude behind it.
// FAKE_ACP_MODE: "ok" (default) | "auth" (session/new needs login) | "crash" (exits at initialize).
// FAKE_ACP_LOG: a file that gets a start line, then every message the client sent, one JSON per line.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env.FAKE_ACP_MODE ?? "ok";
const logFile = process.env.FAKE_ACP_LOG;
const sessions = new Map<string, string[]>();
interface HttpHook { url: string; headers?: Record<string, string>; timeout: number; onFailure?: string }
/** The HTTP hooks of each session, as the client gave them. */
const hooks = new Map<string, Record<string, { hooks: HttpHook[] }[]>>();
let nextSession = 1;
let nextOwnId = 1000;
const waiting = new Map<number, (result: unknown) => void>();
const cancelWaiters = new Map<string, () => void>();
if (logFile) appendFileSync(logFile, JSON.stringify({ fakeAgentStarted: true, hasVcrKey: "VCR_API_KEY" in process.env }) + "\n");

const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const update = (sessionId: string, u: object) => send({ method: "session/update", params: { sessionId, update: u } });
const ask = (method: string, params: object) =>
  new Promise<unknown>((resolve) => {
    const id = nextOwnId++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  if (logFile) appendFileSync(logFile, line + "\n");
  const msg = JSON.parse(line);
  if (msg.method === undefined) {
    waiting.get(msg.id)?.(msg.result);
    waiting.delete(msg.id);
    return;
  }
  void handle(msg).catch((err) => send({ id: msg.id, error: { code: -32603, message: String(err) } }));
});

/** One tool call for a test of the 工具關卡. The test sends the batches as the JSON text of a prompt. */
export interface FakeStep {
  tool: string;
  /** "fails": it runs and gives an error. "refused": the permission is refused after the gate. "invalid": Claude Code refuses it before any hook. "lost": only ACP shows it. */
  how?: "fails" | "refused" | "invalid" | "lost";
  /** How long the tool runs. */
  ms?: number;
  /** It starts together with the one before it, as the read-only tools do. */
  together?: boolean;
  /** The steps of a subagent, while this tool runs. */
  inside?: FakeStep[][];
}

/**
 * Like Claude Code in VC-337: ACP shows all the tool calls of a batch first. Each one then asks the PreToolUse hook. A refused
 * one has no PostToolUse hook. It does not stop by itself after session/cancel, so only the gate holds the steps back.
 */
async function runBatches(sessionId: string, batches: FakeStep[][], parent?: string) {
  const agent = parent && { agent_id: `agent-of-${parent}` };
  /** Returns true when the step must not run. */
  const hook = async (event: string, input: object) => {
    for (const { url, headers, timeout, onFailure } of (hooks.get(sessionId)?.[event] ?? []).flatMap((h) => h.hooks)) {
      try {
        const body = JSON.stringify({ session_id: sessionId, hook_event_name: event, ...agent, ...input });
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(timeout * 1000) });
        if (!res.ok) throw new Error(String(res.status));
        const answer = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string } };
        if (answer.hookSpecificOutput?.permissionDecision === "deny") return true;
      } catch {
        if (onFailure === "block") return true;
      }
    }
    return false;
  };
  const run = async ({ id, tool, how, ms = 0, inside }: FakeStep & { id: string }) => {
    const step = { tool_use_id: id, tool_name: tool };
    if (how === "lost") return;
    const over = (status: string): void => void update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: id, status });
    if (how === "invalid" || (await hook("PreToolUse", step)) || how === "refused") return over("failed");
    if (logFile) appendFileSync(logFile, JSON.stringify({ ran: tool }) + "\n");
    if (inside) await runBatches(sessionId, inside, id);
    await new Promise((resolve) => setTimeout(resolve, ms));
    await hook(how === "fails" ? "PostToolUseFailure" : "PostToolUse", step);
    over(how === "fails" ? "failed" : "completed");
  };
  for (const batch of batches) {
    const steps = batch.map((step) => ({ ...step, id: `toolu_${nextOwnId++}` }));
    for (const { id, tool } of steps)
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: id, title: tool, status: "pending", _meta: { claudeCode: { toolName: tool, ...(parent && { parentToolUseId: parent }) } } });
    const group: Promise<void>[] = [];
    for (const step of steps) {
      if (!step.together) await Promise.all(group.splice(0));
      group.push(run(step));
    }
    await Promise.all(group);
    await hook("PostToolBatch", { tool_calls: steps.map(({ id, tool }) => ({ tool_use_id: id, tool_name: tool })) });
  }
}

async function handle(msg: { id?: number; method: string; params: any }) {
  const { id, method, params } = msg;
  switch (method) {
    case "initialize":
      if (mode === "crash") {
        process.stderr.write("boom\n");
        process.exit(3);
      }
      send({ method: "auth/status_update", params: { state: "authenticated" } });
      return send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    case "session/new": {
      if (mode === "auth") return send({ id, error: { code: -32000, message: "Authentication required" } });
      const sessionId = `sess-${process.pid}-${nextSession++}`;
      sessions.set(sessionId, []);
      hooks.set(sessionId, params._meta?.claudeCode?.options?.settings?.hooks ?? {});
      return send({ id, result: { sessionId, modes: { currentModeId: "auto", availableModes: [] } } });
    }
    case "session/set_mode":
      return send({ id, result: {} });
    case "session/close":
      sessions.delete(params.sessionId);
      return send({ id, result: {} });
    case "session/cancel":
      cancelWaiters.get(params.sessionId)?.();
      cancelWaiters.delete(params.sessionId);
      return;
    case "session/prompt": {
      const sid: string = params.sessionId;
      const past = sessions.get(sid);
      if (!past) return send({ id, error: { code: -32602, message: "unknown session" } });
      const text: string = params.prompt.map((b: { text?: string }) => b.text ?? "").join("");
      if (text.startsWith("[[")) {
        await runBatches(sid, JSON.parse(text));
        return send({ id, result: { stopReason: "end_turn" } });
      }
      update(sid, { sessionUpdate: "tool_call", toolCallId: "t0", title: "ToolSearch", kind: "search", status: "pending", _meta: { claudeCode: { toolName: "ToolSearch" } } });
      update(sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "date", kind: "execute", status: "pending", _meta: { claudeCode: { toolName: "Bash" } } });
      if (text.includes("結束程序")) process.exit(4); // The adapter stops during the 指令.
      if (text.includes("慢")) {
        // A long 指令: it runs until session/cancel, then ends with the reply so far.
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "做到一半" } });
        await new Promise<void>((resolve) => cancelWaiters.set(sid, resolve));
        return send({ id, result: { stopReason: "cancelled" } });
      }
      if (text.includes("英文")) {
        // The model mixes English work notes with Chinese sentences.
        const say = (t: string) => update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
        const tool = (n: number, title: string) =>
          update(sid, { sessionUpdate: "tool_call", toolCallId: `e${n}`, title, kind: "execute", status: "pending", _meta: { claudeCode: { toolName: "Bash" } } });
        say("Open Paint first.\n\n正在打開小畫家。");
        tool(2, "open paint");
        say("Now read the 歷史 section heading and following text.");
        tool(3, "read");
        say("我打開了小畫家，選了紅色，也畫了長方形。\n\n畫好了。");
        return send({ id, result: { stopReason: "end_turn" } });
      }
      if (text.includes("(English)")) {
        // An English 指令: the model mixes Chinese work notes with English sentences.
        const say = (t: string) => update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
        const tool = (n: number, title: string) =>
          update(sid, { sessionUpdate: "tool_call", toolCallId: `g${n}`, title, kind: "execute", status: "pending", _meta: { claudeCode: { toolName: "Bash" } } });
        say("先打開小畫家。\n\nOpening Paint.");
        tool(2, "open paint");
        say("Done. The 長方形 is red.\n\n已經畫好了。");
        return send({ id, result: { stopReason: "end_turn" } });
      }
      if (text.includes("旁白")) {
        // A long 指令: the model writes before each tool call, and the result after the last one.
        const say = (t: string) => update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
        const tool = (n: number, title: string) =>
          update(sid, { sessionUpdate: "tool_call", toolCallId: `n${n}`, title, kind: "execute", status: "pending", _meta: { claudeCode: { toolName: "Bash" } } });
        say("正在打開");
        say("小畫家。");
        tool(2, "open paint");
        update(sid, { sessionUpdate: "tool_call_update", toolCallId: "n2", status: "completed" });
        say("  \n");
        tool(3, "click");
        say("正在畫圖。");
        tool(4, "draw");
        if (!text.includes("沒結果")) say("畫好了。");
        return send({ id, result: { stopReason: "end_turn" } });
      }
      if (text.includes("權限")) {
        const answer = (await ask("session/request_permission", {
          sessionId: sid,
          toolCall: { toolCallId: "t1", title: "date" },
          options: [
            { optionId: "reject", name: "No", kind: "reject_once" },
            { optionId: "allow-once", name: "Yes", kind: "allow_once" },
          ],
        })) as { outcome: { optionId?: string } };
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `權限=${answer.outcome.optionId}。` } });
      }
      update(sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `你說「${text}」` } });
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `，之前說過 ${past.length} 句。` } });
      past.push(text);
      return send({ id, result: { stopReason: "end_turn" } });
    }
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: `no ${method}` } });
  }
}
