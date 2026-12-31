// Agent Browser (vercel-labs, ADR 0013): it works in the 專用 Chrome of the 夥伴. Claude Code gets its MCP server for the work inside a page.
// The tools of buddy-pages.ts open and show the pages, with the command port here.
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "./acp";
import { TEXT } from "../core/text";

/** Runs one Agent Browser command and returns `data` of its JSON answer. Rejects with a short reason. */
export type BrowserCommand = (args: string[]) => Promise<unknown>;

/** What Chrome itself tells: the process of its windows, and the real title of each tab. The tab list of Agent Browser can have an old title. */
export interface ChromeFacts {
  pid: number;
  /** By targetId. */
  titles: Map<string, string>;
}

export const BROWSER_SERVER = "agent-browser";
const SESSION = "vans-buddy";
const COMMAND_LIMIT_MS = 20_000;
const FACTS_LIMIT_MS = 3000;

/**
 * Browser tools that Claude Code does not get. Claude in Chrome: the pages are only in the 專用 Chrome, but Claude Code can have it on by default. Only the 夥伴 opens and switches pages, so that no page opens two times and the class sees it.
 * The other tools of Agent Browser here run scripts or saved tasks, which the 工具關卡 cannot read.
 */
export const BROWSER_DISALLOWED_TOOLS = ["mcp__claude-in-chrome", ...[
  "tools_profiles", "open", "read", "eval", "close", "tab_new", "tab_list", "tab_switch",
  "flow_list", "flow_run", "flow_steps", "flow_save",
].map((tool) => `mcp__${BROWSER_SERVER}__agent_browser_${tool}`)];

export interface AgentBrowserOptions {
  /** The Agent Browser program, or null when it is not installed. */
  exe: string | null;
  /** The Chrome of this computer, or null when it is not installed. */
  chrome: string | null;
  /** Its folder in the 夥伴資料夾. The logins of the 專用 Chrome are in `profile`. */
  home: string;
}

export class AgentBrowser {
  constructor(private readonly opts: AgentBrowserOptions) {}

  private get config() {
    return path.join(this.opts.home, "config.json");
  }

  /** Write its settings. With this file, Agent Browser reads no settings of the user or of a project. */
  prepare(): void {
    const { home, chrome } = this.opts;
    mkdirSync(path.join(home, "sock"), { recursive: true });
    const config = { headed: true, profile: path.join(home, "profile"), ...(chrome && { executablePath: chrome }), args: "--no-first-run,--no-default-browser-check" };
    writeFileSync(this.config, JSON.stringify(config, null, 2));
  }

  private get env(): Record<string, string> {
    return {
      AGENT_BROWSER_CONFIG: this.config,
      AGENT_BROWSER_SOCKET_DIR: path.join(this.opts.home, "sock"),
      AGENT_BROWSER_SESSION: SESSION,
      AGENT_BROWSER_SCREENSHOT_DIR: path.join(this.opts.home, "screenshots"),
      // Its background program closes Chrome when it ends. The default is after 1 hour without work.
      AGENT_BROWSER_IDLE_TIMEOUT_MS: "0",
      AGENT_BROWSER_NO_VERSION_CHECK: "1",
    };
  }

  /** The MCP servers for a new session: Agent Browser, or none when it cannot work here. */
  mcpServers(): McpServer[] {
    const { exe, chrome } = this.opts;
    if (!exe || !chrome) return [];
    return [{ name: BROWSER_SERVER, command: exe, args: ["mcp", "--config", this.config], env: Object.entries(this.env).map(([name, value]) => ({ name, value })) }];
  }

  /** An arrow property, so that main.ts can pass it as a function. */
  command: BrowserCommand = async (args) => {
    if (!this.opts.exe) throw new Error(TEXT.noAgentBrowser);
    if (!this.opts.chrome) throw new Error(TEXT.noChrome);
    return answerOf(await runFile(this.opts.exe, [...args, "--json"], this.env));
  };

  /** Ask the 專用 Chrome. It must run. */
  facts = async (): Promise<ChromeFacts> => {
    const { cdpUrl } = (await this.command(["get", "cdp-url"])) as { cdpUrl: string };
    return chromeFacts(cdpUrl);
  };
}

function answerOf(stdout: string): unknown {
  let answer: { success?: boolean; data?: unknown; error?: unknown } | null = null;
  try {
    answer = JSON.parse(stdout.trim().split("\n").pop() ?? "");
  } catch {
    // no JSON: the program broke off
  }
  if (answer?.success) return answer.data;
  throw new Error(TEXT.agentBrowserError(typeof answer?.error === "string" ? answer.error : ""));
}

/** One process, no shell, no window. A failed command also gives its reason in stdout. */
function runFile(exe: string, args: string[], env: Record<string, string>): Promise<string> {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_BROWSER_")));
  return new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, timeout: COMMAND_LIMIT_MS, encoding: "utf8", env: { ...own, ...env } }, (err, stdout) => {
      if (err && typeof err.code !== "number") return reject(new Error(TEXT.agentBrowserError(err.killed ? TEXT.tookTooLong : err.message)));
      resolve(stdout);
    });
  });
}

function chromeFacts(cdpUrl: string): Promise<ChromeFacts> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(cdpUrl);
    const results = new Map<number, any>();
    const finish = (done: () => void) => {
      clearTimeout(limit);
      socket.close();
      done();
    };
    const fail = () => finish(() => reject(new Error(TEXT.agentBrowserError(TEXT.tookTooLong))));
    const limit = setTimeout(fail, FACTS_LIMIT_MS);
    socket.onerror = fail;
    socket.onopen = () => ["SystemInfo.getProcessInfo", "Target.getTargets"].forEach((method, id) => socket.send(JSON.stringify({ id, method })));
    socket.onmessage = ({ data }) => {
      const { id, result } = JSON.parse(String(data));
      results.set(id, result);
      if (results.size < 2) return;
      const pid = results.get(0)?.processInfo?.find((one: { type: string }) => one.type === "browser")?.id;
      if (typeof pid !== "number") return fail();
      const targets = (results.get(1)?.targetInfos ?? []) as { targetId: string; title: string }[];
      finish(() => resolve({ pid, titles: new Map(targets.map(({ targetId, title }) => [targetId, title])) }));
    };
  });
}

/** The Agent Browser program in node_modules for this CPU, or null when it is missing. */
export function findAgentBrowser(): string | null {
  try {
    const from = [path.dirname(require.resolve("agent-browser/package.json"))];
    return path.join(path.dirname(require.resolve(`@agent-browser/cli-win32-${process.arch}-msvc/package.json`, { paths: from })), "bin", "agent-browser.exe");
  } catch {
    return null;
  }
}
