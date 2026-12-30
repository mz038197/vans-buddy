// A fake ACP agent for tests: speaks JSON-RPC lines on stdio like claude-agent-acp, with no Claude behind it.
// FAKE_ACP_MODE: "ok" (default) | "auth" (session/new needs login) | "crash" (exits at initialize).
// FAKE_ACP_LEAD: JSON of a LeadScript. Then the fake is a 組長: each prompt does the next item of `prompts`, whatever its text is.
// FAKE_ACP_LOG: a file that gets a start line, then every message the client sent, one JSON per line.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env.FAKE_ACP_MODE ?? "ok";
/** The client declared the `subagents` capability: a turn ends while its background subagents still work (VC-650). */
let subagents = false;
const logFile = process.env.FAKE_ACP_LOG;
const script: LeadScript | null = JSON.parse(process.env.FAKE_ACP_LEAD ?? "null");
/** An earlier process of this test wrote to the log, so this one is the new start after it. */
let lead = script?.again && logFile && existsSync(logFile) && readFileSync(logFile, "utf8").includes("fakeAgentStarted") ? script.again : script;
const sessions = new Map<string, string[]>();
interface HttpHook { url: string; headers?: Record<string, string>; timeout: number; onFailure?: string }
/** The 夥伴 MCP of each session. */
const vans = new Map<string, { url: string; headers: { name: string; value: string }[] }>();
/** The HTTP hooks of each session, as the client gave them. */
const hooks = new Map<string, Record<string, { hooks: HttpHook[] }[]>>();
let nextSession = 1;
let nextOwnId = 1000;
const waiting = new Map<number, (result: unknown) => void>();
const cancelWaiters = new Map<string, () => void>();
/** For each session: aborted when its Claude Code is gone and the adapter, which this process is, works on. */
const gone = new Map<string, AbortController>();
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
  input?: Record<string, unknown>;
  /** What the tool gives back, as text. */
  response?: string;
  /** "fails": it runs and gives an error. "refused": the permission is refused after the gate. "invalid": Claude Code refuses it before any hook. "lost": only ACP shows it. "exit": the adapter ends while it runs, and Claude Code with it. "gone": only Claude Code ends, while it runs or `ms` after it. */
  how?: "fails" | "refused" | "invalid" | "lost" | "exit" | "gone";
  /** A 權限開關 for it is off: it asks for the permission after the gate, and runs only when it is allowed. A number: Claude Code takes the request back after so many ms. */
  permission?: true | number;
  /** How long the tool runs. */
  ms?: number;
  /** It starts together with the one before it, as the read-only tools do. */
  together?: boolean;
  /** The steps of a subagent, while this tool runs. */
  inside?: FakeStep[][];
  /** With `inside`: a background 組員 with this agentId does them. The tool gives its result at once. */
  member?: string;
  /** With `inside`: a skill of a 組員 starts a helper with this agentId, and it does them while the skill runs. ACP does not show it. A stop of the 組員 ends it too, as with the real one (VC-760). */
  helper?: string;
  /** With `member`: it goes on after a stop, so only the 夥伴 holds its later steps back. */
  deaf?: boolean;
  /** What Claude Code writes before the step. It is no tool call. */
  writes?: string;
}
/** What a fake 組長 does. */
export interface LeadScript {
  /** For each prompt, in their order. */
  prompts: FakeStep[][][];
  /** For each end of a background 組員, in their order: Claude Code tells the 組長, and it goes on without a prompt. */
  ends?: FakeStep[][][];
  /** What it does after the adapter or Claude Code ended and started again. */
  again?: LeadScript;
}

/**
 * Claude Code ends, and the adapter works on, as with claude-agent-acp 0.113.0 (tried with the real one, VC-658): each 組員 at work is idle
 * without a stopReason, the open prompt fails, and the session is not there any more. Nothing else tells it.
 */
function claudeCodeGone(sessionId: string) {
  for (const member of [...workers.keys()].reverse()) update(sessionId, { sessionUpdate: "subagent_update", sessionId: member, state: { state: "idle" } });
  workers.clear();
  sessions.delete(sessionId);
  leadTurns = Promise.resolve();
  if (lead?.again) lead = lead.again;
  gone.get(sessionId)!.abort();
}
/** Nothing more happens in a session that is gone. */
const alive = (sessionId: string) => (gone.get(sessionId)!.signal.aborted ? new Promise<never>(() => {}) : undefined);

/**
 * Like Claude Code in VC-337: ACP shows all the tool calls of a batch first. Each one then asks the PreToolUse hook. A refused
 * one has no PostToolUse hook. It does not stop by itself after session/cancel, so only the gate holds the steps back.
 */
