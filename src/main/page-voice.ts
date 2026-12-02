import type { SpeechPort } from "../core/ports";

/**
 * The speech port on the 夥伴 page. The page speaks one sentence at a time; the voice queue (core/voice.ts) decides what.
 * Each sentence has an id: the page reports its end with that id, so a late end of an old sentence
 * cannot end the new one.
 */
export class PageVoice implements SpeechPort {
  private nextId = 1;
  private current: { id: number; end: () => void } | null = null;

  constructor(private readonly send: (channel: string, value?: unknown) => void) {}

  speak(text: string): Promise<void> {
    this.finish();
    const id = this.nextId++;
    return new Promise((end) => {
      this.current = { id, end };
      this.send("buddy:speak", { id, text });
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
