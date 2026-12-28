// Who uses the 畫面 now (ADR 0010): one 組員 at a time, from its first step with the 畫面 until its work is over or it waits for the teacher.
// Between two steps of one 組員 nobody else gets it, because the words of the next step would go into the wrong window.
import type { Clock } from "./ports";
import { TEXT } from "./text";

/**
 * The 組員 that has the 畫面 did not use it for this time, and another one waits: then the other one gets it.
 * 2 minutes is an estimate. Nobody measured it.
 */
const IDLE_MS = 2 * 60_000;

const DESKTOP = "mcp__agent-desktop__desktop_";
/** After one of these, the 組員 knows what is in the window now. */
const READS = new Set(["snapshot", "find", "screenshot"].map((tool) => DESKTOP + tool));
/** These need no new look at the window: they change nothing in it, or they only bring one to the front. */
const NEEDS_NO_READ = new Set([
  ...READS,
  ...["get", "is", "wait", "list_windows", "list_apps", "list_displays", "list_surfaces", "launch", "focus_window", "restore"].map((tool) => DESKTOP + tool),
]);
export const readsWindow = (tool: string) => READS.has(tool);
export const needsRead = (tool: string) => tool.startsWith(DESKTOP) && !NEEDS_NO_READ.has(tool);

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
  /** They were away from the 畫面, or the teacher answered them. They must read the window before they do something in it. */
  private readonly unread = new Set<string>();
  private timer: unknown = null;

  /** `changed`: another 組員 can get it now. */
  constructor(private readonly clock: Clock, private readonly changed: () => void) {}

  /** The 組員 that has it. */
  get user(): string | null {
    return this.holder;
  }

  /** May a step of this 組員 use it now? null: yes. "wait": not yet. Else the reason why not. */
  ask(member: string, tool: string): "wait" | string | null {
    if (this.holder !== member) {
      this.waiting.add(member);
      if (this.holder !== null || this.first() !== member) {
        this.watch();
        return "wait";
      }
    }
    if (!this.unread.has(member) || !needsRead(tool)) return null;
    // It has its turn, and it reads next.
    this.take(member);
    return TEXT.readFirst;
  }

  /** A step of it that ask() allowed runs. */
  begins(member: string, id: string): void {
    this.take(member);
    this.running.add(id);
  }

  /** Give it to this 組員 when nobody has it. Returns if it has it now. */
  takeFree(member: string): boolean {
    if (this.holder !== null && this.holder !== member) return false;
    this.take(member);
    return true;
  }

  /** This step is over. */
  over(member: string, id: string, tool: string, ok: boolean): void {
    this.running.delete(id);
    if (this.holder !== member) return;
    this.usedAt = this.clock.now();
    if (ok && readsWindow(tool)) this.unread.delete(member);
    this.watch();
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

  /** The work of this 組員 is over, or it waits for the teacher. */
  release(member: string): void {
    this.waiting.delete(member);
    this.answered.delete(member);
    if (this.holder !== member) return;
    this.holder = null;
    this.running.clear();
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
      if (this.holder !== null && this.waiting.size && !this.running.size) this.release(this.holder);
    }, Math.max(0, this.usedAt + IDLE_MS - this.clock.now()));
  }
}
