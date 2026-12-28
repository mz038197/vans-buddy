// The 20 秒 rule (ADR 0009): a 通話 ends when the 前台 says nothing and does nothing for 20 seconds.
// The microphone can only make that end later, by at most 10 seconds: after a command the teacher often starts to teach at once.
import type { Clock } from "./ports";

const IDLE_MS = 20_000;
/** After the 20 seconds, the 通話 ends when the teacher is quiet for this time. The words and the 派工 come up to about 2.4 seconds after the voice. */
const QUIET_MS = 3000;
/** The longest wait for that quiet. */
const EXTRA_MS = 10_000;

/** `front`: the 前台 speaks now. `dictation`: the teacher dictates (聽寫), so the 前台 hears nothing. */
export type IdlePause = "front" | "dictation";

export class IdleRule {
  private timer: unknown = null;
  private readonly pauses = new Set<IdlePause>();
  /** When the last sound at the microphone stopped. Infinity: there is a sound now. */
  private quietSince = -Infinity;
  /** The 20 seconds are over, and the 通話 waits for quiet until this time. null: it does not wait. */
  private waitsUntil: number | null = null;

  constructor(private readonly clock: Clock, private readonly onIdle: () => void) {}

  /** Count 20 seconds from now: the 通話 connected, or the 前台 did something. During a pause this does nothing. */
  restart(): void {
    this.clear();
    if (!this.pauses.size) this.timer = this.clock.setTimeout(() => this.waitForQuiet(this.clock.now() + EXTRA_MS), IDLE_MS);
  }
  /** Do not count while this goes on. */
  pause(why: IdlePause): void {
    this.pauses.add(why);
    this.clear();
  }
  /** This is over. When nothing else pauses the rule, count 20 seconds from now. */
  resume(why: IdlePause): void {
    this.pauses.delete(why);
    this.restart();
  }
  /** A sound at the microphone starts or stops. It never starts the 20 seconds again. */
  teacherSound(on: boolean): void {
    this.quietSince = on ? Infinity : this.clock.now();
    if (this.waitsUntil !== null) this.waitForQuiet(this.waitsUntil);
  }
  /** The 通話 is over. */
  close(): void {
    this.clear();
  }

  /** The 20 seconds are over. End the 通話 after 3 seconds of quiet, or at `until`. */
  private waitForQuiet(until: number) {
    this.clear();
    const ms = Math.min(this.quietSince + QUIET_MS, until) - this.clock.now();
    if (ms <= 0) return this.onIdle();
    this.waitsUntil = until;
    this.timer = this.clock.setTimeout(this.onIdle, ms);
  }

  private clear() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.waitsUntil = null;
  }
}
