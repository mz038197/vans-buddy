// A fake ACP agent for tests: speaks JSON-RPC lines on stdio like claude-agent-acp, with no Claude behind it. It has one session for each 組員.
// FAKE_ACP_MODE: "ok" (default) | "auth" (session/new needs login) | "crash" (exits at initialize) | "one-fails" (the third session does not open).
// FAKE_ACP_TEAM: JSON of a TeamScript. Each turn of a 組員 does its next item, whatever the text is.
// FAKE_ACP_LOG: a file that gets a start line, then every message the client sent, one JSON per line.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

/** One tool call. */
export interface FakeStep {
  tool: string;
  input?: Record<string, unknown>;
  /** What the tool gives back, as text. */
  response?: string;
  /** "fails": it runs and gives an error. "refused": Claude Code refuses it after the gate. "invalid": Claude Code refuses it before any hook. "lost": only ACP shows it. "exit": the adapter ends while it runs, and each Claude Code with it. "gone": only the Claude Code of this session ends, while it runs or `ms` after it. */
  how?: "fails" | "refused" | "invalid" | "lost" | "exit" | "gone";
  /** It asks the client for a permission after the gate, and runs only when it is allowed. */
  permission?: true;
  /** How long the tool runs. */
  ms?: number;
  /** It starts together with the one before it, as the read-only tools do. */
  together?: boolean;
  /** The steps of a helper with the agentId `helper`, that this skill starts. ACP shows them with `parentToolUseId`. */
  inside?: FakeStep[][];
  helper?: string;
}
/** The batches of one turn. */
type Turn = FakeStep[][];
/** What each 組員 does in its turns, in their order. A turn without an item does nothing. */
export interface TeamScript {
  m1?: Turn[];
  m2?: Turn[];
  m3?: Turn[];
  /** For each text that comes into a turn: the turn goes on with these batches. */
  steered?: { m1?: Turn[]; m2?: Turn[]; m3?: Turn[] };
  /** What they do after the adapter or a Claude Code ended and started again. */
  again?: TeamScript;
}
type Id = "m1" | "m2" | "m3";
interface HttpHook { url: string; headers?: Record<string, string>; timeout: number; onFailure?: string }
interface Session {
  id: string;
  member: Id;
  /** The HTTP hooks, as the client gave them. */
  hooks: Record<string, { hooks: HttpHook[] }[]>;
  /** The 夥伴 MCP. */
  vans?: { url: string; headers: { name: string; value: string }[] };
  turn: { batches: Turn; stopped: boolean; stop(): void } | null;
  /** Aborted when its Claude Code is gone and the adapter, which this process is, works on. */
  gone: AbortController;
}

const mode = process.env.FAKE_ACP_MODE ?? "ok";
const logFile = process.env.FAKE_ACP_LOG;
const log = (line: object) => logFile && appendFileSync(logFile, JSON.stringify(line) + "\n");
const given: TeamScript | null = JSON.parse(process.env.FAKE_ACP_TEAM ?? "null");
/** An earlier process of this test wrote to the log, so this one is the new start after it. */
let script = given?.again && logFile && existsSync(logFile) && readFileSync(logFile, "utf8").includes("fakeAgentStarted") ? given.again : given;
const sessions = new Map<string, Session>();
let nextSession = 0;
let nextOwnId = 1000;
const waiting = new Map<number, (result: unknown) => void>();
log({ fakeAgentStarted: true, hasVcrKey: "VCR_API_KEY" in process.env });

const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const update = (sessionId: string, u: object): void => void send({ method: "session/update", params: { sessionId, update: u } });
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
  void handle(msg).catch((err) => send({ id: msg.id, error: { code: -32603, message: String(err instanceof Error ? err.message : err) } }));
});

/** Claude Code ends, and the adapter works on, as with claude-agent-acp 0.113.0: the open prompt fails, and the session is not there any more. */
function claudeCodeGone(session: Session) {
  sessions.delete(session.id);
  if (script?.again) script = script.again;
  session.gone.abort();
}
/** Nothing more happens in a session that is gone. */
const alive = ({ gone }: Session) => (gone.signal.aborted ? new Promise<never>(() => {}) : undefined);

/**
 * Like Claude Code in VC-337: ACP shows all the tool calls of a batch first. Each one then asks the PreToolUse hook. A refused
 * one has no PostToolUse hook. A stop ends the turn at once, but its running 夥伴 tool hears nothing of it (VC-407).
 */
