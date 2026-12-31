// A TeamBuddy in a 通話, for the tests of its three 組員 (ADR 0014).
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { CallBuddyPorts, Cue } from "../core/ports";
import { TeamBuddy } from "../core/team-buddy";
import { MEMBER_IDS, type MemberId } from "../core/things";
import { AcpAgent } from "../main/acp";
import { type BuddyMcp, defineTool, startBuddyMcp } from "../main/buddy-mcp";
import { teamTools } from "../main/teacher-tools";
import { teamAgentOptions } from "../main/team-session";
import { ToolGateHook } from "../main/tool-gate-hook";
import type { FakeStep, TeamScript } from "./fake-acp-agent";
import { delegation, type FakeCalls, frontSays, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, flush } from "./fakes";

/** The teacher says `words` from `at` on, and the 前台 gives a 派工 for them. The 夥伴 has them at about `at` + 2700. */
export const wants = (at: number, words: string, id = `w${at}`): TimedEvent[] => [...teacherSays(at, [words]), ...delegation(at + 2000, id)];
export const ONE_THING = wants(500, "幫我打開講義", "a");
/** The 前台 reads a question aloud. */
export const reads = (at: number, thing: string, question: string) => frontSays(at, `關於「${thing}」：${question}`);

export const say = (kind: string, text: string, thing?: string): FakeStep => ({ tool: "mcp__vans__say", input: { kind, text, ...(thing && { thing }) } });
export const register = (...actions: string[]): FakeStep => ({ tool: "mcp__vans__register_consent", input: { actions } });
/** A 夥伴 tool that works for `ms`. */
export const LONG = "mcp__vans__long_work";
export const longWork = (name: string, ms = 400): FakeStep => ({ tool: LONG, input: { name, ms } });
export const OPEN = "mcp__vans__open_file";
export const DELETE: FakeStep = { tool: "Bash", input: { command: "rm 舊名單.txt" } };

/** All that the 夥伴 has around it, without Claude Code. `script`: the 通話. */
function teamFakes(script: TimedEvent[], agent?: FakeAgent) {
  const f = makeCallFakes({ transcript: "今天交作業", call: { script }, agent });
  /** The sounds that something waits for the teacher. `f.log` has all sounds. */
  const cues: Cue[] = [];
  const view: CallBuddyPorts["view"] = {
    ...f.ports.view,
    playCue: (cue) => {
      f.ports.view.playCue(cue);
      if (cue === "result" || cue === "question") cues.push(cue);
    },
  };
  return {
    ...f,
    ports: { ...f.ports, view },
    cues,
    /** What waits for the teacher without a 通話. `f.view` has all that the 夥伴 shows, also the time of a 通話. */
    bubble: () => (["connecting", "in-call"].includes(f.view.state) ? null : f.view.bubble),
  };
}

/** Let `ms` go by on the fake clock, and let everything react in between. */
const passer = (f: ReturnType<typeof teamFakes>) => async (ms: number) => {
  for (let left = ms; left > 0; left -= 100) {
    f.clock.advance(Math.min(left, 100));
    await flush();
  }
};

/** The teacher starts the next 通話, and `script` happens in it. It is connected when this resolves. */
const callAgain = (calls: FakeCalls, buddy: TeamBuddy, pass: (ms: number) => Promise<void>) => async (script: TimedEvent[] = []) => {
  calls.plan = { script };
  buddy.click();
  await pass(1700);
  return calls.started.at(-1)!;
};

/** The test plays the 組員 and Jev. Without `auto`, each turn goes on until agent.over(). `auto`: a 組員 does this with each text, and its turn is over. */
export async function inCall(script: TimedEvent[], auto?: (text: string, member: MemberId, buddy: TeamBuddy) => unknown) {
  const agent = new FakeAgent(auto && ((text, member) => auto(text, member, buddy)));
  const f = teamFakes(script, agent);
  const { clock, calls, cues, bubble, jev } = f;
  const buddy: TeamBuddy = new TeamBuddy(f.ports);
  const started = buddy.start();
  await flush();
  await agent.ready();
  await started;
  buddy.click();
  const pass = passer(f);
  /** Until `ms` in the 通話, which connects after 1700. */
  let at = -1700;
  const to = async (ms: number) => {
    await pass(ms - at);
    at = ms;
  };
  let steps = 0;
  /** A 組員 wants to do a step. `answer`: null = it may, a text = why not, undefined = it waits. */
  const step = async (member: MemberId, tool: string, input: Record<string, unknown> = {}) => {
    const id = `step-${++steps}`;
    const one = { id, answer: undefined as string | null | undefined, over: async (ok = true) => {
      buddy.toolGate.ended(id, ok);
      buddy.toolGate.batchOver([id], member);
      await buddy.batchOver(member);
      await flush();
    } };
    void buddy.toolGate.mayRun(id, tool, member, input).then((answer) => (one.answer = answer));
    await flush();
    return one;
  };
  /** The 組員 does one step from start to end. */
  const does = async (member: MemberId, tool = "Read", input?: Record<string, unknown>) => {
    const one = await step(member, tool, input);
    assert.equal(one.answer, null, `${member} cannot do ${tool}`);
    await one.over();
  };
  /** What the 前台 got to say, without the empty answers to a 派工. */
  const said = (call = 0) => calls.started[call]!.said.flatMap(({ text }) => text || []);
  return { f, buddy, agent, jev, calls, cues, bubble, clock, to, step, does, said, callAgain: callAgain(calls, buddy, pass), pass: (ms = 0) => (ms ? pass(ms) : flush()) };
}

