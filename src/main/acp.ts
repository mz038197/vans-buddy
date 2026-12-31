// The agent connection: an ACP client for Claude Code (@agentclientprotocol/claude-agent-acp), with one session for each 組員 (ADR 0014).
// JSON-RPC 2.0, one JSON object per line on the adapter's stdin/stdout. See ADR-0001.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { TeamAgentPort } from "../core/ports";
import { TEXT } from "../core/text";
import type { BuddyLanguage } from "../core/language";
import { MEMBER_IDS, type MemberId } from "../core/things";

/** An MCP server for session/new, in the ACP shape. */
export type McpServer =
  | { type: "http"; name: string; url: string; headers: { name: string; value: string }[] }
  | { name: string; command: string; args: string[]; env: { name: string; value: string }[] };

export interface AcpAgentOptions {
  /** The program to run, for example node (or Electron with ELECTRON_RUN_AS_NODE=1). */
  command: string;
  /** For example [".../claude-agent-acp/dist/index.js"]. */
  args: string[];
  env?: NodeJS.ProcessEnv;
  /** The 夥伴 工作資料夾: the cwd of Claude Code. It must exist. */
  cwd: string;
  /** Rules that go after the system prompt of Claude Code. */
  instructions?: string;
  /** MCP servers for the new session of this 組員 (agent-desktop #5, 夥伴 MCP #6). Called at every session/new. */
  mcpServers?: (member: MemberId) => McpServer[];
  /** Extra claude-agent-sdk Options for this 組員, merged into `_meta.claudeCode.options`. */
  claudeOptions?: (member: MemberId) => Record<string, unknown>;
  /** A note sent after a text as a second text block, or null: the 夥伴語言 rule (VC-70) and the 捷徑清單 (#6). */
  promptContext?: (text: string, language: BuddyLanguage) => string | null;
  /** A new 對話 starts: at the first start(), after the adapter ended, and at newConversation(). */
  onConversation?: () => void;
  /** A 組員 takes a step. `title`: as Claude Code shows it. */
  onStep?: (member: MemberId, title: string, tool: string) => void;
  /** Claude Code sent a tool call. Maybe the tool never runs. */
  onToolCall?: (id: string, member: MemberId) => void;
  /** A tool call is over. `ok` false: it failed, or it did not run. */
  onToolEnd?: (id: string, ok: boolean) => void;
  /**
   * Claude Code of these 組員 ended by itself after start(), with the adapter or alone, so their sessions are gone. It comes before the open
   * prompt() rejects. start() starts it again. When it ended alone and nothing was open, only the next prompt() shows it.
   */
  onExit?: (members: readonly MemberId[]) => void;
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
/** Tool calls that are not real steps. */
const HIDDEN_TOOLS = new Set(["ToolSearch"]);

export class AcpAgent implements TeamAgentPort {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private exitError: Error | null = null;
  /** The ACP session of each 組員. One is missing after its Claude Code ended. */
  private readonly sessions = new Map<MemberId, string>();

  constructor(private readonly opts: AcpAgentOptions) {}

