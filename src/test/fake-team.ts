// A TeamBuddy in a 通話, for the tests of the 組長 and its 組員 (ADR 0012).
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TeamBuddy } from "../core/team-buddy";
import { AcpAgent } from "../main/acp";
import { startBuddyMcp } from "../main/buddy-mcp";
import { permissionAsk } from "../main/permission-settings";
import { answerPermissionTool, registerConsentTool, sayTool } from "../main/teacher-tools";
import { ToolGateHook } from "../main/tool-gate-hook";
import type { FakeStep, LeadScript } from "./fake-acp-agent";
import { delegation, FakeCalls, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, FakeClock, flush } from "./fakes";

export const say = (kind: string, text: string, about = 1): FakeStep => ({ tool: "mcp__vans__say", input: { kind, text, about } });
/** A question of the 組長. `thing`: its name for what the question is about. `read`: the newest message that it read. */
export const ask = (thing: string, text: string, about = 1, read = about): FakeStep => ({ tool: "mcp__vans__say", input: { kind: "question", text, about, thing, read } });
export const register = (member: string, ...actions: string[]): FakeStep => ({ tool: "mcp__vans__register_consent", input: { member, actions } });
export const permit = (request: number, agree: boolean): FakeStep => ({ tool: "mcp__vans__answer_permission", input: { request, agree } });
export const start = (member: string, ...inside: FakeStep[][]): FakeStep => ({ tool: "Agent", member, inside });
export const OPEN = "mcp__vans__open_file";
export const DELETE: FakeStep = { tool: "Bash", input: { command: "rm 舊名單.txt" } };
export const ONE_THING = [...teacherSays(500, ["幫我打開講義"]), ...delegation(2600, "a")];

/** With a fake Claude Code: the real ACP client, 工具關卡 hooks and 夥伴 MCP are between them. `script`: the 通話, in the time of the fake clock. The first 8 seconds pass at once. */
export async function atWork(t: TestContext, lead: LeadScript, script: TimedEvent[] = ONE_THING) {
  const dir = mkdtempSync(path.join(tmpdir(), "leader-work-"));
  const log = path.join(dir, "sent.jsonl");
  const clock = new FakeClock();
  const calls = new FakeCalls(clock, { script });
  const gate = new ToolGateHook(() => buddy.toolGate);
  await gate.start();
  const mcp = await startBuddyMcp([sayTool(() => buddy), registerConsentTool(() => buddy.toolGate), answerPermissionTool(() => buddy)]);
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_LOG: log, FAKE_ACP_LEAD: JSON.stringify(lead) },
    cwd: dir,
    mcpServers: () => [mcp.entry()],
    ...gate.agentOptions,
    onPermission: (req, signal) => buddy.permissionRequest({ ...permissionAsk(req), signal }, req.sessionId),
    onMember: (member, working) => buddy.memberChanged(member, working),
  });
  t.after(() => {
    agent.close();
    gate.close();
    void mcp.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const buddy: TeamBuddy = new TeamBuddy({ clock, call: calls, agent });
  await buddy.start();
  buddy.click();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      clock.advance(100);
      await flush();
    }
  };
  await pass(8000);
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const ran = (): string[] => lines().flatMap((line) => line.ran ?? []);
  const told = (): string[] => lines().flatMap((line) => line.told ?? []);
  const said = () => calls.started[0].said;
  /** Real time, for the process of the fake Claude Code. */
  const until = async (done: () => boolean) => {
    for (let i = 0; !done(); i++) {
      assert.ok(i < 500, `it took too long: ${JSON.stringify({ ran: ran(), told: told(), said: said() })}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  /** What ran, and "over" for the end of a prompt, in their order. */
  const order = (): string[] => lines().flatMap((line) => line.ran ?? (line.promptOver ? "over" : []));
  return { ran, told, said, until, order, pass };
}

/** Only the words, without Claude Code. `lead`: what the 組長 does when it gets message `n`. */
export async function inCall(script: TimedEvent[], lead: (n: number, buddy: TeamBuddy) => void = () => {}) {
  const clock = new FakeClock();
  const calls = new FakeCalls(clock, { script });
  let n = 0;
  const agent = new FakeAgent(() => (lead(++n, buddy), "組長寫的文字"));
  const buddy: TeamBuddy = new TeamBuddy({ clock, call: calls, agent });
  await buddy.start();
  buddy.click();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      clock.advance(100);
      await flush();
    }
  };
  /** Until `ms` in the 通話, which connects after 1700. */
  let at = -1700;
  const to = async (ms: number) => {
    await pass(ms - at);
    at = ms;
  };
  return { buddy, agent, to, said: () => calls.started[0].said };
}