/**
 * With a fake Claude Code: the real ACP client, 工具關卡 hooks and 夥伴 MCP are between them. `team`: what each 組員 does.
 * `script`: the 通話, in the time of the fake clock. The first `passMs` of it pass at once.
 */
export async function atWork(t: TestContext, team: TeamScript, script: TimedEvent[] = ONE_THING, { answerLimitS = 600, passMs = 8000 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "team-work-"));
  const log = path.join(dir, "sent.jsonl");
  const f = teamFakes(script);
  const { calls, cues, bubble, jev } = f;
  const gate = new ToolGateHook(() => buddy.toolGate, (member) => buddy.batchOver(member));
  await gate.start();
  /** What the fake work did: all of it, or only until its stop. */
  const work = { done: [] as string[], stopped: [] as string[] };
  /** The fake work that began. */
  const begun: string[] = [];
  /** What the connection wrote to buddy.log. */
  const logged: string[] = [];
  const longTool = defineTool({
    name: "long_work",
    description: "Fake work that takes some time",
    inputSchema: { name: z.string(), ms: z.number() },
    run: async ({ name, ms }, { stopped }) => {
      begun.push(name);
      for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) {
        if (!stopped?.aborted) continue;
        work.stopped.push(name);
        throw new Error("stopped");
      }
      work.done.push(name);
      return "ok";
    },
  });
  const servers = new Map<MemberId, BuddyMcp>();
  for (const id of MEMBER_IDS) servers.set(id, await startBuddyMcp([...teamTools(() => buddy, id), longTool], (call) => buddy.toolGate.stopSignal(call)));
  const options = teamAgentOptions(() => buddy, gate.agentOptions, (line) => void logged.push(line));
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_LOG: log, FAKE_ACP_TEAM: JSON.stringify(team) },
    cwd: dir,
    mcpServers: (member) => [servers.get(member)!.entry()],
    ...options,
    claudeOptions: (member) => {
      const claude = options.claudeOptions(member);
      for (const [{ hooks }] of Object.values(claude.settings.hooks)) for (const hook of hooks) hook.timeout = answerLimitS;
      return claude;
    },
  });
  t.after(() => {
    agent.close();
    gate.close();
    for (const mcp of servers.values()) void mcp.close();
    // The fake agent needs a moment to leave the folder.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const buddy: TeamBuddy = new TeamBuddy({ ...f.ports, agent });
  await buddy.start();
  buddy.click();
  const pass = passer(f);
  await pass(passMs);
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  /** The tools that ran. */
  const ran = (): string[] => lines().flatMap((line) => line.ran ?? []);
  /** What a 組員 read as the answer of a tool, or why a step did not run. */
  const told = (): string[] => lines().flatMap((line) => line.told ?? []);
  const said = (call = 0) => calls.started[call]!.said.flatMap(({ text }) => text || []);
  /** Real time, for the process of the fake Claude Code. */
  const until = async (done: () => boolean) => {
    for (let i = 0; !done(); i++) {
      assert.ok(i < 500, `it took too long: ${JSON.stringify({ ran: ran(), told: told(), said: said() })}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  /** The texts that a 組員 got. `how`: only these. */
  const got = (how: "session/prompt" | "_session/steering"): string[] => lines().flatMap((line) => (line.method === how ? [line.params.prompt[0].text] : []));
  return { f, buddy, agent, gate, jev, calls, cues, bubble, work, begun, logged, got, lines, ran, told, said, until, pass, callAgain: callAgain(calls, buddy, pass) };
}
