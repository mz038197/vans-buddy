// Guards a connected 通話 (ADR 0011): it costs money, so it must end when nobody uses it any more.
// It looks at the time of the clock, not at the number of timers: no timer runs while the computer sleeps.
import { CallRefused, type Call, type Clock } from "./ports";
import { TEXT } from "./text";

const REPORT_MS = 15_000;
/** Without a good report for this long, the 通話 ends. The router uses the same time. */
export const SILENCE_MS = 45_000;

export class CallGuard {
  private timer: unknown = null;
  private closed = false;
  /** When the last good report went out, not when its answer came. The connection counts as the first one. */
  private goodAt: number;
  private reporting = false;
  private asleep = false;
  /** A report failed after the last good one. */
  private failed = false;
  private readonly expiresAt: number;

  /** `expiresAt`: from the event `connected`. `onDead`: the 通話 must end now. `problem`: the reason for the teacher. */
  constructor(
    private readonly clock: Clock,
    private readonly call: Call,
    expiresAt: number | undefined,
    private readonly onDead: (problem: string) => void,
  ) {
    this.goodAt = clock.now();
    // A time in the past means that the clock of this computer is wrong. Then OpenAI ends the 通話 without the 夥伴.
    this.expiresAt = expiresAt !== undefined && expiresAt > this.goodAt ? expiresAt : Infinity;
    this.next();
  }

  /** The computer goes to sleep. An answer that comes before woke() can be old, so it does not count. */
  sleeps(): void {
    this.asleep = true;
  }

  /** The computer woke. When the 通話 is still good, the router hears it at once. */
  woke(): void {
    this.asleep = false;
    if (this.endIfSilent(TEXT.callSlept)) return;
    this.clock.clearTimeout(this.timer);
    this.tick();
  }

  /** The 通話 is over. */
  close(): void {
    this.closed = true;
    this.clock.clearTimeout(this.timer);
  }

  private next() {
    this.timer = this.clock.setTimeout(() => this.tick(), Math.min(REPORT_MS, this.expiresAt - this.clock.now()));
  }

  private tick() {
    if (this.clock.now() >= this.expiresAt) return this.dead(TEXT.callExpired);
    this.next();
    void this.report();
  }

  private async report() {
    // While the answer of the last report is open, nobody knows if it was good. It always comes (Call.report).
    if (this.reporting || this.endIfSilent()) return;
    this.reporting = true;
    const sentAt = this.clock.now();
    try {
      await this.call.report();
      if (!this.asleep) {
        this.goodAt = sentAt;
        this.failed = false;
      }
    } catch (err) {
      if (err instanceof CallRefused) this.dead(err.message);
      // Any other error: nobody knows if the router got it. The next report can be good again.
      this.failed = true;
      this.endIfSilent();
    }
    this.reporting = false;
  }

  /** When no report failed, the time is gone because the computer slept, also when Windows did not tell it. */
  private endIfSilent(problem = this.failed ? TEXT.callNotReported : TEXT.callSlept): boolean {
    const silent = this.clock.now() - this.goodAt >= SILENCE_MS;
    if (silent) this.dead(problem);
    return silent;
  }

  private dead(problem: string) {
    if (!this.closed) this.onDead(problem);
  }
}
