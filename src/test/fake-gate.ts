// One 組員 at work, with the fake ACP agent behind it: real ACP and the real HTTP hooks of the 工具關卡. For the tests of the gate around its steps.
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ScreenTurn } from "../core/screen-turn";
import { TeamBuddy } from "../core/team-buddy";
import { ToolGate, type ToolGateState } from "../core/tool-gate";
import { AcpAgent } from "../main/acp";
import { startBuddyMcp } from "../main/buddy-mcp";
import { teamTools } from "../main/teacher-tools";
import { teamAgentOptions } from "../main/team-session";
import { ToolGateHook } from "../main/tool-gate-hook";
import { delegation, makeCallFakes, teacherSays } from "./fake-call";
import type { FakeStep, LeadScript } from "./fake-acp-agent";
import { register, start } from "./fake-team";
import { FakeClock, flush } from "./fakes";

interface GateWork {
  answerLimitS?: number;
  gateGone?: boolean;
  saysStop?: boolean;
  /** The kinds that the 組長 registers for this 組員 before it starts. */
  consent?: string[];
}

/** The teacher gives one 指令, and one 組員 does `batches` for it. */
export async function atWork(t: TestContext, batches: FakeStep[][], { answerLimitS = 600, gateGone = false, saysStop = false, consent }: GateWork = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "tool-gate-"));
  const log = path.join(dir, "sent.jsonl");
  const gate = new ToolGateHook(() => buddy.toolGate);
  await gate.start();
  const mcp = await startBuddyMcp(teamTools(() => buddy));
  const lead: LeadScript = { prompts: [[...(consent ? [[register("m1", ...consent)]] : []), [start("m1", ...batches)]]] };
  const options = teamAgentOptions(() => buddy, gate.agentOptions);
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_LOG: log, FAKE_ACP_LEAD: JSON.stringify(lead) },
    cwd: dir,
    mcpServers: () => [mcp.entry()],
    ...options,
    claudeOptions: () => {
      const claude = options.claudeOptions();
      for (const [{ hooks }] of Object.values(claude.settings.hooks)) for (const hook of hooks) hook.timeout = answerLimitS;
      return claude;
    },
  });
  t.after(() => {
    agent.close();
    gate.close();
    void mcp.close();
    // The fake agent needs a moment to leave the folder.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const script = [...teacherSays(500, ["幫我報名"]), ...delegation(1500, "a"), ...(saysStop ? teacherSays(4000, ["停"]) : [])];
  const f = makeCallFakes({ transcript: "今天教三角形。", call: { connectMs: 1700, script } });
  const buddy: TeamBuddy = new TeamBuddy({ ...f.ports, agent });
  await buddy.start();
  if (gateGone) gate.close();
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  /** The tools that ran, without those of the 組長. */
  const ran = (): string[] => lines().flatMap((line) => line.ran ?? []).slice(consent ? 2 : 1);
  /** What the 組員 read for each step that did not run. */
  const told = (): string[] => lines().flatMap((line) => line.told ?? []).slice(consent ? 1 : 0);
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  /** Real time, for the process of the fake Claude Code. */
  const until = async (done: () => boolean) => {
    for (let i = 0; !done(); i++) {
      assert.ok(i < 500, "it took too long");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const over = () => until(() => buddy.history()[0]?.finishedAt !== undefined);
  buddy.click();
  return { ...f, buddy, gate, lines, ran, told, pass, until, over, /** The 指令 starts. */ go: () => pass(5200) };
}
/** Long enough for a step that nothing holds back. */
export const aMoment = () => new Promise((resolve) => setTimeout(resolve, 150));

/** A gate whose 夥伴核心 has no more rules, unless the test gives one. */
export const plainGate = (state: Partial<ToolGateState> = {}, clock = new FakeClock()) =>
  new ToolGate(clock, { working: () => true, dictating: () => false, refuse: () => null, over: () => {}, waits: () => false, screen: new ScreenTurn(clock, () => {}), ...state });
