// The 視訊 of one 通話 (ADR 0011 「視訊」): what the 前台 sees, and that the teacher and the 前台 know it.
import { seesNothing, seesScreen } from "./front";
import type { Call, CallBuddyPorts, Clock, VideoSource } from "./ports";

/** For this long after a stop, 「不要看了」 is still about the 視訊: the teacher says it again. */
const SAID_AGAIN_MS = 10_000;

export class CallVideo {
  /** The one that the 前台 sees now. */
  private sent: VideoSource | null = null;
  /** The teacher chose it, and no image went out yet. */
  private opening: VideoSource | null = null;
  /** The 前台 thinks that it sees something. */
  private told = false;
  private stoppedAt = -Infinity;

  constructor(
    private readonly clock: Clock,
    private readonly call: Call,
    private readonly view: CallBuddyPorts["view"],
    private readonly events: { onChange(): void; onProblem(problem: string): void },
  ) {}

  get source(): VideoSource | null {
    return this.sent;
  }

  get preparing(): boolean {
    return this.opening !== null;
  }

  /** The one that the teacher chose, also when it still opens. */
  get chosen(): VideoSource | null {
    return this.opening ?? this.sent;
  }

  /** The 視訊 is on, or it stopped just now. */
  get onOrJustStopped(): boolean {
    return this.chosen !== null || this.clock.now() - this.stoppedAt < SAID_AGAIN_MS;
  }

  async send(source: VideoSource): Promise<void> {
    if (this.chosen?.id === source.id) return;
    // Also when the new one does not open: the teacher does not want the old one any more.
    this.halt();
    const mine = { ...source };
    this.opening = mine;
    this.events.onChange();
    let problem: string | null = null;
    try {
      await this.call.sendVideo(source);
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    // The teacher stopped it, or chose again.
    if (this.opening !== mine) return;
    if (problem !== null) return this.fail(problem);
    this.opening = null;
    this.sent = mine;
    this.told = true;
    this.view.showVideo(mine);
    this.call.tell(seesScreen(mine.name));
    this.events.onChange();
  }

  /** The teacher does not want it any more, or 隱私模式 came. */
  stop(): void {
    if (!this.chosen) return;
    this.halt();
    this.tellNothing();
    this.events.onChange();
  }

  /** It stopped by itself. */
  lost(id: string, problem: string): void {
    if (this.chosen?.id === id) this.fail(problem);
  }

  /** The 通話 is over. */
  close(): void {
    this.halt();
  }

  private fail(problem: string) {
    this.halt();
    this.tellNothing();
    this.events.onProblem(problem);
  }

  private halt() {
    if (!this.chosen) return;
    this.call.stopVideo();
    this.stoppedAt = this.clock.now();
    this.opening = null;
    if (!this.sent) return;
    this.sent = null;
    this.view.showVideo(null);
  }

  private tellNothing() {
    if (this.told) this.call.tell(seesNothing);
    this.told = false;
  }
}
