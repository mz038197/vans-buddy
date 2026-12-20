import { BUBBLE_MS, ERROR_MS } from "./buddy";
import type { BuddyCore } from "./buddy-core";
import { CallDictation } from "./call-dictation";
import type { Recording } from "./dictation";
import { HANG_UP } from "./fixed-phrases";
import type { HeardWords } from "./heard";
import type { CommandRecord } from "./history";
import { IdleRule } from "./idle-rule";
import type { BuddyLanguage } from "./language";
import type { BuddyState, Call, CallBuddyPorts, CallEvent } from "./ports";
import type { TeacherAnswer } from "./teacher-question";
import { TEXT } from "./text";
import { Transcript } from "./transcript";

/**
 * The 夥伴核心 of the 新版 (ADR 0008 to 0011): the teacher talks with the 前台 in a 通話.
 * Like the old core, it gets events through its methods and acts only through the injected ports.
 */
export class CallBuddy implements BuddyCore {
  /** What the 夥伴 shows without the 聽寫: the 通話, an error, or nothing. */
  private look: { state: BuddyState; bubble: string | null } = { state: "idle", bubble: null };
  /** The state that the 夥伴圖案 shows now. */
  private state: BuddyState = "idle";
  /** The 通話 that starts or goes on now, or null. */
  private call: Call | null = null;
  /** The 逐字稿 of `call`. */
  private transcript: Transcript | null = null;
  /** Ends `call` when the 前台 does nothing for 20 seconds. */
  private idle: IdleRule | null = null;
  /** The one timer of the bubble: the next second of the 通話, or the end of an error. */
  private bubbleTimer: unknown = null;
  private readonly dictation: CallDictation;
  /** The last values of the 聽寫 that the 通話 knows. */
  private recording = false;
  private hearing = true;
  /** A short message of the 聽寫. It covers the bubble of the 通話. */
  private notice: string | null = null;
  private noticeTimer: unknown = null;
  /** The errors of the 喚醒鍵 and the 耳機鍵 that the teacher did not see yet, oldest first. */
  private readonly lostKeys: string[] = [];

  constructor(private readonly ports: CallBuddyPorts) {
    this.dictation = new CallDictation(ports, {
      changed: () => this.dictationChanged(),
      translationFailed: () => this.showNotice(TEXT.translationFailed),
    });
  }

  /**
   * A click on the 夥伴圖案, a tap on the 喚醒鍵, or one press of the 耳機鍵 starts a 通話. The next one ends it, or cancels
   * it when it is not connected yet. A 聽寫 of the 耳機鍵 without a 通話 ends first: in a noisy room it does not end by itself.
   */
  click(): void {
    if (this.call) this.endCall();
    else if (!this.dictation.stop()) this.startCall();
  }

  /** The teacher pressed the 耳機鍵 two times: 聽寫. */
  dictate(): void {
    this.dictation.start();
  }

  wakeKeyDown(): void {
    this.dictation.keyDown();
  }

  wakeKeyUp(): void {
    if (this.dictation.keyUp()) this.click();
  }

  wakeKeyLost(): void {
    this.dictation.keyLost();
    this.keyLost(TEXT.wakeKeyLost);
  }

  earphoneKeyLost(): void {
    this.keyLost(TEXT.earphoneKeyLost);
  }

  /** At rest, the teacher sees it now. During a 通話 or another error, it waits for the end of that. */
  private keyLost(message: string) {
    if (!this.lostKeys.includes(message)) this.lostKeys.push(message);
    if (this.look.state === "idle") this.rest();
  }

  speechEnded(): void {
    this.dictation.speechEnded();
  }

  recorded(recording: Recording): Promise<void> {
    return this.dictation.recorded(recording);
  }

  languageChanged(language: BuddyLanguage): void {
    this.dictation.language = language;
  }

  heardWordsChanged(words: HeardWords): void {
    this.dictation.endPhrases = words.endPhrases;
  }

  /** A 聽寫 goes on, from the press until its text is pasted. A step that uses the 畫面 must wait for its end. */
  get dictating(): boolean {
    return this.dictation.active;
  }

  /** The 前台 hears nothing until the text is pasted. The 20 秒 rule waits only until the release. */
  private dictationChanged() {
    const { recording, active } = this.dictation;
    if (recording !== this.recording) {
      this.recording = recording;
      if (recording) this.idle?.pause("dictation");
      else this.idle?.resume("dictation");
    }
    if (active === this.hearing) {
      this.hearing = !active;
      this.call?.setHearing(this.hearing);
    }
    this.draw();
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
    if (this.recording) this.idle.pause("dictation");
    if (!this.hearing) call.setHearing(false);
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
    this.showError(problem);
  }

  private showError(message: string) {
    this.show("error", message);
    this.after(ERROR_MS, () => this.rest());
  }

  private rest() {
    const lostKey = this.lostKeys.shift();
    if (lostKey !== undefined) return this.showError(lostKey);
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
    this.look = { state, bubble };
    this.draw();
  }

  /** The 聽寫 covers the look of the 通話, because the 前台 hears nothing then. The time of the 通話 stays in the bubble. */
  private draw() {
    const state = this.dictation.look ?? this.look.state;
    const bubble = this.notice ?? this.look.bubble;
    if (state !== this.state) this.ports.view.setState((this.state = state));
    if (bubble === null) this.ports.view.hideBubble();
    else this.ports.view.showBubble(bubble);
  }

  private showNotice(text: string) {
    if (this.noticeTimer !== null) this.ports.clock.clearTimeout(this.noticeTimer);
    this.notice = text;
    this.draw();
    this.noticeTimer = this.ports.clock.setTimeout(() => {
      this.noticeTimer = this.notice = null;
      this.draw();
    }, BUBBLE_MS);
  }

  private after(ms: number, fn: () => void) {
    this.bubbleTimer = this.ports.clock.setTimeout(fn, ms);
  }

  // ---- Not in the 新版 yet. Later tickets add the 大腦. ----
  // Claude Code does not start, so nothing asks a question or a permission. The answers below are the safe ones (不同意).
  async start(): Promise<void> {}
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
}

/** 「1:05」, or 「1:01:05」 from one hour on. */
function callTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${two(seconds % 60)}`;
  return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}
