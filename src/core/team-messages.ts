// What the 組長 gets to read of a 通話, and when (ADR 0012 「送多少話給組長」). A lecture goes nowhere: only a 派工, an answer of the
// 前台, or the late rest of a sentence sends words.
import { HANG_UP, NEW_CONVERSATION, NEXT_PAGE, PREVIOUS_PAGE, STOP_VIDEO } from "./fixed-phrases";
import type { Clock } from "./ports";
import { NEW_SENTENCE_MS, type Line, type TeacherSentence, type Transcript } from "./transcript";

/** `dispatch`: the 前台 gave a 派工. `answered`: it answered the teacher without one. `rest`: the late rest of a sentence that the 組長 has already. */
export type MessageReason = "dispatch" | "answered" | "rest";
export interface TeamMessage {
  reason: MessageReason;
  /** The words that no message had yet, oldest first. */
  lines: Line[];
  /** The 派工. Only with "dispatch". */
  delegation?: string;
  /** A 派工, but the echo rule left out a sentence that is newer than the words of the teacher. So maybe the teacher said something. */
  maybeEcho?: true;
}

/** Words that are older than this are never sent. */
const WINDOW_MS = 120_000;
/** After a 派工, or after the last word of a rest: send when no new words came for this time. */
const SETTLE_MS = 600;
/** But a 派工 waits at most this long. */
const LIMIT_MS = 2000;
/** The owner of the 派工 decides at the same limit, so a 派工 that can be for 「不要看了」 waits a little longer for that. */
const DECIDE_MS = 100;
/** The 前台 answered, and still there is no 派工. */
const NO_DISPATCH_MS = 2500;
/** A 派工 comes at most this long after the last word that it is for (VC-329). */
const SOON_MS = 1400;

interface WaitingDispatch { readonly id: string; readonly at: number }

export class TeamMessages {
  /** The 派工 that no message had yet, oldest first. The newest can be for 「下一頁」, and then the words before it still go with the one before. */
  private dispatches: WaitingDispatch[] = [];
  private timer: unknown = null;
  /** When the last words of anybody arrived. */
  private wordsAt = -Infinity;
  /** The messages have all pieces of the 逐字稿 until this one. */
  private sentPieces = 0;
  /** Words before this time go nowhere: 「全部停」 came after them. */
  private dropBeforeMs = -Infinity;
  /** The end of the last sentence of the teacher that was sent. */
  private sentEndMs = -Infinity;
  /** Nobody knows yet if these 派工 are for something that the 夥伴 does itself. */
  private readonly undecided = new Set<string>();
  /** The 夥伴 does these sentences itself, so they go nowhere. */
  private leftOut: TeacherSentence[] = [];
  private echoTimer: unknown = null;
  /** onMaybeEcho() told of each echo in the pieces until this one. */
  private echoPieces = 0;
  /** The time of the last 派工, when its message had no words of the teacher and no echo. They can come later. */
  private emptyAt: number | null = null;

  /**
   * `now`: the time in the 通話. `saidAt`: when the 前台 got words to say, oldest first. `onMessage` gets each message at the time to send it.
   * `onReplaced`: a newer 派工 came before the message of this one, so one message is for both. Or drop() came.
   * `onMaybeEcho`: a 派工 was maybe for a sentence that the echo rule left out, and no message tells of it.
   * `awaitsAnswer`: can words from this time be the answer that the 組長 waits for?
   * `maybeStopsVideo`: can the teacher say 「不要看了」 about the 視訊 now?
   */
  constructor(
    private readonly clock: Clock,
    private readonly transcript: Transcript,
    private readonly now: () => number,
    private readonly saidAt: readonly number[],
    private readonly events: { onMessage(message: TeamMessage): void; onReplaced(delegation: string): void; onMaybeEcho(): void; awaitsAnswer(startMs: number): boolean; maybeStopsVideo(): boolean },
  ) {}

  /** New words are in the 逐字稿. */
  heard(): void {
    this.wordsAt = this.now();
    this.check();
  }

  dispatched(id: string): void {
    this.dispatches.push({ id, at: this.now() });
    this.undecided.add(id);
    this.check();
  }

