// agent-desktop (vercel-labs): the 夥伴 operates the screen through its MCP server. See ADR-0002.
// The app owns one agent-desktop session. It shows the cursor overlay, and the MCP server runs inside it.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "./acp";
import { TEXT } from "../core/text";

export interface RunResult { code: number | null; stdout: string }
/** Runs the agent-desktop program once with these arguments and extra environment variables. Rejects when the program cannot start. */
export type Runner = (exe: string, args: string[], env: Record<string, string>) => Promise<RunResult>;

export interface AgentDesktopOptions {
  /** Absolute path of the agent-desktop program, or null when it is not installed. */
  exe: string | null;
  /**
   * The folder where agent-desktop keeps its state (AGENT_DESKTOP_HOME). Do not use the default, ~/.agent-desktop.
   * Codex's sandbox gives its own group read access to most folders directly under the user home.
   * agent-desktop refuses a state folder that another group can read (VC-303).
   * Do not make this folder. agent-desktop creates it with access only for the user, SYSTEM and Administrators.
   * It does not repair an existing folder.
   */
  home: string;
  /** Cursor overlay setting. Read at every prepare(). */
  overlay: () => boolean;
  run?: Runner;
}

/** The name of the MCP server. Its tools are `mcp__agent-desktop__desktop_<command>`. */
export const DESKTOP_SERVER = "agent-desktop";
const SESSION_NAME = "vans-buddy";
/** The environment variable that tells agent-desktop where its state folder is. */
const HOME_VARIABLE = "AGENT_DESKTOP_HOME";

/**
 * agent-desktop tools that Claude Code does not get. The 夥伴 owns the session and the cursor overlay.
 * Sandbox, trace, skills and notifications are not for the 夥伴. Key and mouse down/up always refuse.
 */
export const DESKTOP_DISALLOWED_TOOLS = [
  "session_start", "session_end", "session_list", "session_gc",
  "cursor_overlay_enable", "cursor_overlay_disable",
  "trace_show", "trace_export",
  "sandbox_install", "sandbox_create", "sandbox_start", "sandbox_stop", "sandbox_status", "sandbox_list", "sandbox_rm", "sandbox_exec",
  "skills_list", "skills_get", "skills_path",
  "list_notifications", "dismiss_notification", "dismiss_all_notifications", "notification_action",
  "key_down", "key_up", "mouse_down", "mouse_up",
  "status", "permissions", "version",
].map((tool) => `mcp__${DESKTOP_SERVER}__desktop_${tool}`);

export class AgentDesktop {
  private readonly run: Runner;
  private sessionId: string | null = null;

  constructor(private readonly opts: AgentDesktopOptions) {
    this.run = opts.run ?? runFile;
  }

  /** Check the program and start the agent-desktop session. Rejects with a reason the teacher can read. */
  async prepare(): Promise<void> {
    this.sessionId = null;
    if (!this.opts.exe) throw new Error(TEXT.noAgentDesktop);
    await this.call(["status"]);
    const args = ["session", "start", "--name", SESSION_NAME, "--no-trace"];
    if (this.opts.overlay()) args.push("--cursor");
    const data = (await this.call(args)) as { session_id?: unknown } | undefined;
    if (typeof data?.session_id !== "string") throw new Error(TEXT.noDesktopSession);
    this.sessionId = data.session_id;
  }

  /**
   * The MCP servers for a new Claude Code session: agent-desktop, or none when it is not ready.
   * `--headed` permits physical mouse and keyboard input (mouse_click, hover, drag, focus, type).
   * Without it these tools return POLICY_DENIED. The teacher wants visible control on their own computer.
   */
  mcpServers(): McpServer[] {
    if (!this.opts.exe || !this.sessionId) return [];
    return [{ name: DESKTOP_SERVER, command: this.opts.exe, args: ["mcp", "--headed", "--session", this.sessionId], env: [{ name: HOME_VARIABLE, value: this.opts.home }] }];
  }

  /** Turn the cursor overlay on or off in the running session. */
  async setOverlay(on: boolean): Promise<void> {
    if (!this.sessionId) return;
    await this.call(["cursor-overlay", on ? "enable" : "disable", "--session", this.sessionId]);
  }

  /** End the session. This also removes the cursor overlay. */
  async close(): Promise<void> {
    const id = this.sessionId;
    this.sessionId = null;
    if (id) await this.call(["session", "end", id]);
  }

  /**
   * The agent-desktop command port (DesktopCommand in desktop-types.ts): run one command outside the session and
   * return `data` of its JSON envelope. The 夥伴分頁 tools use it. Rejects with a reason the teacher can read.
   * It is an arrow property, not a method, so that main.ts can pass `desktop.command` as a function and `this` stays bound.
   */
  command = (args: string[]): Promise<unknown> => {
    if (!this.opts.exe) return Promise.reject(new Error(TEXT.noAgentDesktop));
    return this.call(args);
  };

  /** Run one command and return `data` of its JSON envelope. */
  private async call(args: string[]): Promise<unknown> {
    let result: RunResult;
    try {
      result = await this.run(this.opts.exe!, args, { [HOME_VARIABLE]: this.opts.home });
    } catch (err) {
      throw new Error(TEXT.agentDesktopCannotStart(err instanceof Error ? err.message : String(err)));
    }
    let envelope: { ok?: boolean; data?: unknown; error?: { code?: string; message?: string } } | null = null;
    try {
      envelope = JSON.parse(result.stdout.trim().split("\n").pop() ?? "");
    } catch {
      envelope = null;
    }
    if (envelope?.ok) return envelope.data;
    if (envelope?.error) throw new Error(TEXT.agentDesktopError(String(envelope.error.message ?? envelope.error.code)));
    throw new Error(TEXT.agentDesktopNoAnswer(result.code));
  }
}

/** The default runner: one process, no shell, no window. */
const runFile: Runner = (exe, args, env) =>
  new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, timeout: 15_000, env: { ...process.env, ...env } }, (err, stdout) => {
      if (err && typeof err.code !== "number") return reject(err); // could not start, or timed out
      resolve({ code: err ? (err.code as number) : 0, stdout: String(stdout) });
    });
  });

/** The agent-desktop program in node_modules for this CPU, or null when it is missing. */
export function findAgentDesktop(): string | null {
  try {
    const dir = path.dirname(require.resolve("agent-desktop/package.json"));
    // In a packaged app the program must be outside the asar archive.
    const exe = path.join(dir, "bin", `agent-desktop-win32-${process.arch}.exe`).replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
    return existsSync(exe) ? exe : null;
  } catch {
    return null;
  }
}
