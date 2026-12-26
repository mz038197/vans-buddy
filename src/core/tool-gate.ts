// The 工具關卡 of the 新版 (ADR 0010): Claude Code asks it before each step (tool call), so a rule here does not depend on the model.
// A batch is what Claude Code sends in one message. The gate has four rules:
// - When a step of a batch did not work, the later steps of that batch do not run.
// - When a step of a batch asks the teacher (ask_teacher), the later steps of that batch do not run. Claude Code reads the answer, then calls them again if they are still needed.
// - A step that uses the 畫面 waits for the 聽寫 of the teacher.
// - A step that pays, sends, deletes or closes unsaved content does not run without the 同意 of the teacher (ADR 0012). The same when nobody can tell.
import { switchForTool } from "./permissions";
import { Consents, type Consent } from "./consent";
import { ElementNames } from "./element-names";
import type { Clock, StepJudge } from "./ports";
import { checkStep, doneStep, effectOf, fitsComparison, stepFacts, type StepInput } from "./step-check";
import type { ConfirmedStep } from "./teacher-question";
import { TEXT } from "./text";

export interface ToolGateState {
  /** A 指令 is at work, and the teacher did not stop it. */
  working(): boolean;
  dictating(): boolean;
}

interface Step {
  readonly lane: Lane;
  readonly id: string;
  state: "open" | "done" | "failed";
  /** Claude Code asked for it. One that it refuses itself never asks. */
  known: boolean;
  /** The tool, from the time that Claude Code asked for it. */
  tool: string | null;
  /** Claude Code waits for the answer. */
  asked: (StepRequest & { answer(blocked: string | null): void }) | null;
  /** May it run without a 同意, or with one? "wait": nobody knows yet. undefined: its turn did not come yet. */
  permit?: "wait" | string | null;
}
/** `by`: the subagent, as the hooks name it. `replacesFile`: see StepFacts. */
interface StepRequest { tool: string; by: string; input: StepInput; replacesFile: boolean }
/** The steps of the batch that is at work now, in their order. Claude Code and each of its subagents have their own. */
type Lane = Step[];

/**
 * Claude Code asks for the steps in their order. So an earlier one that still did not ask after this time was lost, for
 * example because the message of Claude Code broke off and came again.
 */
const LOST_MS = 5000;
/** The longest wait for the small model. After it, the step counts as dangerous. */
export const STEP_JUDGE_LIMIT_MS = 8000;

/** These bring a window to the front. They are outside the 權限開關 「操作畫面」. */
const FRONT_TOOLS = new Set([
  ...["show_buddy_tab", "adopt_tab", "open_url", "web_search", "open_file"].map((tool) => `mcp__vans__${tool}`),
  // They can open a new Chrome window.
  ...["tabs_context_mcp", "tabs_create_mcp"].map((tool) => `mcp__claude-in-chrome__${tool}`),
]);
const usesScreen = (tool: string) => switchForTool(tool) === "desktop" || FRONT_TOOLS.has(tool);
/** Such a step can choose something in a window, also when the teacher agreed to it. A command can work in a window too. Another tool, for example one that sends a message, has all of it in its input. */
const worksInWindow = (tool: string) => /^(?:mcp__(?:agent-desktop|claude-in-chrome)__|(?:Bash|PowerShell|Monitor)$)/.test(tool);
/** A 確認點 or a 反問. The answer of the teacher can change the later steps of the batch. */
const ASK_TEACHER = "mcp__vans__ask_teacher";

export class ToolGate {
  /** null: its batch is over, so a late event of it must not go into the next batch. */
  private readonly steps = new Map<string, Step | null>();
  /** By the name of the subagent. One lane can have two names, because ACP and the hooks name a subagent differently. */
  private readonly lanes = new Map<string, Lane>();

  private readonly names = new ElementNames();
  private readonly consents: Consents;

  /** `log` gets only the names of the tools and what the gate decided. */
  constructor(private readonly clock: Clock, private readonly state: ToolGateState, private readonly judge: StepJudge, private readonly log?: (line: string) => void) {
    this.consents = new Consents(clock);
  }

  /** Claude Code sent this step. Maybe it never asks for it, because it refuses the step itself. `by`: the subagent. */
  seen(id: string, by = ""): void {
    this.note(id, by);
  }

