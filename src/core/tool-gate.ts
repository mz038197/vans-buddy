// The 工具關卡 of the 新版 (ADR 0010): Claude Code asks it before each step (tool call), so a rule here does not depend on the model.
// A batch is what Claude Code sends in one message. The gate has three rules:
// - When a step of a batch did not work, the later steps of that batch do not run.
// - When a step of a batch asks the teacher (ask_teacher), the later steps of that batch do not run. Claude Code reads the answer, then calls them again if they are still needed.
// - A step that uses the 畫面 waits for the 聽寫 of the teacher.
import { switchForTool } from "./permissions";
import type { Clock } from "./ports";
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
  asked: { tool: string; answer(blocked: string | null): void } | null;
}
/** The steps of the batch that is at work now, in their order. Claude Code and each of its subagents have their own. */
type Lane = Step[];

/**
 * Claude Code asks for the steps in their order. So an earlier one that still did not ask after this time was lost, for
 * example because the message of Claude Code broke off and came again.
 */
const LOST_MS = 5000;

/** These bring a window to the front. They are outside the 權限開關 「操作畫面」. */
const FRONT_TOOLS = new Set([
  ...["show_buddy_tab", "adopt_tab", "open_url", "web_search", "open_file"].map((tool) => `mcp__vans__${tool}`),
  // They can open a new Chrome window.
  ...["tabs_context_mcp", "tabs_create_mcp"].map((tool) => `mcp__claude-in-chrome__${tool}`),
]);
const usesScreen = (tool: string) => switchForTool(tool) === "desktop" || FRONT_TOOLS.has(tool);
/** A 確認點 or a 反問. The answer of the teacher can change the later steps of the batch. */
const ASK_TEACHER = "mcp__vans__ask_teacher";

export class ToolGate {
  /** null: its batch is over, so a late event of it must not go into the next batch. */
  private readonly steps = new Map<string, Step | null>();
  /** By the name of the subagent. One lane can have two names, because ACP and the hooks name a subagent differently. */
  private readonly lanes = new Map<string, Lane>();

  constructor(private readonly clock: Clock, private readonly state: ToolGateState) {}

  /** Claude Code sent this step. Maybe it never asks for it, because it refuses the step itself. `by`: the subagent. */
  seen(id: string, by = ""): void {
    this.note(id, by);
  }

  /** May this step run? Answers with null for yes, or with the reason for Claude Code. The answer can take as long as a 聽寫 or an earlier step. */
  mayRun(id: string, tool: string, by = ""): Promise<string | null> {
    return new Promise((answer) => {
      const step = this.note(id, by);
      if (step?.state !== "open") return answer(TEXT.stepTooLate);
      step.asked = { tool, answer };
      step.known = true;
      step.tool = tool;
      const maybeLost = step.lane.slice(0, step.lane.indexOf(step)).filter((s) => s.state === "open" && !s.known);
      if (maybeLost.length) this.clock.setTimeout(() => maybeLost.forEach((s) => s.known || this.ended(s.id, false)), LOST_MS);
      this.check();
    });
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
    return usesScreen(tool) && this.state.dictating() ? "wait" : null;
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
