// The way from Claude Code to the 工具關卡 in the 夥伴核心 (src/core/tool-gate.ts): Claude Code sends each step to this local
// server with its HTTP hooks and waits for the answer. Tested with the real Claude Code and Chrome in VC-337.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import type { ToolGate } from "../core/tool-gate";
import { TEXT } from "../core/text";
import { MEMBER_IDS, type MemberId } from "../core/things";
import type { AcpAgentOptions } from "./acp";

/** Claude Code waits this long for an answer, in seconds. Then the step does not run. */
const ANSWER_LIMIT_S = 600;
/** desktop_batch does many steps in one tool call, so the 工具關卡 cannot see them. Nobody can stop a helper of a 組員. */
const NOT_ALLOWED = ["mcp__agent-desktop__desktop_batch", "Agent"];

/** The fields of the hook input that the 夥伴 reads. `agent_id`: only in a helper that a skill started. */
interface HookInput { hook_event_name?: unknown; tool_use_id?: unknown; tool_name?: unknown; agent_id?: string; tool_input?: Record<string, unknown>; tool_response?: unknown; tool_calls?: { tool_use_id: string }[] }

export class ToolGateHook {
  private server: http.Server | null = null;
  private readonly token = randomBytes(16).toString("hex");

  /** `batchOver`: this 組員 did all steps of a batch, and it goes on when this resolves. */
  constructor(private readonly gate: () => ToolGate, private readonly batchOver: (member: MemberId) => Promise<void>) {}

  async start(): Promise<void> {
    const server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    this.server = server;
  }

  close(): void {
    this.server?.closeAllConnections();
    this.server?.close();
  }

  /**
   * For the agent connection. A step that Claude Code refuses itself comes to no hook, only to ACP, so the gate needs both.
   * Without a server, `claudeOptions` throws: then Claude Code does not start, because it must not work without the gate.
   */
  readonly agentOptions = {
    claudeOptions: (member) => {
      if (!this.server) throw new Error(TEXT.toolGateNotStarted);
      const { port } = this.server.address() as AddressInfo;
      const hook = {
        type: "http",
        url: `http://127.0.0.1:${port}/${member}`,
        headers: { Authorization: `Bearer ${this.token}` },
        timeout: ANSWER_LIMIT_S,
        // The default lets the step run when the gate does not answer.
        onFailure: "block",
      };
      const events = ["PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch"];
      return { disallowedTools: NOT_ALLOWED, settings: { hooks: Object.fromEntries(events.map((event) => [event, [{ hooks: [hook] }]])) } };
    },
    onToolCall: (id, member) => this.gate().seen(id, member),
    onToolEnd: (id, ok) => this.gate().ended(id, ok),
  } satisfies Partial<AcpAgentOptions>;

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      if (req.headers.authorization !== `Bearer ${this.token}`) return void res.writeHead(401).end();
      const member = MEMBER_IDS.find((id) => req.url === `/${id}`);
      if (!member) return void res.writeHead(404).end();
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const answer = JSON.stringify(await this.answer(member, JSON.parse(Buffer.concat(chunks).toString("utf8"))));
      res.writeHead(200, { "content-type": "application/json" }).end(answer);
    } catch {
      // Any status that is not 2xx blocks the step.
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  }

  private async answer(member: MemberId, { hook_event_name: event, tool_use_id: id, tool_name: tool, agent_id: helper, tool_input: input = {}, tool_response: response, tool_calls: calls }: HookInput): Promise<object> {
    const gate = this.gate();
    if (event === "PostToolBatch") {
      gate.batchOver((calls ?? []).map((call) => call.tool_use_id), member, helper);
      // Its new words must come before its next answer. Between two steps, they move no tool to the background.
      if (helper === undefined) await this.batchOver(member);
      return {};
    }
    if (typeof id !== "string" || typeof tool !== "string") throw new Error("not a step");
    if (event === "PostToolUse" || event === "PostToolUseFailure") {
      // First the names: the next step can wait for this one.
      if (event === "PostToolUse") gate.learn(tool, member, response);
      gate.ended(id, event === "PostToolUse");
      return {};
    }
    if (event !== "PreToolUse") throw new Error("not an event of the gate");
    const blocked = await gate.mayRun(id, tool, member, input, helper);
    if (blocked !== null) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: blocked } };
    return {};
  }
}
