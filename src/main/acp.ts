// The agent connection: an ACP client for Claude Code (@agentclientprotocol/claude-agent-acp).
// JSON-RPC 2.0, one JSON object per line on the adapter's stdin/stdout. See ADR-0001.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { PermissionOptionKind } from "../core/permissions";
import type { AgentPort, AgentProgress } from "../core/ports";
import { TEXT } from "../core/text";
import { DEFAULT_LANGUAGE, type BuddyLanguage } from "../core/language";

/** An MCP server for session/new, in the ACP shape. */
export type McpServer =
  | { type: "http"; name: string; url: string; headers: { name: string; value: string }[] }
  | { name: string; command: string; args: string[]; env: { name: string; value: string }[] };

/** One choice in a session/request_permission. */
export interface PermissionOption { optionId: string; name: string; kind: PermissionOptionKind }
export interface PermissionRequest { sessionId: string; toolCall: { toolCallId: string; title?: string; _meta?: { claudeCode?: { toolName?: string } } }; options: PermissionOption[] }
/** The optionId to select, or null to answer "cancelled". `signal`: aborts when nobody waits for the answer any more. */
export type PermissionHandler = (req: PermissionRequest, signal: AbortSignal) => Promise<string | null>;

export interface AcpAgentOptions {
  /** The program to run, for example node (or Electron with ELECTRON_RUN_AS_NODE=1). */
  command: string;
  /** For example [".../claude-agent-acp/dist/index.js"]. */
  args: string[];
  env?: NodeJS.ProcessEnv;
  /** The 夥伴 工作資料夾: the cwd of Claude Code. It must exist. */
  cwd: string;
  /** MCP servers for each new session (agent-desktop #5, 夥伴 MCP #6). Called at every session/new. */
  mcpServers?: () => McpServer[];
  /** Extra claude-agent-sdk Options, merged into `_meta.claudeCode.options`. */
  claudeOptions?: () => Record<string, unknown>;
  /** A note sent after the 指令 text as a second text block, or null: the 夥伴語言 rule (VC-70) and the 捷徑清單 (#6). */
  promptContext?: (text: string, language: BuddyLanguage) => string | null;
  /** Answers session/request_permission. Default: allow once (權限開關 default: all on). */
  onPermission?: PermissionHandler;
  /** Called with the id of each new session (a new 對話): at start() and at newConversation(). */
  onSession?: (sessionId: string) => void;
  /**
   * A 組員 starts to work (`working` true), or its work is over. `member`: its agentId, which is also its `agent_id` in the hooks.
   * `stopped`: its work is over because somebody stopped it.
   * With this, the turn of the 組長 ends while its 組員 still work, and their steps and those of the 組長 are reported at any time (ADR 0012).
   */
  onMember?: (member: string, working: boolean, stopped: boolean) => void;
  /** A 組員 takes a step. `title`: the same as in AgentProgress.onStep. Only with onMember. */
  onMemberStep?: (member: string, title: string) => void;
  /** Rules that go after the system prompt of Claude Code. Its subagents do not get them. */
  instructions?: string;
  /** Claude Code sent a tool call. `by`: the tool call of the subagent that did it, or with onMember the 組員. Maybe the tool never runs. */
  onToolCall?: (id: string, by?: string) => void;
  /** A tool call is over. `ok` false: it failed, or it did not run. */
  onToolEnd?: (id: string, ok: boolean) => void;
  /**
   * Claude Code ended by itself after start(), with the adapter or alone, so its session is gone. It comes before the open prompt() rejects
   * and before a 組員 is over by that. start() starts it again. When it ended alone and nothing was open, only the next prompt() shows it.
   */
  onExit?: () => void;
}