  /** May this step run? Answers with null for yes, or with the reason for Claude Code. The answer can take as long as a 聽寫 or an earlier step. */
  mayRun(id: string, tool: string, by = "", input: StepInput = {}, replacesFile = false): Promise<string | null> {
    return new Promise((answer) => {
      const step = this.note(id, by);
      if (step?.state !== "open") return answer(TEXT.stepTooLate);
      step.asked = { tool, by, input, replacesFile, answer };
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

  /** The teacher agreed to this in a 確認點 of `by`. */
  agreed(by: string, question: string, step: ConfirmedStep): void {
    this.consents.add(by, { ...step, question });
  }

  /** A step is over. `ok` false: it did not work, or it did not run at all. */
  ended(id: string, ok: boolean): void {
    const step = this.steps.get(id);
    if (step?.state !== "open") return;
    step.state = ok ? "done" : "failed";
    // Claude Code did not wait for the answer.
    if (step.asked) this.answer(step, TEXT.stepTooLate);
    this.check();
  }

  /** All steps of a batch are over. `ids`: these too, when nothing told of them yet. */
  batchOver(ids: string[], by = ""): void {
    const lane = this.lanes.get(by) ?? [];
    for (const step of lane.splice(0)) {
      this.steps.set(step.id, null);
      if (step.asked) this.answer(step, TEXT.stepTooLate);
    }
    for (const id of ids) this.steps.set(id, null);
  }

  /** The turn of Claude Code is over, or it must stop. No step that waits runs any more. */
  turnOver(): void {
    for (const step of this.steps.values()) if (step?.asked) this.answer(step, TEXT.stepsStopped);
    this.steps.clear();
    this.lanes.clear();
    this.consents.clear();
  }

  /** Something changed: answer each step that does not have to wait any more. */
  check(): void {
    for (const step of [...this.steps.values()]) {
      if (!step?.asked) continue;
      const blocked = this.decide(step, step.asked.tool);
      if (blocked !== "wait") this.answer(step, blocked);
    }
  }

  private decide(step: Step, tool: string): "wait" | string | null {
    if (!this.state.working()) return TEXT.stepsStopped;
    const before = step.lane.slice(0, step.lane.indexOf(step));
    if (before.some(({ state }) => state === "failed")) return TEXT.earlierStepFailed;
    // At once, also while the teacher did not answer yet.
    if (before.some((s) => s.tool === ASK_TEACHER)) return TEXT.afterAskTeacher;
    if (before.some(({ state }) => state === "open")) return "wait";
    if (usesScreen(tool) && this.state.dictating()) return "wait";
    if (step.permit === undefined) {
      step.permit = "wait";
      // Its turn came, so all earlier results are here.
      void this.permit(step, step.asked!).catch(() => TEXT.needsConsent).then((permit) => {
        step.permit = permit;
        this.check();
      });
    }
    return step.permit;
  }

  /** null: the step may run. Else the reason for Claude Code. */
  private async permit(step: Step, request: StepRequest): Promise<string | null> {
    const { tool, by, input } = request;
    const element = this.names.of(by, tool, input);
    const check = checkStep(tool, input, element?.name);
    const log = (result: string) => this.log?.(`gate ${tool}: ${result}`);
    const lastWindow = element?.window === undefined ? this.names.lastWindow(by, tool, input) : undefined;
    const place = { element: element && element.label, window: element?.window, ...(lastWindow !== undefined && { lastWindow }) };
    /** The step runs. `used`: the 同意 for it. */
    const runs = (used?: Consent) => {
      const effect = effectOf(tool, input);
      if (effect !== "looks") this.consents.did(by, doneStep(tool, input, place), { changes: effect === "changes", name: element?.name, used, onlyActs: (check.kind === "dangerous" && check.action !== undefined) || !worksInWindow(tool) });
      return null;
    };
    if (check.kind === "safe") {
      log("safe");
      return runs();
    }
    const facts = stepFacts(tool, input, { ...place, ...(request.replacesFile && { replacesFile: true }) });
    let why = "dangerous";
    if (check.kind === "unclear") {
      const verdict = facts ? await this.inTime(() => this.judge.judge(facts)) : "too long";
      if (verdict === "safe") {
        log("judge says safe");
        return runs();
      }
      why = verdict === "dangerous" || verdict === "unclear" ? `judge says ${verdict}` : verdict === "too long" ? "too long to judge" : "judge failed";
    }
    const used = await this.consents.use(by, { tool, input, action: check.kind === "dangerous" ? check.action : undefined }, {
      covered: async (agreed, { stoppedBefore, since }) => {
        if (!facts || !fitsComparison(since)) return [];
        return (await this.inTime(() => this.judge.covered(agreed, { ...facts, ...(stoppedBefore && { stoppedBefore }), ...(since.length && { sinceConsent: [...since] }) }))) ?? [];
      },
      stillAsked: () => step.asked !== null && this.state.working(),
    });
    log(`${why}, ${used ? "consent" : "no consent"}`);
    if (used) return runs(used);
    return facts ? TEXT.needsConsent : TEXT.stepTooLong;
  }

  /** The answer of the small model, or null when it failed or was too slow. */
  private async inTime<T>(ask: () => Promise<T>): Promise<T | null> {
    let timer: unknown;
    try {
      const limit = new Promise<null>((resolve) => (timer = this.clock.setTimeout(() => resolve(null), STEP_JUDGE_LIMIT_MS)));
      return await Promise.race([ask(), limit]);
    } catch {
      return null;
    } finally {
      this.clock.clearTimeout(timer);
    }
  }

  private answer(step: Step, blocked: string | null) {
    const { asked } = step;
    step.asked = null;
    if (blocked !== null) step.state = "failed";
    asked?.answer(blocked);
  }

  private note(id: string, by: string): Step | null {
    const known = this.steps.get(id);
    if (known) this.lanes.set(by, known.lane);
    if (known !== undefined) return known;
    const lane = this.lanes.get(by) ?? [];
    this.lanes.set(by, lane);
    const step: Step = { id, lane, state: "open", known: false, tool: null, asked: null };
    lane.push(step);
    this.steps.set(id, step);
    return step;
  }
}