  /** The 夥伴 does nothing itself for this 派工. */
  decided(id: string): void {
    this.undecided.delete(id);
    this.check();
  }

  /**
   * The 夥伴 did this sentence itself, without a 派工. When one comes for it, take() gets it. `findDispatch` looks for one that is here
   * already. It runs before the next message: without this sentence, that 派工 would go out alone or with a lecture.
   */
  leaveOut(sentence: TeacherSentence, findDispatch: () => void): void {
    this.leftOut.push(sentence);
    findDispatch();
    this.check();
  }

  /** The 夥伴 does this sentence itself. Its 派工 has nothing for the 組長. What had a reason before it still goes, and does not wait longer for it. */
  take(id: string, sentence: TeacherSentence): void {
    this.undecided.delete(id);
    this.leftOut.push(sentence);
    this.dispatches = this.dispatches.filter((one) => one.id !== id);
    this.wordsAt = Math.min(this.wordsAt, sentence.startMs);
    // A decided 派工 without new words was for a sentence that went out before. An undecided one can still get its words.
    if (!this.unsent().some(isTeacher)) {
      const gone = this.dispatches.filter((one) => !this.undecided.has(one.id));
      this.noMessageFor(gone, sentence);
      this.replaceAll(gone);
    }
    this.check();
  }

  /** The 夥伴 could not do it, so it goes to the 組長 now, also after the 通話. Not when the teacher stopped all after it, or started a new 對話. */
  giveBack(delegation: string, sentence: TeacherSentence): void {
    if (sentence.startMs < this.dropBeforeMs) return;
    const line: Line = { who: "teacher", text: sentence.text, startMs: sentence.startMs, endMs: sentence.endMs };
    // The other lines wait for their own 派工.
    if (this.dispatches.length) return this.events.onMessage({ reason: "dispatch", lines: [line], delegation });
    this.leftOut = this.leftOut.filter((one) => one !== sentence);
    const lines = this.unsent();
    if (!lines.some((one) => isTeacher(one) && one.startMs === line.startMs)) lines.push(line);
    this.send("dispatch", lines.sort((a, b) => a.startMs - b.startMs), delegation);
  }

  /** The teacher ended the 通話 with this sentence. Call it before close(). */
  hangUp(sentence: TeacherSentence): void {
    this.leftOut.push(sentence);
    if (this.unsent().some(isTeacher)) return;
    this.noMessageFor(this.dispatches, sentence);
    // It was for this sentence.
    this.replaceAll(this.dispatches);
  }

  /** These 派工 get no message. One that came before the sentence can be for something that the echo rule left out. */
  private noMessageFor(gone: WaitingDispatch[], { startMs }: TeacherSentence) {
    if (gone.some(({ at }) => at < startMs && this.maybeFor(at, []))) this.tellEcho();
  }

  /** A 派工 waits for its words, and maybe the echo rule left them out. So maybe the teacher does not agree any more, and nobody knows it yet. */
  get maybeNo(): boolean {
    const lines = this.unsent().filter((line) => !mayBeOwn(line));
    return this.dispatches.some(({ at }) => this.maybeFor(at, lines));
  }

  /** The next message has a reason already, and waits only for its time. Words for the students give no reason. */
  get waiting(): boolean {
    return this.next(this.unsent()) !== null;
  }

  /** The teacher stopped all that was said before `beforeMs`. Returns if a message with it had to go out. */
  drop(beforeMs: number): boolean {
    const { waiting } = this;
    this.dropBeforeMs = beforeMs;
    this.replaceAll(this.dispatches);
    this.check();
    return waiting;
  }

  /** The 通話 is over. What has a reason to go out goes now, because nothing comes after it. */
  close(): void {
    this.check(true);
  }

  /** Nobody waits for a message for these 派工 any more. */
  private replaceAll(gone: WaitingDispatch[]) {
    this.dispatches = this.dispatches.filter((one) => !gone.includes(one));
    for (const { id } of gone) this.events.onReplaced(id);
  }

