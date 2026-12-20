// The 20 秒 rule (ADR 0009): a 通話 ends when the 前台 says nothing and does nothing for 20 seconds.
// It does not look at the microphone: after a command the teacher often starts to teach at once.
import type { Clock } from "./ports";

const IDLE_MS = 20_000;

/** `front`: the 前台 speaks now. `dictation`: the teacher dictates (聽寫), so the 前台 hears nothing. */
export type IdlePause = "front" | "dictation";

export class IdleRule {
  private timer: unknown = null;
  private readonly pauses = new Set<IdlePause>();

  constructor(private readonly clock: Clock, private readonly onIdle: () => void) {}

  /** Count 20 seconds from now: the 通話 connected, or the 前台 did something. During a pause this does nothing. */
  restart(): void {
    this.clear();
    if (!this.pauses.size) this.timer = this.clock.setTimeout(this.onIdle, IDLE_MS);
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
  /** The 通話 is over. */
  close(): void {
    this.clear();
  }

  private clear() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}
