// The 視訊 of one 通話 (ADR 0011 「視訊」): what the 前台 sees, and that the teacher and the 前台 know it.
import { seesNothing, seesVideo } from "./front";
import type { Call, CallBuddyPorts, VideoSource } from "./ports";

export class CallVideo {
  /** The one that the 前台 sees now. */
  private sent: VideoSource | null = null;
  /** The teacher chose it, and no image went out yet. */
  private opening: VideoSource | null = null;
  /** The 前台 thinks that it sees something. */
  private told = false;
  private choice = 0;
  private previewWidth = 480;

  resizePreview(step: "larger" | "smaller"): number | null {
    if (!this.sent?.id.startsWith("camera:")) return null;
    const width = Math.min(720, Math.max(240, this.previewWidth + (step === "larger" ? 240 : -240)));
    if (width !== this.previewWidth) this.view.setPreviewWidth(width);
    this.previewWidth = width;
    return width;
  }

  /** A stop or a newer choice cancels the lookup, even before a device opens. */
  async findCameras() {
    const choice = ++this.choice;
    const cameras = await this.call.cameras();
    return choice === this.choice ? cameras : null;
  }

  constructor(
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

  /** Returns why it did not open, or null. Also null when the teacher stopped it or chose again: `source` tells what goes out. */
  async send(source: VideoSource): Promise<string | null> {
    this.choice++;
    if (this.chosen?.id === source.id) return null;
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
    if (this.opening !== mine) return null;
    if (problem !== null) {
      this.fail(problem);
      return problem;
    }
    this.opening = null;
    this.sent = mine;
    this.told = true;
    this.view.showVideo(mine);
    if (mine.id.startsWith("camera:")) {
      this.previewWidth = 480;
      this.view.setPreviewWidth(this.previewWidth);
    }
    this.call.tell(seesVideo(mine.name));
    this.events.onChange();
    return null;
  }

  /** The teacher does not want it any more, or 隱私模式 came. */
  stop(): void {
    this.choice++;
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
    this.choice++;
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
