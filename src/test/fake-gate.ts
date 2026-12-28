// The 新版 in a 通話 with the fake ACP agent behind it: real ACP, the real HTTP hooks of the 工具關卡 and the real 夥伴 MCP.
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBuddy } from "../core/buddy-core";
import type { Verdict } from "../core/teacher-question";
import { AcpAgent } from "../main/acp";
import { startBuddyMcp } from "../main/buddy-mcp";
import { askTeacherTool, registerConsentTool } from "../main/teacher-tools";
import { ToolGateHook } from "../main/tool-gate-hook";
import { delegation, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import type { FakeStep } from "./fake-acp-agent";
import { flush } from "./fakes";

interface GateWork {
  answerLimitS?: number;
  gateGone?: boolean;
  saysStop?: boolean;
  /** More events of the 通話, after the 派工 at 1500. */
  script?: TimedEvent[];
  /** What the answer judge says to each answer. */
  verdict?: Verdict;
  failJudge?: string;
  /** ask_teacher and register_consent reach the 夥伴核心. Without this, the fake agent only pretends to call them. */
  asks?: boolean;
}

/** The teacher gives one 指令, and the fake Claude Code does `batches` for it. */
export async function atWork(t: TestContext, batches: FakeStep[][], { answerLimitS = 600, gateGone = false, saysStop = false, script: more = [], asks = false, ...judge }: GateWork = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "tool-gate-"));
  const log = path.join(dir, "sent.jsonl");
  const gate = new ToolGateHook(() => buddy.toolGate!);
  await gate.start();
  const mcp = asks ? await startBuddyMcp([askTeacherTool({ askTeacher: (q) => buddy.askTeacher(q) }, true), registerConsentTool(() => buddy.toolGate!)]) : null;
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_LOG: log },
    cwd: dir,
    mcpServers: () => (mcp ? [mcp.entry()] : []),
    ...gate.agentOptions,
    claudeOptions: () => {
      const options = gate.agentOptions.claudeOptions();
      for (const [{ hooks }] of Object.values(options.settings.hooks)) for (const hook of hooks) hook.timeout = answerLimitS;
      return options;
    },
  });
  t.after(() => {
    agent.close();
    gate.close();
    void mcp?.close();
    // The fake agent needs a moment to leave the folder.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const script = [...teacherSays(500, ["幫我報名"]), ...delegation(1500, "a"), ...(saysStop ? teacherSays(4000, ["停"]) : []), ...more];
  const f = makeCallFakes({ transcript: "今天教三角形。", ...judge, call: { connectMs: 1700, script } });
  f.reader.answer = async ({ question }) => (question === undefined ? { kind: "command", text: JSON.stringify(batches) } : { kind: "answer" });
  const buddy = createBuddy(true, { ...f.ports, agent });
  await buddy.start();
  if (gateGone) gate.close();
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const ran = (): string[] => lines().flatMap((line) => line.ran ?? []);
  /** What Claude Code read for each step that did not run, and for each answer of these two tools. */
  const told = (): string[] => lines().flatMap((line) => line.told ?? []);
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