async function runBatches(sessionId: string, batches: FakeStep[][], parent?: string, member?: string, helper?: string) {
  const worker = member === undefined ? undefined : workers.get(member);
  const agent = member ? { agent_id: helper ?? member } : parent && { agent_id: `agent-of-${parent}` };
  // With the capability, a background 組員 has its own ACP session, with its agentId as the id.
  const updates = (subagents && member) || sessionId;
  const told = (text: string) => logFile && appendFileSync(logFile, JSON.stringify({ told: text }) + "\n");
  /** Returns true when the step must not run. A hook can change the input, as in Claude Code. */
  const hook = async (event: string, input: { tool_input?: unknown; [field: string]: unknown }) => {
    for (const { url, headers, timeout, onFailure } of (hooks.get(sessionId)?.[event] ?? []).flatMap((h) => h.hooks)) {
      try {
        const body = JSON.stringify({ session_id: sessionId, hook_event_name: event, ...agent, ...input });
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(timeout * 1000) });
        if (!res.ok) throw new Error(String(res.status));
        const answer = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: object } };
        if (answer.hookSpecificOutput?.updatedInput) input.tool_input = answer.hookSpecificOutput.updatedInput;
        if (answer.hookSpecificOutput?.permissionDecision === "deny") {
          told(answer.hookSpecificOutput.permissionDecisionReason ?? "");
          return true;
        }
      } catch {
        if (onFailure === "block") return true;
      }
    }
    return false;
  };
  const run = async ({ id, tool, input = {}, response = "ok", how, permission, ms = 0, inside, member: starts, helper: opens, deaf }: FakeStep & { id: string }) => {
    const step = { tool_use_id: id, tool_name: tool, tool_input: input };
    if (how === "lost") return;
    // The adapter does not send the call that starts a 組員, only one that failed.
    const over = (status: string): void => {
      if (!(subagents && starts && status === "completed") && !helper) update(updates, { sessionUpdate: "tool_call_update", toolCallId: id, status });
    };
    // Claude Code looks at the task before any hook.
    const notRunning = tool === "TaskStop" && !workers.has(String(input.task_id));
    if (how === "invalid" || notRunning || (await hook("PreToolUse", step)) || how === "refused") return over("failed");
    if (permission && !(await allowed(updates, id, tool, permission))) {
      told("no permission");
      return over("failed");
    }
    if (logFile) appendFileSync(logFile, JSON.stringify({ ran: tool }) + "\n");
    if (how === "exit") process.exit(4);
    if (how === "gone" && ms) return void setTimeout(() => claudeCodeGone(sessionId), ms);
    if (how === "gone") claudeCodeGone(sessionId);
    await alive(sessionId);
    if (inside && starts) {
      const busy = workers.get(starts);
      // It reads the message after the step that it does now.
      if (busy) busy.batches.push(...inside);
      else {
        const work = background(sessionId, inside, id, starts, deaf, updates);
        if (!subagents) await work;
      }
    } else if (inside && !opens) await runBatches(sessionId, inside, id);
    await new Promise((resolve) => setTimeout(resolve, ms));
    // `ms` is the time before the helper does its first step.
    if (inside && opens && !worker?.stopped) await runBatches(sessionId, inside, id, member, opens);
    await alive(sessionId);
    let failed = how === "fails";
    const own = /^mcp__vans__(ask_teacher|register_consent|say|answer_permission|stop_member|stop_video|send_video|resize_preview|hang_up|long_work)$/.exec(tool)?.[1];
    if (own && vans.has(sessionId)) {
      const answer = await callVans(sessionId, own, step.tool_input, id).catch(async (err) => (await alive(sessionId), Promise.reject(err)));
      await alive(sessionId);
      if (worker?.stopped) return; // Claude Code did not wait for it.
      told((response = answer.text));
      failed = answer.isError;
    }
    await hook(failed ? "PostToolUseFailure" : "PostToolUse", failed ? step : { ...step, tool_response: [{ type: "text", text: response }] });
    over(failed ? "failed" : "completed");
  };
  // A message for a 組員 at work adds to `batches`.
  for (const batch of batches) {
    await alive(sessionId);
    if (worker?.stopped) return;
    const steps = batch.map((step) => ({ ...step, id: `toolu_${nextOwnId++}` }));
    for (const { id, tool, writes, member: starts } of steps) {
      if (writes) update(updates, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: writes } });
      if (!(subagents && starts) && !helper) update(updates, { sessionUpdate: "tool_call", toolCallId: id, title: tool, status: "pending", _meta: { claudeCode: { toolName: tool, ...(parent && { parentToolUseId: parent }) } } });
    }
    const group: Promise<void>[] = [];
    for (const step of steps) {
      if (!step.together) await Promise.all(group.splice(0));
      group.push(run(step));
    }
    await Promise.all(group);
    await hook("PostToolBatch", { tool_calls: steps.map(({ id, tool }) => ({ tool_use_id: id, tool_name: tool })) });
  }
}