/** JSON-RPC error code of ACP authRequired. */
const AUTH_REQUIRED = -32000;
/** JSON-RPC error code of the adapter for a session that it does not have. */
const SESSION_NOT_FOUND = -32002;
/** What the adapter (0.113.0) says when Claude Code ended during a prompt, and when it ended before the prompt. */
const CLAUDE_CODE_DIED = "process exited unexpectedly";
const SESSION_ENDED = "session has ended";
/** An error that the adapter answered. */
class AdapterError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}
/** Tool calls that are not real steps of a 指令. */
const HIDDEN_TOOLS = new Set(["ToolSearch"]);

/**
 * The last line of the text in the 夥伴語言. The model sometimes writes work notes in the other language;
 * the 夥伴 speaks only its 夥伴語言. "" when no line is in that language.
 * 繁體中文: the line has more Chinese characters than English words, so it can still hold English names,
 * such as 「Example Domain」. English: the line has more English words than Chinese characters.
 */
export function lastLineIn(text: string, language: BuddyLanguage): string {
  const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
  const han = (l: string) => count(l, /\p{Script=Han}/gu);
  const words = (l: string) => count(l, /[A-Za-z]+/g);
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const inLanguage = lines.filter((l) => (language === "en" ? words(l) > han(l) : han(l) > words(l)));
  return inLanguage.at(-1) ?? "";
}

/** One running prompt. `text`: what the model wrote since the last tool call. `language`: the 夥伴語言 of the 指令. */
interface Turn { text: string; progress: AgentProgress; language: BuddyLanguage }

export class AcpAgent implements AgentPort {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private turn: Turn | null = null;
  private exitError: Error | null = null;
  /** The 組員 of this session. Only with onMember. */
  private readonly members = new Set<string>();
  /** session/request_permission ids that wait for an answer, with the session that asked. An abort tells the handler that nobody waits any more. */
  private readonly openPermissions = new Map<number, { sessionId: string; abort: AbortController }>();
  /** The id of the current 對話 (ACP session), or null before start(). */
  sessionId: string | null = null;

  constructor(private readonly opts: AcpAgentOptions) {}

