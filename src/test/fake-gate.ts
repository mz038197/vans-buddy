// One 組員 at work, with the fake ACP agent behind it: real ACP and the real HTTP hooks of the 工具關卡. For the tests of the gate around its steps.
import type { TestContext } from "node:test";
import { ScreenTurn } from "../core/screen-turn";
import type { ConfirmedAction } from "../core/teacher-question";
import { ToolGate, type ToolGateState } from "../core/tool-gate";
import { delegation, teacherSays } from "./fake-call";
import type { FakeStep } from "./fake-acp-agent";
import { atWork as teamAtWork } from "./fake-team";
import { FakeClock } from "./fakes";

interface GateWork {
  answerLimitS?: number;
  gateGone?: boolean;
  saysStop?: boolean;
  /** The kinds that this 組員 has a 同意 for. */
  consent?: ConfirmedAction[];
}

/** The teacher gives one 指令, and m1 does `batches` for it. */
export async function atWork(t: TestContext, batches: FakeStep[][], { answerLimitS, gateGone = false, saysStop = false, consent }: GateWork = {}) {
  const script = [...teacherSays(500, ["幫我報名"]), ...delegation(1500, "a"), ...(saysStop ? teacherSays(4000, ["停"]) : [])];
  const w = await teamAtWork(t, { m1: [batches] }, script, { answerLimitS, passMs: 0 });
  if (gateGone) w.gate.close();
  if (consent) w.buddy.toolGate.registerConsent("m1", consent);
  return { ...w.f, ...w, /** The turn of the 組員 is over. */ over: () => w.until(() => w.lines().some((line) => line.promptOver)), /** The 指令 starts. */ go: () => w.pass(5200) };
}
/** Long enough for a step that nothing holds back. */
export const aMoment = () => new Promise((resolve) => setTimeout(resolve, 150));

/** A gate whose 夥伴核心 has no more rules, unless the test gives one. */
export const plainGate = (state: Partial<ToolGateState> = {}, clock = new FakeClock()) =>
  new ToolGate(clock, { working: () => true, dictating: () => false, refuse: () => null, begins: () => {}, over: () => {}, waits: () => false, screen: new ScreenTurn(clock, () => {}), ...state });
