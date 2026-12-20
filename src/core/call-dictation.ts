import { dictate, HOLD_TO_TALK_MS, Listening, LISTENING_FAILED_MS, type Recording } from "./dictation";
import { DEFAULT_HEARD_WORDS, sortDictation, type EndPhrases } from "./heard";
import { DEFAULT_LANGUAGE, type BuddyLanguage } from "./language";
import type { BuddyPorts, BuddyState } from "./ports";

/** One recording for a 聽寫. */
interface Take {
  readonly listening: Listening;
  /** It is a 聽寫 for sure. A 喚醒鍵 press is not sure in its first 0.4 seconds: it can be a tap, for a 通話. */
  sure: boolean;
  /** The microphone failed before the 夥伴 was sure. */
  over: boolean;
  discarded: boolean;
}

export interface CallDictationHooks {
  /** `recording`, `active` or `look` changed. */
  changed(): void;
  /** The 夥伴 pasted the words as heard, because the translation failed. */
  translationFailed(): void;
}

/**
 * The 聽寫 of the 新版 (ADR 0009). It knows no 通話, because both can go on at the same time.
 * The recording starts with the press, so 按住說話 does not lose the first words. A tap discards it.
 */
export class CallDictation {
  language: BuddyLanguage = DEFAULT_LANGUAGE;
  endPhrases: EndPhrases = DEFAULT_HEARD_WORDS.endPhrases;

  /** The one that records now. */
  private take: Take | null = null;
  /** These stopped, and their audio did not come yet, oldest first. Each stop of the recorder gives one recording. */
  private readonly stopped: Take[] = [];
  /** From the press to the paste. */
  private readonly unfinished = new Set<Take>();
  /** One 聽寫 after the other, so the texts come in the order of the teacher. */
  private last: Promise<void> = Promise.resolve();
  /** The 喚醒鍵 is down. `take` is null when the press did not start a recording. */
  private press: { at: number; take: Take | null } | null = null;
  private failedTimer: unknown = null;

  constructor(private readonly ports: BuddyPorts, private readonly hooks: CallDictationHooks) {}

  /** The microphone records for a 聽寫 now, or for a press that can still become one. */
  get recording(): boolean {
    return this.take !== null;
  }
  /** A 聽寫 goes on, from the press until its text is pasted. */
  get active(): boolean {
    return this.unfinished.size > 0;
  }
  /** What the 夥伴圖案 shows for the 聽寫, or null when it shows something else. */
  get look(): BuddyState | null {
    if (this.take?.sure) return "listening";
    if (this.failedTimer !== null) return "listening-failed";
    return [...this.unfinished].some((take) => take.sure) ? "processing" : null;
  }

  keyDown(): void {
    if (this.press) return; // auto-repeat while the key is held
    const { clock } = this.ports;
    const take = this.take ? null : this.record();
    this.press = { at: clock.now(), take };
    if (take) clock.setTimeout(() => this.take === take && this.confirm(take), HOLD_TO_TALK_MS + 1);
  }

  /** Returns true when the press was a tap. */
  keyUp(): boolean {
    const { press } = this;
    this.press = null;
    if (!press) return false;
    const tap = !press.take?.sure && this.ports.clock.now() - press.at <= HOLD_TO_TALK_MS;
    this.release(press.take, tap);
    return tap;
  }

  /** The key helper is gone, so no release comes. Nobody knows if a short press was a tap: it does nothing. */
  keyLost(): void {
    const { press } = this;
    this.press = null;
    if (press) this.release(press.take, !press.take?.sure);
  }

  private release(take: Take | null, discard: boolean) {
    if (!take || this.take !== take) return;
    if (discard) return this.end(true);
    this.confirm(take); // The timer can be late.
    this.stop();
  }

  /** Two presses of the 耳機鍵: a 聽寫 that ends by itself (說完自動結束). */
  start(): void {
    if (!this.take) this.confirm(this.record());
  }

  speechEnded(): void {
    if (!this.press?.take || this.press.take !== this.take) this.stop();
  }

  /** End the recording and paste its text. Returns false when there is no 聽寫 to end. */
  stop(): boolean {
    if (!this.take?.sure) return false;
    this.end(false);
    return true;
  }

  recorded(recording: Recording): Promise<void> {
    const take = this.stopped.shift();
    if (!take || take.discarded) return Promise.resolve();
    return (this.last = this.last.then(() => this.finish(take, recording)));
  }

  private async finish(take: Take, recording: Recording) {
    // No 呼叫詞: the press already told that this is a 聽寫.
    const end = await dictate(this.ports, take.listening, recording, [], (text) => sortDictation(text, this.endPhrases));
    this.unfinished.delete(take);
    if (end.kind === "failed") {
      this.ports.log?.(`listening failed: ${end.why}`);
      this.showFailed();
    }
    this.hooks.changed();
    if (end.kind === "done" && end.translationFailed) this.hooks.translationFailed();
  }

  private record(): Take {
    const take: Take = {
      listening: new Listening(this.ports, this.language, {
        active: () => this.take === take,
        ready: () => take.sure && this.ports.view.playCue("start"),
        over: () => void (take.sure ? this.stop() : (take.over = true)),
      }),
      sure: false,
      over: false,
      discarded: false,
    };
    this.take = take;
    this.unfinished.add(take);
    this.hooks.changed(); // First the 前台 hears nothing, then the microphone opens.
    take.listening.start();
    return take;
  }

  private confirm(take: Take) {
    if (take.sure) return;
    take.sure = true;
    this.clearFailed();
    // A cue for each press would tell the teacher too early that the 通話 is connected.
    if (take.listening.micReadyAt !== null) this.ports.view.playCue("start");
    this.hooks.changed();
    if (take.over) this.stop();
  }

  private end(discarded: boolean) {
    const take = this.take!;
    this.take = null;
    take.discarded = discarded;
    if (discarded) this.unfinished.delete(take);
    this.stopped.push(take);
    take.listening.stop();
    if (take.sure && take.listening.micReadyAt !== null) this.ports.view.playCue("stop");
    this.hooks.changed();
  }

  private showFailed() {
    this.clearFailed();
    this.failedTimer = this.ports.clock.setTimeout(() => {
      this.failedTimer = null;
      this.hooks.changed();
    }, LISTENING_FAILED_MS);
  }
  private clearFailed() {
    if (this.failedTimer !== null) this.ports.clock.clearTimeout(this.failedTimer);
    this.failedTimer = null;
  }
}
