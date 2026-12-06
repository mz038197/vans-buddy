import type { Sentence, SpeechPort } from "../core/ports";
import type { BuddyLanguage } from "../core/language";

/**
 * The voice for each language of a sentence: the `lang` of the utterance, and the page voices to look for, in order.
 * "en-*" means any English voice. When no voice matches, the page uses the system default voice.
 */
const VOICES: Record<BuddyLanguage, { lang: string; voices: string[] }> = {
  "zh-TW": { lang: "zh-TW", voices: ["zh-TW"] },
  en: { lang: "en-US", voices: ["en-US", "en-*"] },
};

/**
 * The speech port on the 夥伴 page. The page speaks one sentence at a time; the voice queue (core/voice.ts) decides what.
 * Each sentence has an id: the page reports its end with that id, so a late end of an old sentence
 * cannot end the new one.
 * Each sentence uses the voice of its own language: the 夥伴's own text is 繁體中文, and what Claude Code
 * says in a 指令 is in the 夥伴語言 of that 指令.
 */
export class PageVoice implements SpeechPort {
  private nextId = 1;
  private current: { id: number; end: () => void } | null = null;

  constructor(private readonly send: (channel: string, value?: unknown) => void) {}

  speak({ text, language }: Sentence): Promise<void> {
    this.finish();
    const id = this.nextId++;
    return new Promise((end) => {
      this.current = { id, end };
      this.send("buddy:speak", { id, text, ...VOICES[language] });
    });
  }

  stop(): void {
    this.send("buddy:speech-stop");
    this.finish();
  }

  /** The page says that sentence `id` ended by itself. */
  ended(id: number): void {
    if (this.current?.id === id) this.finish();
  }

  private finish() {
    const current = this.current;
    this.current = null;
    current?.end();
  }
}
