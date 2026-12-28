// What the 組長 gets to read of a 通話, and when (ADR 0012 「送多少話給組長」). A lecture goes nowhere: only a 派工, an answer of the
// 前台, or the late rest of a sentence sends words.
import type { Clock } from "./ports";
import { NEW_SENTENCE_MS, type Line, type Transcript } from "./transcript";

/** `dispatch`: the 前台 gave a 派工. `answered`: it answered the teacher without one. `rest`: the late rest of a sentence that the 組長 has already. */
export type MessageReason = "dispatch" | "answered" | "rest";
export interface TeamMessage {
  reason: MessageReason;
  /** The words that no message had yet, oldest first. */
  lines: Line[];
  /** The 派工. Only with "dispatch". */
  delegation?: string;
}

/** Words that are older than this are never sent. */
const WINDOW_MS = 120_000;
/** After a 派工, or after the last word of a rest: send when no new words came for this time. */
const SETTLE_MS = 600;
/** But a 派工 waits at most this long. */
const LIMIT_MS = 2000;
/** The 前台 answered, and still there is no 派工. */
const NO_DISPATCH_MS = 2500;

export class TeamMessages {
  private dispatch: { id: string; at: number } | null = null;
  private timer: unknown = null;
  /** When the last words of anybody arrived. */
  private wordsAt = -Infinity;
  /** The messages have all pieces of the 逐字稿 until this one. */
  private sentPieces = 0;
  /** Words before this time go nowhere: 「全部停」 came after them. */
  private dropBeforeMs = -Infinity;
  /** The end of the last sentence of the teacher that was sent. */
  private sentEndMs = -Infinity;

  /**
   * `now`: the time in the 通話. `saidAt`: when the 前台 got words to say, oldest first. `onMessage` gets each message at the time to send it.
   * `onReplaced`: a newer 派工 came before the message of this one, so one message is for both. Or drop() came.
   */
  constructor(
    private readonly clock: Clock,
    private readonly transcript: Transcript,
    private readonly now: () => number,
    private readonly saidAt: readonly number[],
    private readonly events: { onMessage(message: TeamMessage): void; onReplaced(delegation: string): void },
  ) {}

  /** New words are in the 逐字稿. */
  heard(): void {
    this.wordsAt = this.now();
    this.check();
  }

  dispatched(id: string): void {
    if (this.dispatch) this.events.onReplaced(this.dispatch.id);
    this.dispatch = { id, at: this.now() };
    this.check();
  }

  /** The next message has a reason already, and waits only for its time. Words for the students give no reason. */
  get waiting(): boolean {
    return this.next(this.unsent()) !== null;
  }

  /** The teacher stopped all that was said before `beforeMs`. Returns if a message with it had to go out. */
  drop(beforeMs: number): boolean {
    const { waiting, dispatch } = this;
    this.dispatch = null;
    this.dropBeforeMs = beforeMs;
    if (dispatch) this.events.onReplaced(dispatch.id);
    this.check();
    return waiting;
  }

  /** The 通話 is over. Returns if the words of a 派工 did not go out: nobody does them now. */
  close(): boolean {
    this.clock.clearTimeout(this.timer);
    return this.dispatch !== null && this.unsent().some(isTeacher);
  }

  private check() {
    this.clock.clearTimeout(this.timer);
    const lines = this.unsent();
    const next = this.next(lines);
    if (!next) return;
    const wait = next.at - this.now();
    if (wait > 0) return void (this.timer = this.clock.setTimeout(() => this.check(), wait));
    this.sentPieces = this.transcript.pieceCount;
    this.sentEndMs = Math.max(this.sentEndMs, ...lines.filter(isTeacher).map((line) => line.endMs));
    const delegation = this.dispatch?.id;
    this.dispatch = null;
    this.events.onMessage({ reason: next.reason, lines, ...(delegation !== undefined && { delegation }) });
  }

  private unsent(): Line[] {
    return this.transcript.linesAfter(this.sentPieces, Math.max(this.now() - WINDOW_MS, this.dropBeforeMs));
  }

  /** Why and when these lines go to the 組長, or null while there is no reason. */
  private next(lines: Line[]): { reason: MessageReason; at: number } | null {
    const first = lines.find(isTeacher);
    if (this.dispatch) {
      const limit = this.dispatch.at + LIMIT_MS;
      return { reason: "dispatch", at: first ? Math.min(limit, Math.max(this.dispatch.at, this.wordsAt) + SETTLE_MS) : limit };
    }
    if (!first) return null;
    if (first.startMs - this.sentEndMs < NEW_SENTENCE_MS) return { reason: "rest", at: this.wordsAt + SETTLE_MS };
    const answered = this.ownAnswers().some((ms) => ms >= first.startMs);
    return answered ? { reason: "answered", at: this.wordsAt + NO_DISPATCH_MS } : null;
  }

  /**
   * When the 前台 started to speak by itself. The first sentence after the 前台 got words passes them on, together with what the
   * 前台 adds before the teacher speaks again. It does not answer the teacher, so it must not send a lecture to the 組長.
   */
  private ownAnswers(): number[] {
    const own: number[] = [];
    let before = -Infinity;
    let passesOn = false;
    for (const { who, startMs } of this.transcript.linesAfter(0, this.now() - WINDOW_MS)) {
      if (who === "teacher") passesOn = false;
      else {
        passesOn ||= this.saidAt.some((ms) => ms > before && ms <= startMs);
        before = startMs;
        if (!passesOn) own.push(startMs);
      }
    }
    return own;
  }
}

export const isTeacher = (line: Line) => line.who === "teacher";
