// How the teacher learns, without a 通話, that something waits (ADR 0008): one sound and a text in the bubble.
import { BUBBLE_MS, ERROR_MS } from "./buddy";
import type { CallBuddyPorts, Clock, Cue } from "./ports";
import { TEXT } from "./text";

/** What waits for the teacher now. */
export interface TeamWaits {
  /** A 通話 starts or goes on. */
  inCall(): boolean;
  /** The open question, with the name of its thing. */
  question(): string | null;
  /** The results that the teacher did not hear, and the newest one. */
  results(): { count: number; newest: string | null };
}
type View = Pick<CallBuddyPorts["view"], "playCue" | "showBubble" | "hideBubble">;

export class TeamLook {
  /** A sound that the teacher did not hear yet, because a 通話 started. */
  private cue: Cue | null = null;
  private bubble: string | null = null;
  /** A text for some seconds. It covers what waits. */
  private notice: { text: string; timer: unknown } | null = null;

  constructor(private readonly clock: Clock, private readonly view: View, private readonly waits: TeamWaits) {}

  /** Something waits for the teacher. One sound is enough for all of it, and a question goes first. While a 通話 starts, the sound waits. */
  ring(cue?: "question" | "result"): void {
    if (cue && this.cue !== "question") this.cue = cue;
    if (!this.cue || this.waits.inCall()) return;
    // What it was for can be over now.
    const now = this.cue === "question" && this.waits.question() !== null ? "question" : this.waits.results().count ? "result" : null;
    this.cue = null;
    if (now) this.view.playCue(now);
  }

  /** A 通話 connected, so the 前台 tells it now. Or nothing waits any more. */
  silence(): void {
    this.cue = null;
  }

  show(text: string, error = false): void {
    this.clock.clearTimeout(this.notice?.timer);
    const timer = this.clock.setTimeout(() => {
      this.notice = null;
      this.render();
    }, error ? ERROR_MS : BUBBLE_MS);
    this.notice = { text, timer };
    this.render();
  }

  render(): void {
    const bubble = this.waits.inCall() ? null : (this.notice?.text ?? this.waiting());
    if (bubble === this.bubble) return;
    this.bubble = bubble;
    if (bubble === null) this.view.hideBubble();
    else this.view.showBubble(bubble);
  }

  /** It stays until the next 通話. A question is more important than a result. */
  private waiting(): string | null {
    const question = this.waits.question();
    const { count, newest } = this.waits.results();
    const more = question === null ? count - 1 : count;
    const first = question ?? newest;
    return first === null ? null : [first, ...(more > 0 ? [TEXT.moreReports(more)] : [])].join("｜");
  }
}