async function runBatches(session: Session, batches: Turn, parent?: { id: string; helper: string }) {
  const { turn } = session;
  const told = (text: string) => log({ told: text });
  /** Returns true when the step must not run. */
  const hook = async (event: string, input: object) => {
    for (const { url, headers, timeout, onFailure } of (session.hooks[event] ?? []).flatMap((h) => h.hooks)) {
      try {
        const body = JSON.stringify({ session_id: session.id, hook_event_name: event, ...(parent && { agent_id: parent.helper }), ...input });
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(timeout * 1000) });
        if (!res.ok) throw new Error(String(res.status));
        const { hookSpecificOutput: answer } = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
        if (answer?.permissionDecision === "deny") {
          told(answer.permissionDecisionReason ?? "");
          return true;
        }
      } catch {
        if (onFailure === "block") return true;
      }
    }
    return false;
  };
  const run = async ({ id, tool, input = {}, response = "ok", how, permission, ms = 0, inside, helper }: FakeStep & { id: string }): Promise<void> => {
    const step = { tool_use_id: id, tool_name: tool, tool_input: input };
    if (how === "lost") return;
    const over = (status: string): void => update(session.id, { sessionUpdate: "tool_call_update", toolCallId: id, status });
    if (how === "invalid" || (await hook("PreToolUse", step)) || how === "refused") return over("failed");
    if (permission && !(await allowed(session.id, id, tool))) {
      told("no permission");
      return over("failed");
    }
    if (turn?.stopped) return;
    log({ ran: tool, by: session.member });
    if (how === "exit") process.exit(4);
    if (how === "gone" && ms) return void setTimeout(() => claudeCodeGone(session), ms);
    if (how === "gone") claudeCodeGone(session);
    await alive(session);
    await new Promise((resolve) => setTimeout(resolve, ms));
    if (inside) await runBatches(session, inside, { id, helper: helper ?? `helper-of-${id}` });
    await alive(session);
    let failed = how === "fails";
    const own = /^mcp__vans__(register_consent|say|pass_on|stop_mine|stop_video|send_video|resize_preview|hang_up|long_work)$/.exec(tool)?.[1];
    if (own && session.vans) {
      const answer = await callVans(session, own, input, id);
      await alive(session);
      if (turn?.stopped) return; // Claude Code did not wait for it.
      told((response = answer.text));
      failed = answer.isError;
    }
    await hook(failed ? "PostToolUseFailure" : "PostToolUse", failed ? step : { ...step, tool_response: [{ type: "text", text: response }] });
    over(failed ? "failed" : "completed");
  };
  // A text that comes into the turn adds to `batches`.
  for (const batch of batches) {
    await alive(session);
    if (turn?.stopped) return;
    const steps = batch.map((step) => ({ ...step, id: `toolu_${nextOwnId++}` }));
    for (const { id, tool } of steps)
      update(session.id, { sessionUpdate: "tool_call", toolCallId: id, title: tool, status: "pending", _meta: { claudeCode: { toolName: tool, ...(parent && { parentToolUseId: parent.id }) } } });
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
async function allowed(sessionId: string, toolCallId: string, tool: string): Promise<boolean> {
  const options = [{ optionId: "reject", name: "No", kind: "reject_once" }, { optionId: "allow-once", name: "Yes", kind: "allow_once" }];
  const answer = (await ask("session/request_permission", { sessionId, toolCall: { toolCallId, title: tool, _meta: { claudeCode: { toolName: tool } } }, options })) as { outcome: { optionId?: string } };
  return answer.outcome.optionId === "allow-once";
}

/** Call a tool of the 夥伴 MCP, over its real HTTP. */
async function callVans({ vans, gone }: Session, name: string, args: object, id: string): Promise<{ text: string; isError: boolean }> {
  const { url, headers } = vans!;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...Object.fromEntries(headers.map((h) => [h.name, h.value])) },
    signal: gone.signal,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: { "claudecode/toolUseId": id } } }),
  });
  const { result, error } = JSON.parse(/^data: (.*)$/m.exec(await res.text())![1]);
  return { text: error?.message ?? result.content[0].text, isError: error !== undefined || result.isError === true };
}

async function handle(msg: { id?: number; method: string; params: any }) {
  const { id, method, params } = msg;
  const session = sessions.get(params?.sessionId);
  const noSession = () => send({ id, error: { code: -32002, message: "Resource not found", data: { sessionId: params.sessionId } } });
  switch (method) {
    case "initialize":
      if (mode === "crash") {
        process.stderr.write("boom\n");
        process.exit(3);
      }
      send({ method: "auth/status_update", params: { state: "authenticated" } });
      return send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    case "session/new": {
      const n = nextSession++;
      if (mode === "auth") return send({ id, error: { code: -32000, message: "Authentication required" } });
      if (mode === "one-fails" && n % 3 === 2) return send({ id, error: { code: -32603, message: "no more sessions" } });
      const hooks: Session["hooks"] = params._meta?.claudeCode?.options?.settings?.hooks ?? {};
      const member = (/\/(m[123])$/.exec(hooks.PreToolUse?.[0]?.hooks[0]?.url ?? "")?.[1] ?? `m${(n % 3) + 1}`) as Id;
      const sessionId = `sess-${process.pid}-${n + 1}`;
      sessions.set(sessionId, { id: sessionId, member, hooks, vans: params.mcpServers?.find((s: { name: string }) => s.name === "vans"), turn: null, gone: new AbortController() });
      return send({ id, result: { sessionId, modes: { currentModeId: "auto", availableModes: [] } } });
    }
    case "session/set_mode":
      return send({ id, result: {} });
    case "session/close":
      sessions.delete(params.sessionId);
      return send({ id, result: {} });
    case "session/cancel":
      return session?.turn?.stop();
    case "_session/steering": {
      if (!session) return noSession();
      if (!session.turn) return send({ id, result: { outcome: "promptRequired" } });
      session.turn.batches.push(...(script?.steered?.[session.member]?.shift() ?? []));
      return send({ id, result: { outcome: "injected" } });
    }
    case "session/prompt": {
      if (!session) return noSession();
      const batches = [...(script?.[session.member]?.shift() ?? [])];
      let stop = () => {};
      const stopped = new Promise<void>((resolve) => (stop = resolve));
      const turn = { batches, stopped: false, stop: () => void ((turn.stopped = true), stop()) };
      session.turn = turn;
      const ended = new Promise<never>((_, reject) => session.gone.signal.addEventListener("abort", () => reject(new Error("The Claude Agent process exited unexpectedly. Please start a new session."))));
      await Promise.race([runBatches(session, batches), stopped, ended]);
      session.turn = null;
      log({ promptOver: true });
      return send({ id, result: { stopReason: turn.stopped ? "cancelled" : "end_turn" } });
    }
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: `no ${method}` } });
  }
}
