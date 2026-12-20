import { ERROR_MS } from "./buddy";
import type { BuddyCore } from "./buddy-core";
import { HANG_UP } from "./fixed-phrases";
import type { CommandRecord } from "./history";
import { IdleRule } from "./idle-rule";
import type { BuddyState, Call, CallBuddyPorts, CallEvent } from "./ports";
import type { TeacherAnswer } from "./teacher-question";
import { TEXT } from "./text";
import { Transcript } from "./transcript";

/**
 * The 夥伴核心 of the 新版 (ADR 0008 to 0011): the teacher talks with the 前台 in a 通話.
 * Like the old core, it gets events through its methods and acts only through the injected ports.
 */
export class CallBuddy implements BuddyCore {
  private state: BuddyState = "idle";
  /** The 通話 that starts or goes on now, or null. */
  private call: Call | null = null;
  /** The 逐字稿 of `call`. */
  private transcript: Transcript | null = null;
  /** Ends `call` when the 前台 does nothing for 20 seconds. */
  private idle: IdleRule | null = null;
  /** The one timer of the bubble: the next second of the 通話, or the end of an error. */
  private bubbleTimer: unknown = null;

  constructor(private readonly ports: CallBuddyPorts) {}

  /** A click on the 夥伴圖案 starts a 通話. The next click ends it, or cancels it when it is not connected yet. */
  click(): void {
    if (this.call) this.endCall();
    else this.startCall();
  }

  private startCall() {
    this.show("connecting", TEXT.connecting);
    const call = this.ports.call.start((event) => {
      // After its end, a 通話 can still send events. They must not touch the next 通話.
      if (this.call === call) this.callEvent(event);
    });
    this.call = call;
    this.transcript = new Transcript(this.ports.clock, (sentence) => {
      if (sentence.says(HANG_UP)) this.endCall();
    });
    this.idle = new IdleRule(this.ports.clock, () => this.endCall());
  }

  private callEvent(event: CallEvent) {
    if (event.type === "connected") {
      // The cue tells the teacher that the 前台 hears now, so it must not sound before this.
      this.ports.view.playCue("start");
      this.showCallTime(this.ports.clock.now());
      this.idle?.restart();
    } else if (event.type === "words") {
      this.transcript?.hear(event);
      if (event.who === "front" && event.text.trim()) this.idle?.restart();
    } else if (event.type === "sound") {
      // Only the 前台 counts. A sound of the teacher can be the lecture, noise or the speaker.
      if (event.who === "front") event.on ? this.idle?.pause("front") : this.idle?.resume("front");
    } else if (event.type === "delegation") this.idle?.restart();
    else this.endCall(event.problem);
  }

  /** The only way out of a 通話, so each one ends exactly one time. `problem`: what the teacher must know. */
  private endCall(problem?: string) {
    const call = this.call;
    this.call = null;
    this.transcript?.close();
    this.transcript = null;
    this.idle?.close();
    this.idle = null;
    void call?.end();
    if (problem === undefined) return this.rest();
    this.show("error", problem);
    this.after(ERROR_MS, () => this.rest());
  }

  private rest() {
    this.show("idle", null);
  }

  /** Show how long the 通話 is, and again at each full second. */
  private showCallTime(connectedAt: number) {
    const ms = this.ports.clock.now() - connectedAt;
    this.show("in-call", TEXT.inCall(callTime(ms)));
    this.after(1000 - (ms % 1000), () => this.showCallTime(connectedAt));
  }

  /** Show a look and its bubble. This also stops the timer of the look before it. */
  private show(state: BuddyState, bubble: string | null) {
    if (this.bubbleTimer !== null) this.ports.clock.clearTimeout(this.bubbleTimer);
    this.bubbleTimer = null;
    if (state !== this.state) this.ports.view.setState((this.state = state));
    if (bubble === null) this.ports.view.hideBubble();
    else this.ports.view.showBubble(bubble);
  }

  private after(ms: number, fn: () => void) {
    this.bubbleTimer = this.ports.clock.setTimeout(fn, ms);
  }

  // ---- Not in the 新版 yet. VC-341 adds the keys and the 聽寫, and later tickets add the 大腦. ----
  // Claude Code does not start, so nothing asks a question or a permission. The answers below are the safe ones (不同意).
  async start(): Promise<void> {}
  wakeKeyDown(): void {}
  wakeKeyUp(): void {}
  wakeKeyLost(): void {}
  earphoneKeyLost(): void {}
  speechEnded(): void {}
  async recorded(): Promise<void> {}
  async askTeacher(): Promise<TeacherAnswer> {
    return { kind: "disagree", reason: "cancelled" };
  }
  async permissionRequest(): Promise<string | null> {
    return null;
  }
  async newConversation(): Promise<void> {}
  history(): CommandRecord[] {
    return [];
  }
  settingsChanged(): void {}
  permissionsChanged(): void {}
  languageChanged(): void {}
  heardWordsChanged(): void {}
}

/** 「1:05」, or 「1:01:05」 from one hour on. */
function callTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${two(seconds % 60)}`;
  return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}
