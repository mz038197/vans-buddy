// The 工具關卡 (ADR 0010): Claude Code asks it before each step (tool call), so a rule here does not depend on the model.
// The 夥伴核心 adds one more rule (ToolGateState.refuse): what the 組長 and the 組員 may do.
// A batch is what Claude Code sends in one message. The gate has three rules:
// - When a step of a batch did not work, the later steps of that batch do not run.
// - A step that uses the 畫面 waits for the 聽寫 of the teacher, and until its 組員 has the 畫面.
// - A step that plainly pays, sends, deletes or closes does not run without the 同意 of the teacher for that kind (ADR 0012).
import { switchForTool } from "./permissions";
import { Consents } from "./consent";
import { ElementNames } from "./element-names";
import { inPage, pageStepRefused, showsPage } from "./page-steps";
import type { Clock } from "./ports";
import type { ScreenTurn } from "./screen-turn";
import { seenActions, type StepInput } from "./step-check";
import type { ConfirmedAction } from "./teacher-question";
import { TEXT } from "./text";

export interface ToolGateState {
  /** A 指令 is at work, and the teacher did not stop it. `by`: the subagent that wants to do a step, or "". */
  working(by: string): boolean;
  dictating(): boolean;
  /** One more rule: why this step must not run, or null. The gate asks it one time for each step, before the step waits for the 畫面 or a place. `by`: the subagent, or "". `id`: the step. */
  refuse(tool: string, by: string, input: StepInput, id: string): string | null;
  /** A step that could run is over. */
  over(tool: string, by: string, ok: boolean, id: string, input: StepInput): void;
  /** true: the steps of `by` must not run yet. A text: this step must not run at all, and why. The gate asks it again while the step waits. */
  waits(by: string): boolean | string;
  /** Only one 組員 at a time uses the 畫面. */
  screen: ScreenTurn;
}

interface Step {
  readonly lane: Lane;
  readonly id: string;
  state: "open" | "done" | "failed";
  /** Claude Code asked for it. One that it refuses itself never asks. */
  known: boolean;
  /** The tool, from the time that Claude Code asked for it. */
  tool: string | null;
  /** What the subagent asked for, once the gate let the step run. */
  runs: { by: string; input: StepInput } | null;
  /** ToolGateState.refuse let it run. */
  permitted: boolean;
  /** Aborts when stop() came while the step could run. */
  readonly stop: AbortController;
  /** Claude Code waits for the answer. */
  asked: (StepRequest & { answer(blocked: string | null): void; limit?: unknown }) | null;
}
/** `by`: the subagent, as the hooks name it. */
interface StepRequest { tool: string; by: string; input: StepInput }
/** The steps of the batch that is at work now, in their order. Claude Code and each of its subagents have their own. */
type Lane = Step[];

/**
 * Claude Code asks for the steps in their order. So an earlier one that still did not ask after this time was lost, for
 * example because the message of Claude Code broke off and came again.
 */
const LOST_MS = 5000;
/** A step can wait long. The gate answers before the hook of Claude Code gives up (ANSWER_LIMIT_S), so both know the same. */
const WAIT_LIMIT_MS = 9 * 60_000;

/** These bring a window to the front, or work in the page that is there. They are outside the 權限開關 「操作畫面」. */
const FRONT_TOOLS = new Set([
  ...["adopt_tab", "open_file"].map((tool) => `mcp__vans__${tool}`),
  // They can open a new Chrome window.
  ...["tabs_context_mcp", "tabs_create_mcp"].map((tool) => `mcp__claude-in-chrome__${tool}`),
]);
export const usesScreen = (tool: string) => switchForTool(tool) === "desktop" || FRONT_TOOLS.has(tool) || showsPage(tool) || inPage(tool);
/** Only the 組長 reads the answer of the teacher, so no subagent can register a 同意. */
const REGISTER_CONSENT = "mcp__vans__register_consent";
/** ACP does not show these calls in time, or not at all (claude-agent-acp 0.113.0). So the gate can hear of one for the first time when it asks. */
const HIDDEN_TOOLS = new Set(["Agent", "SendMessage"]);

export class ToolGate {
  /** null: its batch is over, so a late event of it must not go into the next batch. */
  private readonly steps = new Map<string, Step | null>();
  /** By the name of the subagent. One lane can have two names, because ACP and the hooks name a subagent differently. */
  private readonly lanes = new Map<string, Lane>();