  async start(): Promise<void> {
    if (!this.child) {
      this.spawnAdapter();
      await this.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "vans-buddy", version: "0.1.0" },
      });
    }
    if (!this.sessions.size) this.opts.onConversation?.();
    await this.open(MEMBER_IDS.filter((member) => !this.sessions.has(member)));
  }

  /** Open the new sessions, then close the old ones so that their queries end. When one does not open, the old ones stay. */
  async newConversation(): Promise<void> {
    const old = [...this.sessions.values()];
    await this.open(MEMBER_IDS);
    this.opts.onConversation?.();
    await Promise.all(old.map((sessionId) => this.closeSession(sessionId)));
  }

  /** All of them, or none. */
  private async open(members: readonly MemberId[]) {
    const opened = await Promise.allSettled(members.map((member) => this.newSession(member)));
    const failed = opened.find((one) => one.status === "rejected");
    if (failed) {
      await Promise.all(opened.map((one) => one.status === "fulfilled" && this.closeSession(one.value)));
      throw failed.reason;
    }
    opened.forEach((one, i) => one.status === "fulfilled" && this.sessions.set(members[i]!, one.value));
  }

  private async newSession(member: MemberId): Promise<string> {
    const { sessionId } = await this.request("session/new", {
      cwd: this.opts.cwd,
      mcpServers: this.opts.mcpServers?.(member) ?? [],
      _meta: { ...(this.opts.instructions && { systemPrompt: { append: this.opts.instructions } }), claudeCode: { options: { settingSources: ["project", "local"], ...this.opts.claudeOptions?.(member) } } },
    });
    await this.request("session/set_mode", { sessionId, modeId: "bypassPermissions" });
    return sessionId;
  }

  /** The others work without it. */
  private closeSession(sessionId: string): Promise<void> {
    return this.request("session/close", { sessionId }).catch(() => {});
  }

  async prompt(member: MemberId, text: string, language: BuddyLanguage, onNotSent: () => void): Promise<void> {
    const sessionId = this.sessions.get(member);
    if (!sessionId) {
      onNotSent();
      throw new Error(TEXT.claudeCodeNotReady);
    }
    try {
      await this.request("session/prompt", { sessionId, prompt: this.blocks(text, language) });
    } catch (err) {
      if (!(err instanceof AdapterError)) throw err;
      // Maybe Claude Code is gone and the adapter, another process, works on.
      const notSent = err.code === SESSION_NOT_FOUND || err.message.includes(SESSION_ENDED);
      if (notSent) onNotSent();
      if (notSent || err.message.includes(CLAUDE_CODE_DIED)) this.sessionLost(member, sessionId);
      throw notSent ? new Error(TEXT.claudeCodeNotRunning) : err;
    }
  }

  async steer(member: MemberId, text: string, language: BuddyLanguage): Promise<boolean> {
    const sessionId = this.sessions.get(member);
    if (!sessionId) return false;
    // Without a turn, the adapter must not start one: nobody would hear of its end.
    const { outcome } = await this.request("_session/steering", { sessionId, prompt: this.blocks(text, language), _meta: { steering: { idleBehavior: "promptRequired" } } });
    return outcome === "injected";
  }

  private blocks(text: string, language: BuddyLanguage) {
    const note = this.opts.promptContext?.(text, language);
    return [text, ...(note ? [note] : [])].map((block) => ({ type: "text", text: block }));
  }

  /** The adapter still runs, but Claude Code of this session is gone. */
  private sessionLost(member: MemberId, sessionId: string) {
    if (this.sessions.get(member) !== sessionId) return;
    this.sessions.delete(member);
    this.opts.onExit?.([member]);
    // In case that something of it is still there.
    void this.closeSession(sessionId);
  }

  cancel(member: MemberId): void {
    const sessionId = this.sessions.get(member);
    if (sessionId) this.write({ method: "session/cancel", params: { sessionId } });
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
      if (over) return;
      over = true;
      const lost = this.child === child ? [...this.sessions.keys()] : [];
      if (this.child === child) this.child = null;
      this.sessions.clear();
      this.exitError = err;
      if (lost.length) this.opts.onExit?.(lost);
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
    // The 工具關卡 asks for the 權限開關. So no request comes in normal use, and nobody can answer one.
    if (msg.method === "session/request_permission" && msg.id !== undefined) return this.write({ id: msg.id, result: { outcome: { outcome: "cancelled" } } });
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

  private onUpdate({ sessionId, update: u }: { sessionId: string; update: any }) {
    const member = MEMBER_IDS.find((id) => this.sessions.get(id) === sessionId);
    if (!member) return;
    // The adapter also makes tool calls of its own, for example for a compaction. Those never are "pending".
    if (u.sessionUpdate === "tool_call" && u.status === "pending") {
      const tool: string = u._meta?.claudeCode?.toolName ?? u.title ?? "";
      if (!HIDDEN_TOOLS.has(tool)) this.opts.onStep?.(member, String(u.title ?? tool), tool);
      // A skill can start a helper. Its steps have their own batches, and only the hooks name the helper.
      if (!u._meta?.claudeCode?.parentToolUseId) this.opts.onToolCall?.(u.toolCallId, member);
    }
    if (u.sessionUpdate === "tool_call_update" && (u.status === "completed" || u.status === "failed")) this.opts.onToolEnd?.(u.toolCallId, u.status === "completed");
  }

  private request(method: string, params: unknown): Promise<any> {
    if (!this.child) return Promise.reject(this.exitError ?? new Error(TEXT.claudeCodeNotRunning));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  private write(msg: object) {
    this.child?.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }
}
