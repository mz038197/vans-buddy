// Who uses the 畫面 now (ADR 0010): one 組員 at a time, from its first step with the 畫面 until its work is over or it waits for the teacher.
// Between two steps of one 組員 nobody else gets it, because the words of the next step would go into the wrong window.
import { inPage, PAGE, showsPage } from "./page-steps";
import type { Clock } from "./ports";
import { TEXT } from "./text";

/**
 * The 組員 that has the 畫面 did not use it for this time, and another one waits: then the other one gets it.
 * 2 minutes is an estimate. Nobody measured it.
 */
const IDLE_MS = 2 * 60_000;

/**
 * The work of a 組員 was stopped while one of its steps used the 畫面. The tool of that step can still type for a moment, so the next 組員
 * gets the 畫面 only after this time. 3 seconds is an estimate: Claude Code reports the step as over at once, and nobody knows when the tool really ends.
 */
const SETTLE_MS = 3000;

const DESKTOP = "mcp__agent-desktop__desktop_";
/** After one of these, the 組員 knows what is in the window now. */
const READS = new Set([...["snapshot", "find", "screenshot"].map((tool) => DESKTOP + tool), ...["snapshot", "screenshot", "get_text"].map((tool) => PAGE + tool)]);
/** These need no new look at the window: they change nothing in it, or they only bring one to the front. */
const NEEDS_NO_READ = new Set([
  ...READS,
  ...["get", "is", "wait", "list_windows", "list_apps", "list_displays", "list_surfaces", "launch", "focus_window", "restore"].map((tool) => DESKTOP + tool),
  // dialog_accept: the 工具關卡 itself wants dialog_status after each show_page. A snapshot fails while the dialog is open.
  ...["get_url", "get_title", "wait_ms", "wait_for_selector", "wait_for_text", "wait_for_load", "dialog_status", "dialog_accept", "dialog_dismiss"].map((tool) => PAGE + tool),
]);
export const readsWindow = (tool: string) => READS.has(tool);
export const needsRead = (tool: string) => (tool.startsWith(DESKTOP) || inPage(tool)) && !NEEDS_NO_READ.has(tool);

/** To do a step again after the teacher agreed to it, a 組員 can need these first. */
export const looksAgain = (tool: string) => readsWindow(tool) || showsPage(tool) || tool === `${PAGE}dialog_status`;
/** Must a 組員 that waited for the teacher look again before this step? Another 組員 can show another page in that time, so each step in a page needs it. */
export const mustLookAgain = (tool: string) => needsRead(tool) || inPage(tool);

export class ScreenTurn {
  private holder: string | null = null;
  /** The steps with the 畫面 that run now. */
  private readonly running = new Set<string>();
  /** When the last one of them was over. */
  private usedAt = 0;
  /** The 組員 that wait for it, in the order in which they asked. */
  private readonly waiting = new Set<string>();
  /** They waited for an answer of the teacher, so they go before the others. */
  private readonly answered = new Set<string>();
  /** Steps of 組員 that wait for a permission. They run only when the 組員 gets the 畫面 back. */
  private readonly paused = new Map<string, string[]>();
  /** The last step with the 畫面 that did not work, for a stop that Claude Code tells after it. */
  private failed: { member: string; at: number } | null = null;
  /** A tool of a stopped 組員 can still use it. */
  private settling: unknown = null;
  /** These read the window in the batch that is on now, so they did not see the result yet. */
  private readonly readNow = new Set<string>();
  /** They were away from the 畫面, or the teacher answered them. They must read the window before they do something in it. */
  private readonly unread = new Set<string>();
  /** It brought a page of the 專用 Chrome to the front and did not leave the 畫面 since then. All 組員 share the one tab that Agent Browser works in, so the others can change it. */
  private shown: string | null = null;
  private timer: unknown = null;

  /** `changed`: another 組員 can get it now. */
  constructor(private readonly clock: Clock, private readonly changed: () => void) {}

  /** The 組員 that has it. */
  get user(): string | null {
    return this.holder;
  }