  private readonly names = new ElementNames();
  private readonly consents = new Consents();
  /** The subagents that were stopped. They stay so. */
  private readonly stopped = new Set<string>();

  /** `log` gets only the names of the tools and what the gate decided. */
  constructor(private readonly clock: Clock, private readonly state: ToolGateState, private readonly log?: (line: string) => void) {}

  /** Claude Code sent this step. Maybe it never asks for it, because it refuses the step itself. `by`: the subagent. */
  seen(id: string, by = ""): void {
    this.note(id, by);
  }

  /** May this step run? Answers with null for yes, or with the reason for Claude Code. The answer can take as long as a 聽寫 or an earlier step. */
  mayRun(id: string, tool: string, by = "", input: StepInput = {}): Promise<string | null> {
    return new Promise((answer) => {
      const step = this.note(id, by, HIDDEN_TOOLS.has(tool));
      if (step?.state !== "open") return answer(TEXT.stepTooLate);
      step.asked = { tool, by, input, answer };
      step.asked.limit = this.clock.setTimeout(() => {
        this.answer(step, TEXT.waitedTooLong);
        this.check();
      }, WAIT_LIMIT_MS);
      step.known = true;
      step.tool = tool;
      const maybeLost = step.lane.slice(0, step.lane.indexOf(step)).filter((s) => s.state === "open" && !s.known);
      if (maybeLost.length) this.clock.setTimeout(() => maybeLost.forEach((s) => s.known || this.ended(s.id, false)), LOST_MS);
      this.check();
    });
  }

  /** A step gave a result. The gate reads the names of the elements in it. */
  learn(tool: string, by = "", input: StepInput = {}, response?: unknown): void {
    this.names.learn(by, tool, input, response);
  }

  /** The teacher agreed: `agent` may do these kinds of steps, until dropConsent() or turnOver(). `agent`: as the hooks name it. */
  registerConsent(agent: string, actions: readonly ConfirmedAction[]): void {
    this.consents.register(agent, actions);
  }

  /** The work of `agent` is done or stopped, or the teacher is asked again. Returns if it had a 同意. */
  dropConsent(agent: string): boolean {
    return this.consents.drop(agent);
  }

  /**
   * `agent` was stopped: no later step of it runs, its 同意 is gone, and the 夥伴 tool that it uses now gets the cancellation.
   * Claude Code does not tell that tool (VC-648). Returns the tools of the steps that were at work.
   */
  stop(agent: string): string[] {
    this.stopped.add(agent);
    this.dropConsent(agent);
    const tools: string[] = [];
    for (const step of this.steps.values()) {
      if (step?.asked?.by === agent) this.answer(step, TEXT.stepsStopped);
      else if (step?.state === "open" && step.runs?.by === agent && step.tool) {
        tools.push(step.tool);
        step.stop.abort();
      }
    }
    return tools;
  }

  /** For the tool of step `id`: aborts when its subagent is stopped. */
  stopSignal(id: string): AbortSignal | undefined {
    return this.steps.get(id)?.stop.signal;
  }

  /** A step is over. `ok` false: it did not work, or it did not run at all. */
  ended(id: string, ok: boolean): void {
    const step = this.steps.get(id);
    if (step?.state !== "open") return;
    step.state = ok ? "done" : "failed";
    // Claude Code did not wait for the answer.
    if (step.asked) this.answer(step, TEXT.stepTooLate);
    this.leaveScreen(step, ok);
    if (step.runs && step.tool) this.state.over(step.tool, step.runs.by, ok, id, step.runs.input);
    this.check();
  }

  /** All steps of a batch are over. `ids`: these too, when nothing told of them yet. */
  batchOver(ids: string[], by = ""): void {
    const lane = this.lanes.get(by) ?? [];
    for (const step of lane.splice(0)) {
      this.steps.set(step.id, null);
      if (step.asked) this.answer(step, TEXT.stepTooLate);
      if (step.state === "open") this.leaveScreen(step, false);
    }
    for (const id of ids) this.steps.set(id, null);
    this.state.screen.batchOver(by);
  }