  private check(atOnce = false) {
    this.clock.clearTimeout(this.timer);
    this.checkLateEcho(atOnce);
    const lines = this.unsent();
    const next = this.next(lines);
    if (!next || (!atOnce && this.undecided.size && lines.some(mayBeOwn))) return;
    const wait = next.at - this.now();
    if (wait > 0 && !atOnce) return void (this.timer = this.clock.setTimeout(() => this.check(), wait));
    const dispatch = this.dispatches.pop();
    this.replaceAll(this.dispatches);
    this.send(next.reason, lines, dispatch?.id, dispatch?.at);
  }

  /** The words of a 派工 can come after its message. When the echo rule leaves them out, they are no reason for another message. */
  private checkLateEcho(atOnce: boolean) {
    this.clock.clearTimeout(this.echoTimer);
    if (this.emptyAt === null || this.dispatches.length || !this.maybeFor(this.emptyAt, this.unsent())) return;
    const wait = this.wordsAt + SETTLE_MS - this.now();
    if (wait > 0 && !atOnce) this.echoTimer = this.clock.setTimeout(() => this.checkLateEcho(false), wait);
    else this.tellEcho();
  }

  private tellEcho() {
    this.echoPieces = this.transcript.pieceCount;
    this.emptyAt = null;
    this.events.onMaybeEcho();
  }

  /** Is the 派工 of this time maybe for a sentence that the echo rule left out? */
  private maybeFor(at: number, lines: Line[]): boolean {
    return this.maybeAnswers(lines).some(({ startMs, endMs }) => startMs <= at && at - endMs <= SOON_MS);
  }

  /** What the echo rule left out and can be an answer. With new words of the teacher in `lines`, only an answer to a question that came after them. */
  private maybeAnswers(lines: Line[]): Line[] {
    const last = lines.filter(isTeacher).at(-1);
    const echoes = this.transcript.echoesAfter(Math.max(this.sentPieces, this.echoPieces), this.fromMs, this.leftOut);
    return last && this.events.awaitsAnswer(last.startMs) ? [] : echoes.filter(({ startMs }) => !last || this.events.awaitsAnswer(startMs));
  }

  /** `at`: the time of the 派工. */
  private send(reason: MessageReason, lines: Line[], delegation?: string, at: number | null = null) {
    const maybeEcho = reason === "dispatch" && this.maybeAnswers(lines).length > 0;
    this.emptyAt = maybeEcho || lines.some(isTeacher) ? null : at;
    this.sentPieces = this.transcript.pieceCount;
    this.sentEndMs = Math.max(this.sentEndMs, ...lines.filter(isTeacher).map((line) => line.endMs));
    this.events.onMessage({ reason, lines, ...(delegation !== undefined && { delegation }), ...(maybeEcho && { maybeEcho }) });
  }

  /** Older words go nowhere. */
  private get fromMs(): number {
    return Math.max(this.now() - WINDOW_MS, this.dropBeforeMs);
  }

  private unsent(): Line[] {
    const lines = this.transcript.linesAfter(this.sentPieces, this.fromMs, this.leftOut);
    // With more words, it is another sentence.
    return lines.filter((line) => !isTeacher(line) || !this.leftOut.some((one) => one.startMs === line.startMs && line.endMs <= one.endMs));
  }

  /** Why and when these lines go to the 組長, or null while there is no reason. */
  private next(lines: Line[]): { reason: MessageReason; at: number } | null {
    const first = lines.find(isTeacher);
    const dispatch = this.dispatches.at(-1);
    if (dispatch) {
      const limit = dispatch.at + LIMIT_MS;
      // Its words can still come. If they are 「不要看了」, the lecture before them must not go out.
      if (this.undecided.has(dispatch.id) && this.events.maybeStopsVideo()) return { reason: "dispatch", at: limit + DECIDE_MS };
      return { reason: "dispatch", at: first ? Math.min(limit, Math.max(dispatch.at, this.wordsAt) + SETTLE_MS) : limit };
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
/** The 夥伴 can do this whole line itself. */
const mayBeOwn = (line: Line) => isTeacher(line) && [HANG_UP, NEW_CONVERSATION, NEXT_PAGE, PREVIOUS_PAGE, STOP_VIDEO].some((command) => command.find(line.text) !== null);