/** Ask the client for the permission of one tool call. */
async function allowed(sessionId: string, toolCallId: string, tool: string, permission: true | number): Promise<boolean> {
  const requestId = nextOwnId;
  const answer = ask("session/request_permission", {
    sessionId,
    toolCall: { toolCallId, title: tool, _meta: { claudeCode: { toolName: tool } } },
    options: [
      { optionId: "reject", name: "No", kind: "reject_once" },
      { optionId: "allow-once", name: "Yes", kind: "allow_once" },
    ],
  }) as Promise<{ outcome: { optionId?: string } }>;
  if (permission === true) return (await answer).outcome.optionId === "allow-once";
  await new Promise((resolve) => setTimeout(resolve, permission));
  send({ method: "$/cancel_request", params: { requestId } });
  return false;
}

/** The 組長 does one turn at a time: a prompt, or the end of a 組員. */
let leadTurns: Promise<void> = Promise.resolve();
const leadTurn = (turn: () => Promise<void>): Promise<void> => (leadTurns = leadTurns.then(turn));

/** The background 組員 that work now. */
const workers = new Map<string, { batches: FakeStep[][]; stopped: boolean; stop(): void }>();

/**
 * A background 組員 works. Its end, also after a stop, starts the next turn of the 組長, which has no prompt.
 * `parent`: the ACP session of the one that started it. The adapter tells of it there.
 * As in the trial of VC-407, a stop ends the 組員 at once, but its running 夥伴 tool hears nothing of it.
 */
async function background(sessionId: string, batches: FakeStep[][], call: string, member: string, deaf = false, parent = sessionId) {
  const state = (now: object) => subagents && update(parent, { sessionUpdate: "subagent_update", sessionId: member, state: now });
  state({ state: "running" });
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  const worker = { batches, stopped: false, stop: () => void (deaf || ((worker.stopped = true), stop())) };
  workers.set(member, worker);
  await Promise.race([runBatches(sessionId, batches, call, member), stopped]);
  workers.delete(member);
  state({ state: "idle", stopReason: worker.stopped ? "cancelled" : "end_turn" });
  const next = lead?.ends?.shift();
  if (next) await (subagents ? leadTurn(() => runBatches(sessionId, next)) : runBatches(sessionId, next));
}

/** Call a tool of the 夥伴 MCP, over its real HTTP. */
async function callVans(sessionId: string, name: string, args: object, id: string): Promise<{ text: string; isError: boolean }> {
  const { url, headers } = vans.get(sessionId)!;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...Object.fromEntries(headers.map((h) => [h.name, h.value])) },
    signal: gone.get(sessionId)!.signal,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: { "claudecode/toolUseId": id } } }),
  });
  const { result, error } = JSON.parse(/^data: (.*)$/m.exec(await res.text())![1]);
  return { text: error?.message ?? result.content[0].text, isError: error !== undefined || result.isError === true };
}

async function handle(msg: { id?: number; method: string; params: any }) {
  const { id, method, params } = msg;
  switch (method) {
    case "initialize":
      if (mode === "crash") {
        process.stderr.write("boom\n");
        process.exit(3);
      }
      subagents = params.clientCapabilities?.subagents !== undefined;
      send({ method: "auth/status_update", params: { state: "authenticated" } });
      return send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    case "session/new": {
      if (mode === "auth") return send({ id, error: { code: -32000, message: "Authentication required" } });
      const sessionId = `sess-${process.pid}-${nextSession++}`;
      sessions.set(sessionId, []);
      gone.set(sessionId, new AbortController());
      const server = params.mcpServers?.find((s: { name: string }) => s.name === "vans");
      if (server) vans.set(sessionId, server);
      hooks.set(sessionId, params._meta?.claudeCode?.options?.settings?.hooks ?? {});
      return send({ id, result: { sessionId, modes: { currentModeId: "auto", availableModes: [] } } });
    }
    case "session/set_mode":
      return send({ id, result: {} });
    case "session/close":
      sessions.delete(params.sessionId);
      return send({ id, result: {} });
    case "session/cancel":
      workers.get(params.sessionId)?.stop();
      cancelWaiters.get(params.sessionId)?.();
      cancelWaiters.delete(params.sessionId);
      return;
    case "session/prompt": {
      const sid: string = params.sessionId;
      const past = sessions.get(sid);
      if (!past) return send({ id, error: { code: -32002, message: "Resource not found", data: { sessionId: sid } } });
      const text: string = params.prompt.map((b: { text?: string }) => b.text ?? "").join("");
      if (lead) {
        const batches = lead.prompts.shift() ?? [];
        const ended = new Promise<never>((_, reject) => gone.get(sid)!.signal.addEventListener("abort", () => reject(new Error("The Claude Agent process exited unexpectedly. Please start a new session."))));
        await Promise.race([leadTurn(() => runBatches(sid, batches)), ended]);
        if (logFile) appendFileSync(logFile, JSON.stringify({ promptOver: true }) + "\n");
        return send({ id, result: { stopReason: "end_turn" } });
      }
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
