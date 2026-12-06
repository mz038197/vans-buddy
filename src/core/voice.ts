import type { Sentence, SpeechPort } from "./ports";

/** What speaks now and what waits. stop() replaces the whole state. */
interface Waiting {
  /** The sentence that speaks now, or null. */
  sounding: Sentence | null;
  /** The newest 旁白 that waits, or null. */
  narration: Sentence | null;
  /** Results, questions and notices that wait for the current sentence. */
  sentences: Sentence[];
}

const nothing = (): Waiting => ({ sounding: null, narration: null, sentences: [] });
const sameSentence = (a: Sentence, b: Sentence) => a.text === b.text && a.language === b.language;

/**
 * The voice queue: it decides what the computer voice (SpeechPort) speaks and when.
 * One sentence speaks at a time; a sentence is never cut by the next one.
 */
export class VoiceQueue {
  private waiting = nothing();

  constructor(private readonly speech: SpeechPort) {}

  /** Speak a 旁白. While a sentence speaks, it waits in the one 旁白 place: a newer 旁白 replaces it. */
  narrate(sentence: Sentence): void {
    if (this.waiting.sounding !== null) this.waiting.narration = sentence;
    else this.sound(sentence);
  }

  /**
   * Speak a result, a question or a notice. It drops the waiting 旁白 and waits for the current sentence.
   * A sentence equal to one that speaks or waits is not queued again.
   */
  say(sentence: Sentence): void {
    const w = this.waiting;
    w.narration = null;
    if (w.sounding === null) return this.sound(sentence);
    if (!sameSentence(w.sounding, sentence) && !w.sentences.some((s) => sameSentence(s, sentence))) w.sentences.push(sentence);
  }

  /** Stop the voice at once and clear what waits. */
  stop(): void {
    this.waiting = nothing();
    this.speech.stop();
  }

  private sound(sentence: Sentence) {
    const w = this.waiting;
    w.sounding = sentence;
    void this.speech.speak(sentence).then(() => {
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
