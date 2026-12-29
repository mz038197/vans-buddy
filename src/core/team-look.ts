// What the 夥伴 shows, and how the teacher learns without a 通話 that something waits (ADR 0008): one sound and a text in the bubble.
import type { BuddyState, CallBuddyPorts, Clock, Cue } from "./ports";
import { fixed, type Output, shown } from "./privacy";
import { TEXT } from "./text";

/** A normal bubble hides itself after this time. */
const BUBBLE_MS = 5000;
/** An error stays on screen for this time. */
const ERROR_MS = 8000;
const RESULT_MS = 15_000;

/** What the look comes from. */
export interface TeamNow {
  /** The 通話 that starts or goes on, or null. `connectedAt`: null until it connects. */
  call(): { connectedAt: number | null } | null;
  /** The teacher chose a source for the 視訊, and no image went out yet. */
  preparingVideo(): boolean;
  /** A 聽寫 goes on, from the press until its text is pasted. */
  dictating(): boolean;
  /** What the 夥伴圖案 shows for the 聽寫, or null. */
  dictation(): BuddyState | null;
  /** Claude Code is not ready yet. */
  starting(): boolean;
  /** A 組員 works. */
  working(): boolean;
  /** The open question, with the name of its thing. */
  question(): string | null;
  /** The results that the teacher did not hear, and the newest one. */
  results(): { count: number; newest: Output | null };
}

export class TeamLook {
  privacyMode = false;
  /** A sound that the teacher did not hear yet, because a 通話 started or a 聽寫 goes on. */
  private cue: Cue | null = null;
  private state: BuddyState = "idle";
  private bubble: string | null = null;
  /** A text for some seconds. It covers what waits. */
  private notice: { text: Output; error: boolean; ofCall: boolean; timer: unknown } | null = null;
  /** The same, for the 聽寫. It covers all others, until one of them has a newer notice. */
  private dictationNotice: { text: string; timer: unknown } | null = null;
  /** The newest thing that the 組長 said that it starts. Only a 通話 shows it. */
  private work: Output | null = null;
  /** The errors of the 喚醒鍵 and the 耳機鍵 that the teacher did not see yet, oldest first. */
  private readonly lostKeys: string[] = [];
  /** The last result shown outside a 通話. Keep its identity after it disappears so a redraw cannot bring it back. */
  private result: Output | null = null;
  private resultTimer: unknown = null;
  /** Shows the next second of the 通話. */
  private secondTimer: unknown = null;

  constructor(private readonly clock: Clock, private readonly view: CallBuddyPorts["view"], private readonly now: TeamNow) {}

  /** Something waits for the teacher. One sound is enough for all of it, and a question goes first. While a 通話 starts and during a 聽寫, the sound waits. */
  ring(cue?: "question" | "result"): void {
    if (cue && this.cue !== "question") this.cue = cue;
    if (!this.cue || this.now.call() || this.now.dictating()) return;
    // What it was for can be over now.
    const now = this.cue === "question" && this.now.question() !== null ? "question" : this.now.results().count ? "result" : null;
    this.cue = null;
    if (now) this.view.playCue(now);
  }

  /** Nothing waits any more. */
  silence(): void {
    this.clock.clearTimeout(this.resultTimer);
    this.resultTimer = null;
    this.result = null;
    this.cue = null;
  }

  /** The teacher starts a 通話. */
  callStarts(): void {
    this.clearNotice();
    this.work = null;
    this.render();
  }

  /** The 前台 hears the teacher now, and it tells what waits. */
  connected(): void {
    this.view.playCue("start");
    this.silence();
    this.nextSecond();
  }

  callIsOver(): void {
    this.clock.clearTimeout(this.secondTimer);
    if (this.notice?.ofCall) this.clearNotice();
    this.work = null;
  }

  /** The 組長 said what it starts. */
  starts(text: Output): void {
    this.work = text;
    this.render();
  }

  /** No 組員 works any more. */
  workIsOver(): void {
    this.work = null;
    this.render();
  }