  /** The turn of Claude Code is over, or it must stop. No step that waits runs any more. */
  turnOver(): void {
    for (const step of this.steps.values()) if (step?.asked) this.answer(step, TEXT.stepsStopped);
    this.steps.clear();
    this.lanes.clear();
    this.consents.clear();
    this.state.screen.release("");
  }

  /** Something changed: answer each step that does not have to wait any more. */
  check(): void {
    let again: boolean;
    do {
      again = false;
      for (const step of [...this.steps.values()]) {
        if (!step?.asked) continue;
        const blocked = this.decide(step, step.asked);
        if (blocked === "wait") continue;
        this.answer(step, blocked);
        // It does not use the 畫面, so maybe one that waited behind it can.
        again ||= blocked !== null;
      }
    } while (again);
  }

  /** A step that ran with the 畫面 is over. */
  private leaveScreen({ id, tool, runs }: Step, ok: boolean) {
    if (!runs || !tool || !usesScreen(tool)) return;
    this.state.screen.over(runs.by, id, tool, ok);
    // The 組長 only opens a file with it, and nothing tells the end of its work as for a 組員.
    if (runs.by === "") this.state.screen.release("");
  }

  private decide(step: Step, request: StepRequest): "wait" | string | null {
    if (!this.state.working(request.by) || this.stopped.has(request.by)) return TEXT.stepsStopped;
    const before = step.lane.slice(0, step.lane.indexOf(step));
    if (before.some(({ state }) => state === "failed")) return TEXT.earlierStepFailed;
    if (before.some(({ state }) => state === "open")) return "wait";
    const { screen } = this.state;
    const onScreen = usesScreen(request.tool);
    // All earlier results are here. A step can still wait after this, and the 同意 can go in that time. So this comes again each time.
    const { blocked, result } = this.permit(step, request);
    if (blocked === null) {
      const waits = this.state.waits(request.by);
      if (typeof waits === "string") return waits;
      if (waits || (onScreen && this.state.dictating())) return "wait";
      const turn = onScreen ? screen.ask(request.by, request.tool) : null;
      if (turn !== null) return turn;
      if (onScreen) screen.begins(request.by, step.id);
    }
    this.log?.(`gate ${request.tool}: ${result}`);
    return blocked;
  }

  /** `blocked` null: the step may run. Else the reason for Claude Code. `result`: for the log. */
  private permit(step: Step, { tool, by, input }: StepRequest): { blocked: string | null; result: string } {
    const refused = step.permitted ? null : this.state.refuse(tool, by, input, step.id);
    if (refused !== null) return { blocked: refused, result: "refused" };
    step.permitted = true;
    if (tool === REGISTER_CONSENT && by !== "") return { blocked: TEXT.onlyLeaderRegisters, result: "not the leader" };
    const name = this.names.of(by, tool, input);
    const notAllowed = pageStepRefused(tool, input, name);
    if (notAllowed !== null) return { blocked: notAllowed, result: "not in a page" };
    const actions = seenActions(tool, input, name);
    const missing = this.consents.missing(by, actions);
    if (missing.length) return { blocked: TEXT.needsConsent(missing), result: "no consent" };
    return { blocked: null, result: actions.length ? "consent" : "runs" };
  }

  private answer(step: Step, blocked: string | null) {
    const { asked } = step;
    step.asked = null;
    this.clock.clearTimeout(asked?.limit);
    if (blocked !== null && asked && usesScreen(asked.tool)) this.state.screen.leaves(asked.by);
    if (blocked !== null) step.state = "failed";
    else if (asked) step.runs = { by: asked.by, input: asked.input };
    asked?.answer(blocked);
  }

  /** `hidden`: a new step of this kind goes before those that did not ask yet. Claude Code asks in the order of the batch, so they come after it (VC-660). */
  private note(id: string, by: string, hidden = false): Step | null {
    const known = this.steps.get(id);
    if (known) this.lanes.set(by, known.lane);
    if (known !== undefined) return known;
    const lane = this.lanes.get(by) ?? [];
    this.lanes.set(by, lane);
    const step: Step = { id, lane, state: "open", known: false, tool: null, runs: null, permitted: false, stop: new AbortController(), asked: null };
    const next = hidden ? lane.findIndex((s) => s.state === "open" && !s.known) : -1;
    lane.splice(next < 0 ? lane.length : next, 0, step);
    this.steps.set(id, step);
    return step;
  }
}