  /** Start the adapter, when it does not run, and open a new session. Each start of the 夥伴 is a new 對話. */
  async start(): Promise<void> {
    if (!this.child) this.spawnAdapter();
    await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...(this.opts.onMember && { subagents: {} }) },
      clientInfo: { name: "vans-buddy", version: "0.1.0" },
    });
    await this.newConversation();
  }

  /** 開新對話: open a new session, then close the old one so its query ends. */
  async newConversation(): Promise<void> {
    const old = this.sessionId;
    await this.newSession();
    if (old) await this.request("session/close", { sessionId: old }).catch(() => {}); // the new 對話 works without it
  }

  /** Open a new session (a fresh 對話). */
  async newSession(): Promise<void> {
    const result = await this.request("session/new", {
      cwd: this.opts.cwd,
      mcpServers: this.opts.mcpServers?.() ?? [],
      _meta: { ...(this.opts.instructions && { systemPrompt: { append: this.opts.instructions } }), claudeCode: { options: { settingSources: ["project", "local"], ...this.opts.claudeOptions?.() } } },
    });
    this.sessionId = result.sessionId as string;
    this.members.clear();
    this.opts.onSession?.(this.sessionId);
    await this.request("session/set_mode", { sessionId: this.sessionId, modeId: "bypassPermissions" });
  }

  /**
   * Send one 指令 in the 夥伴語言 `language` (default: 繁體中文). The last line in that language before a tool call
   * is a 旁白: it goes to progress.onNarration when the tool call arrives.
   * Resolves with the result: the last line in that language after the last tool call, or "" when there is none.
   */
  async prompt(text: string, progress: AgentProgress, language: BuddyLanguage = DEFAULT_LANGUAGE): Promise<string> {
    const { sessionId } = this;
    if (!sessionId) throw new Error(TEXT.claudeCodeNotReady);
    const turn: Turn = { text: "", progress, language };
    this.turn = turn;
    try {
      const note = this.opts.promptContext?.(text, language);
      const prompt = [{ type: "text", text }, ...(note ? [{ type: "text", text: note }] : [])];
      await this.request("session/prompt", { sessionId, prompt }).catch((err) => this.promptFailed(sessionId, err, progress));
      return lastLineIn(turn.text, language);
    } finally {
      if (this.turn === turn) this.turn = null;
    }
  }

  /** Maybe Claude Code is gone and the adapter, another process, works on. Without onExit (the old version), it is an error as any other. */
  private promptFailed(sessionId: string, err: Error, progress: AgentProgress): never {
    if (!this.opts.onExit || !(err instanceof AdapterError)) throw err;
    const notSent = err.code === SESSION_NOT_FOUND || err.message.includes(SESSION_ENDED);
    if (notSent) progress.onNotSent?.();
    if (notSent || err.message.includes(CLAUDE_CODE_DIED)) this.sessionLost(sessionId);
    throw notSent ? new Error(TEXT.claudeCodeNotRunning) : err;
  }

  /** The adapter still runs, but Claude Code of this session is gone. */
  private sessionLost(sessionId: string) {
    if (this.sessionId !== sessionId) return;
    this.sessionId = null;
    this.members.clear();
    this.opts.onExit?.();
    for (const id of [...this.openPermissions.keys()]) this.answerPermission(id, null);
    // In case that something of it is still there.
    void this.request("session/close", { sessionId }).catch(() => {});
  }

  /**
   * Stop the running prompt. The open prompt() then resolves (stopReason "cancelled") with the text since the last tool call.
   * ACP requires an answer "cancelled" to every open session/request_permission.
   */
  cancel(): void {
    if (this.sessionId) this.notify("session/cancel", { sessionId: this.sessionId });
    for (const id of this.openPermissions.keys()) this.withdrawPermission(id);
  }

  /** Stop the work of one 組員. The 組長 and the others go on. Only with onMember, which then tells the end of the work. */
  stopMember(member: string): void {
    this.notify("session/cancel", { sessionId: member });
    for (const [id, { sessionId }] of this.openPermissions) if (sessionId === member) this.withdrawPermission(id);
  }

  /** End the adapter. Closing stdin makes it exit. */
  close(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    child.stdin.end();
    setTimeout(() => child.kill(), 3000).unref();
  }

  private spawnAdapter() {
    const env = { ...(this.opts.env ?? process.env) };
    delete env.VCR_API_KEY; // Claude Code does not need the router key.
    const child = spawn(this.opts.command, this.opts.args, { env, stdio: "pipe", windowsHide: true });
    this.child = child;
    this.exitError = null;
    let over = false;
    // Its last lines can come after its exit, and then they belong to no session.
    createInterface({ input: child.stdout }).on("line", (line) => over || this.onLine(line));
    child.stdin.on("error", () => {}); // A write after exit: the exit handler reports it.
    child.stderr.resume(); // Logs only. Do not show them: they can hold account details.
    const fail = (err: Error) => {
      over = true;
      const lost = this.child === child && this.sessionId !== null;
      if (this.child === child) this.child = null;
      this.sessionId = null;
      this.exitError = err;
      this.openPermissions.clear(); // Nobody reads the answers, and the next process has its own ids.
      if (lost) this.opts.onExit?.();
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    child.on("error", (err) => fail(new Error(TEXT.claudeCodeCannotStart(err.message))));
    child.on("exit", (code) => fail(new Error(TEXT.claudeCodeExited(code))));
  }

  private onLine(line: string) {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method === undefined) return this.onResponse(msg);
    if (msg.method === "session/update") return this.onUpdate(msg.params);
    if (msg.method === "$/cancel_request") return this.withdrawPermission(msg.params?.requestId);
    if (msg.method === "session/request_permission" && msg.id !== undefined) return void this.onPermission(msg.id, msg.params);
    if (msg.id !== undefined) this.write({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
  }

  private onResponse(msg: { id: number; result?: unknown; error?: { code: number; message: string } }) {
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (!msg.error) return p.resolve(msg.result);
    if (msg.error.code === AUTH_REQUIRED) p.reject(new Error(TEXT.notLoggedIn));
    else p.reject(new AdapterError(msg.error.code, msg.error.message));
  }

  private onUpdate(params: { sessionId: string; update: any }) {
    const { turn } = this;
    const u = params.update;
    const own = params.sessionId === this.sessionId;
    if (own && this.opts.onMember && u.sessionUpdate === "subagent_update" && u.state) {
      // The adapter gives no reason only when Claude Code is gone: its work is not done, so do not report it as over.
      if (this.opts.onExit && u.state.state === "idle" && u.state.stopReason === undefined) return this.sessionLost(params.sessionId);
      this.members.add(u.sessionId);
      // "unknown": nobody can see it any more. "requires_action" is still at work.
      this.opts.onMember(u.sessionId, u.state.state !== "idle" && u.state.state !== "unknown", u.state.stopReason === "cancelled");
    }
    if (this.members.has(params.sessionId)) {
      const toolName: string = u._meta?.claudeCode?.toolName ?? u.title ?? "";
      if (u.sessionUpdate === "tool_call" && u.status === "pending" && !HIDDEN_TOOLS.has(toolName)) this.opts.onMemberStep?.(params.sessionId, String(u.title ?? toolName));
      return this.reportTool(u, params.sessionId);
    }
    if (!own) return;
    if (turn || this.opts.onMember) this.reportTool(u, u._meta?.claudeCode?.parentToolUseId);
    if (!turn) return;
    if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") turn.text += u.content.text;
    if (u.sessionUpdate === "tool_call") {
      const narration = lastLineIn(turn.text, turn.language);
      turn.text = "";
      if (narration) turn.progress.onNarration(narration);
      const toolName: string = u._meta?.claudeCode?.toolName ?? u.title ?? "";
      if (!HIDDEN_TOOLS.has(toolName)) {
        turn.progress.onStep({ title: String(u.title ?? toolName) });
      }
    }
  }

  private reportTool(u: any, by?: string) {
    // The adapter also makes tool calls of its own, for example for a compaction. Those never are "pending".
    if (u.sessionUpdate === "tool_call" && u.status === "pending") this.opts.onToolCall?.(u.toolCallId, by);
    if (u.sessionUpdate === "tool_call_update" && (u.status === "completed" || u.status === "failed")) this.opts.onToolEnd?.(u.toolCallId, u.status === "completed");
  }

  private async onPermission(id: number, req: PermissionRequest) {
    const abort = new AbortController();
    this.openPermissions.set(id, { sessionId: req.sessionId, abort });
    const handler = this.opts.onPermission ?? allowOnce;
    let optionId: string | null;
    try {
      optionId = await handler(req, abort.signal);
    } catch {
      optionId = null;
    }
    this.answerPermission(id, optionId);
  }

  /** Claude Code does not wait for this answer any more. */
  private withdrawPermission(id: number) {
    const open = this.openPermissions.get(id);
    this.answerPermission(id, null);
    open?.abort.abort();
  }

  /** Answer one permission request once. A request that withdrawPermission() already answered gets nothing more. */
  private answerPermission(id: number, optionId: string | null) {
    if (!this.openPermissions.delete(id)) return;
    this.write({ id, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } });
  }

  private request(method: string, params: unknown): Promise<any> {
    if (!this.child) return Promise.reject(this.exitError ?? new Error(TEXT.claudeCodeNotRunning));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  private notify(method: string, params: unknown) {
    this.write({ method, params });
  }

  private write(msg: object) {
    this.child?.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }
}

/** The default permission answer: the first allow_once option. */
export const allowOnce: PermissionHandler = async (req) =>
  req.options.find((o) => o.kind === "allow_once")?.optionId ?? null;