  /** `ofCall`: the 前台 tells it too, so nobody needs it after the 通話. */
  show(text: Output, error = false, ofCall = false): void {
    this.clearNotice();
    this.clearDictationNotice();
    const timer = this.clock.setTimeout(() => {
      this.notice = null;
      this.render();
    }, error ? ERROR_MS : BUBBLE_MS);
    this.notice = { text, error, ofCall, timer };
    this.render();
  }

  showForDictation(text: string): void {
    this.clearDictationNotice();
    const timer = this.clock.setTimeout(() => {
      this.dictationNotice = null;
      this.render();
    }, BUBBLE_MS);
    this.dictationNotice = { text, timer };
    this.render();
  }

  /** At rest, the teacher sees it now. Else it waits for the end of what goes on. */
  keyLost(message: string): void {
    if (!this.lostKeys.includes(message)) this.lostKeys.push(message);
    this.render();
  }

  /** Something new waits for the teacher, so an old notice must not cover it. */
  clearNotice(): void {
    this.clock.clearTimeout(this.notice?.timer);
    this.notice = null;
  }

  private clearDictationNotice() {
    this.clock.clearTimeout(this.dictationNotice?.timer);
    this.dictationNotice = null;
  }

  /** Show how long the 通話 is, and again at each full second. */
  private nextSecond() {
    const connectedAt = this.now.call()?.connectedAt;
    if (connectedAt == null) return;
    this.render();
    this.secondTimer = this.clock.setTimeout(() => this.nextSecond(), 1000 - ((this.clock.now() - connectedAt) % 1000));
  }

  render(): void {
    const look = this.look();
    if (look.state === "idle" && !this.notice && this.lostKeys.length) return this.show(fixed(this.lostKeys.shift()!), true);
    const state = this.now.dictation() ?? look.state;
    const bubble = this.dictationNotice?.text ?? look.bubble;
    if (state !== this.state) this.view.setState((this.state = state));
    if (bubble === this.bubble) return;
    this.bubble = bubble;
    if (bubble === null) this.view.hideBubble();
    else this.view.showBubble(bubble);
  }

  /** What the 夥伴 shows without the 聽寫. */
  private look(): { state: BuddyState; bubble: string | null } {
    const call = this.now.call();
    const question = this.now.question();
    if (call) {
      if (call.connectedAt === null) return { state: "connecting", bubble: TEXT.connecting };
      const output = this.now.preparingVideo() ? fixed(TEXT.preparingVideo) : this.notice?.text ?? (question === null ? this.work : fixed(question));
      const text = output && shown(output, this.privacyMode);
      const time = callTime(this.clock.now() - call.connectedAt);
      return { state: "in-call", bubble: text === null ? TEXT.inCall(time) : TEXT.inCallWith(time, text) };
    }
    const { newest } = this.now.results();
    // A failure first appears as an error notice. Count those seconds too.
    const visible = this.notice ? this.notice.text === newest : question === null;
    if (newest && visible && !this.dictationNotice) this.timeResult(newest);
    const bubble = this.notice ? shown(this.notice.text, this.privacyMode) : this.waiting(question);
    if (this.notice?.error) return { state: "error", bubble };
    if (question !== null) return { state: "confirming", bubble };
    return { state: this.now.working() ? "processing" : this.now.starting() ? "starting" : "idle", bubble };
  }

  private timeResult(newest: Output) {
    if (newest === this.result) return;
    this.result = newest;
    this.clock.clearTimeout(this.resultTimer);
    this.resultTimer = this.clock.setTimeout(() => {
      this.resultTimer = null;
      this.render();
    }, RESULT_MS);
  }

  /** A question stays visible even after the result disappears. */
  private waiting(question: string | null): string | null {
    if (question === null && this.resultTimer === null) return null;
    const { count, newest } = this.now.results();
    const more = question === null ? count - 1 : count;
    const first = question ?? (newest && shown(newest, this.privacyMode));
    return first === null ? null : [first, ...(more > 0 ? [TEXT.moreReports(more)] : [])].join("｜");
  }
}

/** 「1:05」, or 「1:01:05」 from one hour on. */
function callTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${two(seconds % 60)}`;
  return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}
