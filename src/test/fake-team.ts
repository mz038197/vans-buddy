// A TeamBuddy in a 通話, for the tests of the 組長 and its 組員 (ADR 0012).
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CallBuddyPorts, Cue } from "../core/ports";
import { TeamBuddy } from "../core/team-buddy";
import { AcpAgent } from "../main/acp";
import { z } from "zod";
import { defineTool, startBuddyMcp } from "../main/buddy-mcp";
import { permissionAsk } from "../main/permission-settings";
import { answerPermissionTool, registerConsentTool, sayTool, stopMemberTool } from "../main/teacher-tools";
import { ToolGateHook } from "../main/tool-gate-hook";
import type { FakeStep, LeadScript } from "./fake-acp-agent";
import { delegation, type FakeCalls, makeCallFakes, sound, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, flush } from "./fakes";

export const say = (kind: string, text: string, about = 1): FakeStep => ({ tool: "mcp__vans__say", input: { kind, text, about } });
/** A question of the 組長. `thing`: its name for what the question is about. `read`: the newest message that it read. */
export const ask = (thing: string, text: string, about = 1, read = about): FakeStep => ({ tool: "mcp__vans__say", input: { kind: "question", text, about, thing, read } });
export const register = (member: string, ...actions: string[]): FakeStep => ({ tool: "mcp__vans__register_consent", input: { member, actions } });
export const permit = (request: number, agree: boolean): FakeStep => ({ tool: "mcp__vans__answer_permission", input: { request, agree } });
export const start = (member: string, ...inside: FakeStep[][]): FakeStep => ({ tool: "Agent", member, inside });
/** The same, with the name of the thing that the 組員 does. */
export const startThing = (description: string, member: string, ...inside: FakeStep[][]): FakeStep => ({ ...start(member, ...inside), input: { description } });
/** The 組長 gives a message to a 組員 that it knows. */
export const tell = (member: string, ...inside: FakeStep[][]): FakeStep => ({ tool: "SendMessage", member, inside, input: { to: member } });
export const stopMember = (member: string): FakeStep => ({ tool: "mcp__vans__stop_member", input: { member } });
/** A 夥伴 tool that works for `ms`. */
export const LONG = "mcp__vans__long_work";
export const longWork = (name: string, ms = 400): FakeStep => ({ tool: LONG, input: { name, ms } });
export const OPEN = "mcp__vans__open_file";
export const DELETE: FakeStep = { tool: "Bash", input: { command: "rm 舊名單.txt" } };
export const ONE_THING = [...teacherSays(500, ["幫我打開講義"]), ...delegation(2600, "a")];

/** The 前台 makes a short sound now and then, so the 20 秒 rule does not end the 通話 before `untilMs`. */
export const staysOn = (untilMs: number): TimedEvent[] => Array.from({ length: Math.ceil(untilMs / 15_000) }, (_, i) => sound("front", i * 15_000 + 10_000, i * 15_000 + 10_100)).flat();

/** All that the 夥伴 has around it, without Claude Code. `script`: the 通話. */
function teamFakes(script: TimedEvent[]) {
  const f = makeCallFakes({ transcript: "今天交作業", call: { script } });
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

/** With a fake Claude Code: the real ACP client, 工具關卡 hooks and 夥伴 MCP are between them. `script`: the 通話, in the time of the fake clock. The first 8 seconds pass at once. */
export async function atWork(t: TestContext, lead: LeadScript, script: TimedEvent[] = ONE_THING) {
  const dir = mkdtempSync(path.join(tmpdir(), "leader-work-"));
  const log = path.join(dir, "sent.jsonl");
  const f = teamFakes(script);
  const { clock, calls, cues, bubble } = f;
  const gate = new ToolGateHook(() => buddy.toolGate);
  await gate.start();
  /** What the fake work did: all of it, or only until its stop. */
  const work = { done: [] as string[], stopped: [] as string[] };
  const started: string[] = [];
  const longTool = defineTool({
    name: "long_work",
    description: "Fake work that takes some time",
    inputSchema: { name: z.string(), ms: z.number() },
    run: async ({ name, ms }, { stopped }) => {
      started.push(name);
      for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) {
        if (!stopped?.aborted) continue;
        work.stopped.push(name);
        throw new Error("stopped");
      }
      work.done.push(name);
      return "ok";
    },
  });
  const mcp = await startBuddyMcp([sayTool(() => buddy), registerConsentTool(() => buddy.toolGate), answerPermissionTool(() => buddy), stopMemberTool(() => buddy), longTool], (call) => buddy.toolGate.stopSignal(call));
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_LOG: log, FAKE_ACP_LEAD: JSON.stringify(lead) },
    cwd: dir,
    mcpServers: () => [mcp.entry()],
    ...gate.agentOptions,
    onPermission: (req, signal) => buddy.permissionRequest({ ...permissionAsk(req), signal }, req.sessionId),
    onMember: (member, working, stopped) => buddy.memberChanged(member, working, stopped),
    onMemberStep: (member, title) => buddy.memberStep(member, title),
  });
  t.after(() => {
    agent.close();
    gate.close();
    void mcp.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const buddy: TeamBuddy = new TeamBuddy({ ...f.ports, agent });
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
  /** The texts that the 組長 got as a prompt. */
  const prompts = (): string[] => lines().flatMap((line) => (line.method === "session/prompt" ? [line.params.prompt[0].text] : []));
  return { f, buddy, calls, cues, bubble, work, started, prompts, lines, ran, told, said, until, order, pass, callAgain: callAgain(calls, buddy, pass) };
}

/** The teacher starts the next 通話, and `script` happens in it. It is connected when this resolves. */
const callAgain = (calls: FakeCalls, buddy: TeamBuddy, pass: (ms: number) => Promise<void>) => async (script: TimedEvent[] = []) => {
  calls.plan = { script };
  buddy.click();
  await pass(1700);
  return calls.started.at(-1)!;
};

/** Only the words, without Claude Code. `lead`: what the 組長 does when it gets message `n`. */
export async function inCall(script: TimedEvent[], lead: (n: number, buddy: TeamBuddy) => void = () => {}) {
  const f = teamFakes(script);
  const { clock, calls, cues, bubble } = f;
  let n = 0;
  const fake = new FakeAgent(() => (lead(++n, buddy), "組長寫的文字"));
  const prompt = fake.prompt.bind(fake);
  /** While it is there, the turn of each new prompt goes on. */
  let turn: { over: Promise<void>; end(): void } | null = null;
  const agent = Object.assign(fake, {
    prompt: async (...args: Parameters<typeof prompt>) => {
      const { over } = turn ?? {};
      const answer = await prompt(...args);
      await over;
      return answer;
    },
    hold: () => {
      let end = () => {};
      const over = new Promise<void>((resolve) => (end = resolve));
      turn = { over, end };
    },
    release: () => {
      turn?.end();
      turn = null;
    },
    /** The 組員 that the 夥伴 stopped. */
    stopped: [] as string[],
    stopMember: (member: string) => void agent.stopped.push(member),
  });
  const buddy: TeamBuddy = new TeamBuddy({ ...f.ports, agent });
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
  return { f, buddy, agent, calls, cues, bubble, clock, to, callAgain: callAgain(calls, buddy, pass), pass: (ms = 0) => (ms ? pass(ms) : flush()), said: () => calls.started[0].said };
}
