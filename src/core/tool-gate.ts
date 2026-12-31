// The 工具關卡 (ADR 0010): Claude Code asks it before each step (tool call), so a rule here does not depend on the model.
// The 夥伴核心 adds one more rule (ToolGateState.refuse): what a 組員 may do.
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
  /** This 組員 has something to do. */
  working(by: string): boolean;
  dictating(): boolean;
  /** One more rule: why this step must not run, or null. The gate asks it one time for each step, before the step waits for the 畫面. `by`: the 組員. */
  refuse(tool: string, by: string, input: StepInput): string | null;
  /** A step of `by` starts to run. */
  begins(by: string): void;
  /** A step that could run is over. */
  over(tool: string, by: string, ok: boolean): void;
  /** true: this step of `by` must not run yet. A text: it must not run at all, and why. `agreed`: it needs a 同意, and has it. The gate asks it again while the step waits. */
  waits(by: string, tool: string, agreed: boolean): boolean | string;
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
  /** The 組員 that does it, once the gate let the step run. */
  runs: { by: string } | null;
  /** ToolGateState.refuse let it run. */
  permitted: boolean;
  /** Aborts when stop() came while the step could run. */
  readonly stop: AbortController;
  /** Claude Code waits for the answer. */
  asked: (StepRequest & { answer(blocked: string | null): void; limit?: unknown }) | null;
}
/** `by`: the 組員. */
interface StepRequest { tool: string; by: string; input: StepInput }
/** The steps of the batch that is at work now, in their order. Each 組員 has its own, and so has a helper that a skill of a 組員 starts. */
type Lane = Step[];

/**
 * Claude Code asks for the steps in their order. So an earlier one that still did not ask after this time was lost, for
 * example because the message of Claude Code broke off and came again.
 */
const LOST_MS = 5000;
/** A step can wait long. The gate answers before the hook of Claude Code gives up (ANSWER_LIMIT_S), so both know the same. */
const WAIT_LIMIT_MS = 9 * 60_000;
/** The result for a step that needs a 同意 and has it. */
const AGREED = "consent";

/** open_file and the page tools are outside the 權限開關 「操作畫面」, but they bring a window to the front or work in it. */
export const usesScreen = (tool: string) => switchForTool(tool) === "desktop" || tool === "mcp__vans__open_file" || showsPage(tool) || inPage(tool);
export class ToolGate {
  /** null: its batch is over, so a late event of it must not go into the next batch. */
  private readonly steps = new Map<string, Step | null>();
  /** By 組員, or by the helper of a 組員. */
  private readonly lanes = new Map<string, Lane>();

  private readonly names = new ElementNames();
  private readonly consents = new Consents();
  /** These 組員 were stopped, and their turn is not over yet. */
  private readonly stopped = new Set<string>();

  /** `log` gets only the names of the tools and what the gate decided. */
  constructor(private readonly clock: Clock, private readonly state: ToolGateState, private readonly log?: (line: string) => void) {}

  /** Claude Code sent this step. Maybe it never asks for it, because it refuses the step itself. `by`: the 組員. */
  seen(id: string, by: string): void {
    this.note(id, by);
  }

