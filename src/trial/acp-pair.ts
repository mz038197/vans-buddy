// A small ACP client with several sessions in ONE adapter, as ADR 0010 of VC-113 describes it.
// The AcpAgent of the 夥伴 has one session, and it does not report failed tool calls, so trial B has its own client.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

/** What one prompt gave: the whole reply, and the text of each Chrome tool result that went wrong. */
export interface PromptResult { reply: string; disconnects: string[]; toolErrors: string[]; /** How many Chrome tool calls gave an answer. */ chromeAnswers: number }

const CHROME_TOOL = /^mcp__claude-in-chrome__/;
/**
 * Texts of Claude Code 2 for a lost Chrome connection. They can come in a result that is not marked as failed.
 * "failed unexpectedly" can also be another error. It counts here, so trial B never passes by mistake.
 */
const DISCONNECTED = /extension is not connected|browser tools are not available|tab group no longer exists|extension disconnected|displaced by a newer call|none has been selected for this session|connection was lost|tool call failed unexpectedly|never delivered to the chrome extension|disconnected before responding|did not respond within|MCP server \S+ (is )?not connected/i;

/** `status` and `text` can come in two messages, and a message can come twice. So a call counts at the end, once. */
interface ToolCall { name?: string; status?: string; text: string }
interface Turn { reply: string; tools: Map<string, ToolCall> }

export class AcpSessions {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private readonly turns = new Map<string, Turn>();

  constructor(private readonly opts: { command: string; args: string[]; env?: NodeJS.ProcessEnv; cwd: string; claudeOptions: Record<string, unknown> }) {}

  async start(): Promise<void> {
    const env = { ...(this.opts.env ?? process.env) };
    delete env.VCR_API_KEY; // Claude Code does not need the router key.
    const child = spawn(this.opts.command, this.opts.args, { env, stdio: "pipe", windowsHide: true });
    this.child = child;
    createInterface({ input: child.stdout }).on("line", (line) => this.onLine(line));
    child.stdin.on("error", () => {}); // The exit handler reports it.
    child.stderr.resume(); // Logs only. They can hold account details.
    const fail = (err: Error) => {
      this.child = null;
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    child.on("error", fail);
    child.on("exit", (code) => fail(new Error(`Claude Code 結束了（${code}）`)));
    await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "vans-buddy-trial", version: "0.0.0" },
    });
  }

  async newSession(): Promise<string> {
    const { sessionId } = await this.request("session/new", {
      cwd: this.opts.cwd,
      mcpServers: [],
      _meta: { claudeCode: { options: { settingSources: ["project", "local"], ...this.opts.claudeOptions } } },
    });
    await this.request("session/set_mode", { sessionId, modeId: "bypassPermissions" });
    return sessionId;
  }

  async prompt(sessionId: string, text: string): Promise<PromptResult> {
    const turn: Turn = { reply: "", tools: new Map() };
    this.turns.set(sessionId, turn);
    try {
      await this.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
      return { reply: turn.reply, ...countCalls([...turn.tools.values()]) };
    } finally {
      this.turns.delete(sessionId);
    }
  }

  cancel(sessionId: string): void {
    this.write({ method: "session/cancel", params: { sessionId } });
  }

  close(): void {
    const child = this.child;
    if (!child) return;
    child.stdin.end();
    setTimeout(() => child.kill(), 3000).unref();
  }

  private onLine(line: string) {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method === undefined) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p?.reject(new Error([msg.error.message, msg.error.data?.errorKind].filter(Boolean).join(" ") || "Claude Code 回報錯誤，沒有說原因"));
      else p?.resolve(msg.result);
    } else if (msg.method === "session/update") this.onUpdate(msg.params);
    else if (msg.method === "session/request_permission") {
      const allow = msg.params.options.find((o: { kind: string }) => o.kind === "allow_once")?.optionId;
      this.write({ id: msg.id, result: { outcome: allow ? { outcome: "selected", optionId: allow } : { outcome: "cancelled" } } });
    } else if (msg.id !== undefined) this.write({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
  }

  private onUpdate({ sessionId, update: u }: { sessionId: string; update: any }) {
    const turn = this.turns.get(sessionId);
    if (!turn) return;
    if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") turn.reply += u.content.text;
    if (u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update") return;
    const call: ToolCall = turn.tools.get(u.toolCallId) ?? { text: "" };
    turn.tools.set(u.toolCallId, call);
    call.name = u._meta?.claudeCode?.toolName ?? call.name;
    call.status = u.status ?? call.status;
    call.text = textOf(u.content) || textOf(u.rawOutput) || call.text;
  }

  private request(method: string, params: unknown): Promise<any> {
    if (!this.child) return Promise.reject(new Error("Claude Code 沒有在執行"));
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

function countCalls(calls: ToolCall[]): Omit<PromptResult, "reply"> {
  const ended = calls.filter((c) => c.name && CHROME_TOOL.test(c.name) && (c.status === "completed" || c.status === "failed"));
  const short = (c: ToolCall) => `${c.name!.replace(CHROME_TOOL, "")}：${c.text.replace(/\s+/g, " ").slice(0, 160)}`;
  const lost = ended.filter((c) => DISCONNECTED.test(c.text));
  return { disconnects: lost.map(short), toolErrors: ended.filter((c) => c.status === "failed" && !lost.includes(c)).map(short), chromeAnswers: ended.length };
}

/** All text inside an ACP content value, without the image data of a screenshot. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(" ");
  if (!value || typeof value !== "object") return "";
  const v = value as { text?: unknown; content?: unknown };
  return textOf(v.text) || textOf(v.content);
}