  /** Nobody has it or waits for it, and no tool of a stopped 組員 can still use it. */
  get free(): boolean {
    return this.holder === null && this.settling === null && !this.waiting.size;
  }

  /** May a step of this 組員 use it now? null: yes. "wait": not yet. Else the reason why not. */
  ask(member: string, tool: string): "wait" | string | null {
    if (this.holder !== member) {
      this.waiting.add(member);
      if (this.holder !== null || this.settling !== null || this.first() !== member) {
        this.watch();
        return "wait";
      }
    }
    if (inPage(tool) && this.shown !== member) {
      this.take(member);
      return TEXT.showPageFirst;
    }
    if (!this.unread.has(member) || !needsRead(tool)) return null;
    // It has its turn, and it reads next.
    this.take(member);
    return this.readNow.has(member) ? TEXT.lookFirst : TEXT.readFirst;
  }

  /** A step of it that ask() allowed runs. */
  begins(member: string, id: string): void {
    this.take(member);
    this.running.add(id);
  }

  /** Give it to this 組員 when nobody has it, for the step that waited for a permission. Returns if it has it now. */
  takeFree(member: string): boolean {
    if (this.settling !== null || (this.holder !== null && this.holder !== member)) return false;
    this.take(member);
    for (const id of this.paused.get(member) ?? []) this.running.add(id);
    this.paused.delete(member);
    return true;
  }

  /** This step is over. */
  over(member: string, id: string, tool: string, ok: boolean): void {
    this.running.delete(id);
    if (this.holder !== member) return;
    this.usedAt = this.clock.now();
    if (!ok) this.failed = { member, at: this.usedAt };
    if (ok && readsWindow(tool)) this.readNow.add(member);
    if (ok && showsPage(tool)) this.shown = member;
    this.watch();
  }

  /** The steps of a batch of this 組員 are over, and it sees their results. */
  batchOver(member: string): void {
    if (this.readNow.delete(member)) this.unread.delete(member);
  }

  /** No step of this 組員 waits any more. */
  leaves(member: string): void {
    this.waiting.delete(member);
  }

  /** The teacher answered this 組員. */
  answeredFor(member: string): void {
    this.answered.add(member);
    this.unread.add(member);
  }

  /** Its step waits for a permission, so it does not run. */
  waitsForTeacher(member: string): void {
    if (this.holder === member) this.paused.set(member, [...this.running]);
    this.leave(member);
  }

  /** The work of this 組員 is over. `cancelled`: Claude Code stopped it, and maybe told before that its last step did not work. */
  release(member: string, cancelled = false): void {
    this.paused.delete(member);
    const { failed } = this;
    const failedNow = cancelled && failed?.member === member && this.clock.now() - failed.at < SETTLE_MS;
    if (this.holder === member && (this.running.size || failedNow)) this.settle();
    this.leave(member);
  }

  private settle() {
    this.clock.clearTimeout(this.settling);
    this.settling = this.clock.setTimeout(() => {
      this.settling = null;
      this.changed();
    }, SETTLE_MS);
  }

  private leave(member: string) {
    this.waiting.delete(member);
    this.answered.delete(member);
    if (this.holder !== member) return;
    this.holder = null;
    this.shown = null;
    this.running.clear();
    this.readNow.delete(member);
    this.unread.add(member);
    this.changed();
  }

  private take(member: string) {
    if (this.holder !== member) this.usedAt = this.clock.now();
    this.holder = member;
    this.waiting.delete(member);
    this.answered.delete(member);
  }

  private first(): string | undefined {
    const all = [...this.waiting];
    return all.find((member) => this.answered.has(member)) ?? all[0];
  }

  /** Look again when IDLE_MS is over. */
  private watch() {
    this.clock.clearTimeout(this.timer);
    if (this.holder === null || !this.waiting.size || this.running.size) return;
    this.timer = this.clock.setTimeout(() => {
      if (this.holder !== null && this.waiting.size && !this.running.size) this.leave(this.holder);
    }, Math.max(0, this.usedAt + IDLE_MS - this.clock.now()));
  }
}