  /**
   * May this step run? Answers with null for yes, or with the reason for Claude Code. The answer can take as long as a 聽寫 or an earlier step.
   * `helper`: a skill of the 組員 `by` started this one. It has its own batches, and the same 同意 and 畫面.
   */
  mayRun(id: string, tool: string, by: string, input: StepInput = {}, helper?: string): Promise<string | null> {
    return new Promise((answer) => {
      const step = this.note(id, laneOf(by, helper));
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
  learn(tool: string, by: string, response?: unknown): void {
    this.names.learn(by, tool, response);
  }

  /** The teacher agreed: this 組員 may do these kinds of steps, until dropConsent() or the end of its turn. */
  registerConsent(by: string, actions: readonly ConfirmedAction[]): void {
    this.consents.register(by, actions);
  }

  /** The teacher is asked again. Without `by`, the 同意 of all is gone. */
  dropConsent(by?: string): void {
    if (by === undefined) this.consents.clear();
    else this.consents.drop(by);
  }

  /** A step of this 組員 is on its way, waits or runs. */
  busy(by: string): boolean {
    return [...this.lanes].some(([name, lane]) => isLaneOf(name, by) && lane.some(({ state }) => state === "open"));
  }

  /** The tools of the steps of this 組員 that run now. A step that waits or was refused does not count. */
  running(by: string): string[] {
    return [...this.lanes].flatMap(([name, lane]) => (isLaneOf(name, by) ? lane.flatMap(({ state, runs, tool }) => (state === "open" && runs && tool ? [tool] : [])) : []));
  }

  /**
   * This 組員 was stopped: no later step of it runs until its turn is over, its 同意 is gone, and the 夥伴 tool that it uses now gets the
   * cancellation. Claude Code does not tell that tool (VC-648).
   */
  stop(by: string): void {
    this.stopped.add(by);
    this.dropConsent(by);
    for (const step of this.steps.values()) {
      if (step?.asked?.by === by) this.answer(step, TEXT.stepsStopped);
      else if (step?.state === "open" && step.runs?.by === by) step.stop.abort();
    }
  }

  /** For the tool of step `id`: aborts when its 組員 is stopped. A call that comes after its step is over is stopped already. */
  stopSignal(id: string): AbortSignal | undefined {
    const step = this.steps.get(id);
    return step === null ? AbortSignal.abort() : step?.stop.signal;
  }

  /** A step is over. `ok` false: it did not work, or it did not run at all. */
  ended(id: string, ok: boolean): void {
    const step = this.steps.get(id);
    if (step?.state !== "open") return;
    step.state = ok ? "done" : "failed";
    // Claude Code did not wait for the answer.
    if (step.asked) this.answer(step, TEXT.stepTooLate);
    this.leaveScreen(step, ok);
    if (step.runs && step.tool) this.state.over(step.tool, step.runs.by, ok);
    this.check();
  }

  /** All steps of a batch are over. `ids`: these too, when nothing told of them yet. */
  batchOver(ids: string[], by: string, helper?: string): void {
    // It comes late, from a turn that is over. The steps that are there now are of the next one.
    if (ids.length && ids.every((id) => this.steps.get(id) === null)) return;
    const lane = this.lanes.get(laneOf(by, helper)) ?? [];
    for (const step of lane.splice(0)) {
      this.steps.set(step.id, null);
      if (step.asked) this.answer(step, TEXT.stepTooLate);
      if (step.state === "open") this.leaveScreen(step, false);
    }
    for (const id of ids) this.steps.set(id, null);
    this.state.screen.batchOver(by);
  }

  /** The turn of this 組員 is over. Nothing of it waits any more, and it can take the next thing, also after stop(). */
  turnOver(by: string): void {
    const stopped = this.stopped.delete(by);
    for (const [name, lane] of this.lanes) {
      if (!isLaneOf(name, by)) continue;
      this.lanes.delete(name);
      for (const step of lane) {
        // A late event of it must not go into the next turn.
        this.steps.set(step.id, null);
        if (step.asked) this.answer(step, TEXT.stepsStopped);
        step.stop.abort();
      }
    }
    this.dropConsent(by);
    this.state.screen.release(by, stopped);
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
        // Maybe one behind it can use the 畫面 now, or one that waited until this 組員 read its words.
        again = true;
      }
    } while (again);
  }

  /** A step that ran with the 畫面 is over. */
  private leaveScreen({ id, tool, runs }: Step, ok: boolean) {
    if (!runs || !tool || !usesScreen(tool)) return;
    this.state.screen.over(runs.by, id, tool, ok);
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
      const waits = this.state.waits(request.by, request.tool, result === AGREED);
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
    const refused = step.permitted ? null : this.state.refuse(tool, by, input);
    if (refused !== null) return { blocked: refused, result: "refused" };
    step.permitted = true;
    const name = this.names.of(by, tool, input);
    const notAllowed = pageStepRefused(tool, input, name);
    if (notAllowed !== null) return { blocked: notAllowed, result: "not in a page" };
    const actions = seenActions(tool, input, name);
    const missing = this.consents.missing(by, actions);
    if (missing.length) return { blocked: TEXT.needsConsent(missing), result: "no consent" };
    return { blocked: null, result: actions.length ? AGREED : "runs" };
  }

  private answer(step: Step, blocked: string | null) {
    const { asked } = step;
    step.asked = null;
    this.clock.clearTimeout(asked?.limit);
    if (blocked !== null && asked && usesScreen(asked.tool)) this.state.screen.leaves(asked.by);
    if (blocked !== null) step.state = "failed";
    else if (asked) step.runs = { by: asked.by };
    asked?.answer(blocked);
    if (blocked === null && asked) this.state.begins(asked.by);
  }

  private note(id: string, name: string): Step | null {
    const known = this.steps.get(id);
    if (known !== undefined) return known;
    const lane = this.lanes.get(name) ?? [];
    this.lanes.set(name, lane);
    const step: Step = { id, lane, state: "open", known: false, tool: null, runs: null, permitted: false, stop: new AbortController(), asked: null };
    lane.push(step);
    this.steps.set(id, step);
    return step;
  }
}

const laneOf = (by: string, helper?: string) => (helper === undefined ? by : `${by}/${helper}`);
const isLaneOf = (name: string, by: string) => name === by || name.startsWith(`${by}/`);
