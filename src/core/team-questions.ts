// The question of the 組長 that waits for the teacher (ADR 0012). The 組長 reads the answer itself: nothing here judges words.
import type { Clock } from "./ports";
import { TEXT } from "./text";

/** No answer in this time means 不同意 (ADR 0012). */
const ANSWER_LIMIT_MS = 10 * 60_000;

/** `Talk`: one 通話. */
interface OpenQuestion<Talk> {
  readonly talk: Talk;
  readonly text: string;
  /** The number of the message that it belongs to. */
  readonly about: number;
  /** When the 前台 got it, in `talk`. */
  readonly askedMs: number;
  /** The 組長 got words that the teacher said after that. */
  replied: boolean;
  readonly timer: unknown;
}

export class TeamQuestions<Talk> {
  /** One at a time. */
  private open: OpenQuestion<Talk> | null = null;

  /** `tell` gives the 組長 a text to read. */
  constructor(private readonly clock: Clock, private readonly tell: (text: string) => void) {}

  /** Why the 組長 must not ask about message `about` now, or null. A 通話 that is over holds back no question of the next one. */
  refuse(talk: Talk, about: number): string | null {
    const { open } = this;
    if (open?.talk !== talk || (open.about === about && open.replied)) return null;
    return TEXT.questionWaits(open.text, open.about);
  }

  /** The 前台 got this question. */
  asked(talk: Talk, about: number, text: string, askedMs: number): void {
    this.end();
    const timer = this.clock.setTimeout(() => {
      this.end();
      this.tell(TEXT.questionTimeout(text, about));
    }, ANSWER_LIMIT_MS);
    this.open = { talk, about, text, askedMs, replied: false, timer };
  }

  /** When the 前台 got the question that is open in `talk`, or null. */
  askedMs(talk: Talk): number | null {
    return this.open?.talk === talk ? this.open.askedMs : null;
  }

  /** The 組長 gets words that the teacher started to say at `startMs`. */
  told(talk: Talk, startMs: number): void {
    if (this.open?.talk === talk && startMs >= this.open.askedMs) this.open.replied = true;
  }

  /** The 組長 goes on with the work. After words of the teacher, this means that it read the answer. `about`: only for this message. */
  goesOn(about = this.open?.about): void {
    if (this.open?.replied && this.open.about === about) this.end();
  }

  private end() {
    this.clock.clearTimeout(this.open?.timer);
    this.open = null;
  }
}
