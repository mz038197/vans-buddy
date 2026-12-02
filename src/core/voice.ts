import type { SpeechPort } from "./ports";

/** What speaks now and what waits. stop() replaces the whole state. */
interface Waiting {
  /** The sentence that speaks now, or null. */
  sounding: string | null;
  /** The newest 旁白 that waits, or null. */
  narration: string | null;
  /** Results, questions and notices that wait for the current sentence. */
  sentences: string[];
}

const nothing = (): Waiting => ({ sounding: null, narration: null, sentences: [] });

/**
 * The voice queue: it decides what the computer voice (SpeechPort) speaks and when.
 * One sentence speaks at a time; a sentence is never cut by the next one.
 */
export class VoiceQueue {
  private waiting = nothing();

  constructor(private readonly speech: SpeechPort) {}

  /** Speak a 旁白. While a sentence speaks, it waits in the one 旁白 place: a newer 旁白 replaces it. */
  narrate(text: string): void {
    if (this.waiting.sounding !== null) this.waiting.narration = text;
    else this.sound(text);
  }

  /**
   * Speak a result, a question or a notice. It drops the waiting 旁白 and waits for the current sentence.
   * A sentence equal to one that speaks or waits is not queued again.
   */
  say(text: string): void {
    const w = this.waiting;
    w.narration = null;
    if (w.sounding === null) return this.sound(text);
    if (w.sounding !== text && !w.sentences.includes(text)) w.sentences.push(text);
  }

  /** Stop the voice at once and clear what waits. */
  stop(): void {
    this.waiting = nothing();
    this.speech.stop();
  }

  private sound(text: string) {
    const w = this.waiting;
    w.sounding = text;
    void this.speech.speak(text).then(() => {
      if (this.waiting !== w) return; // stopped: the old queue is gone
      w.sounding = null;
      let next = w.sentences.shift();
      if (next === undefined && w.narration !== null) {
        next = w.narration;
        w.narration = null;
      }
      if (next !== undefined) this.sound(next);
    });
  }
}
