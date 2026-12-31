// Which words of a 通話 go on to the 大腦, and when (ADR 0014). A lecture goes nowhere while the 大腦 has nothing to do: only a 派工 or the
// late rest of a sentence sends words. While it has something, all that the teacher says goes to Jev, because it can be a stop.
import { HANG_UP, NEW_CONVERSATION, NEXT_PAGE, PREVIOUS_PAGE, STOP, STOP_ALL } from "./fixed-phrases";
import type { Clock } from "./ports";
import { NEW_SENTENCE_MS, type Line, type TeacherSentence, type Transcript } from "./transcript";

/** `dispatch`: the 前台 gave a 派工. `heard`: sentences without a 派工. It can still come. `rest`: the late rest of a sentence that went out with its 派工. */
export type MessageReason = "dispatch" | "heard" | "rest";
export interface TeamMessage {
  reason: MessageReason;
  /** The words that no message had yet, oldest first. With "heard" only those that Jev did not get yet, and the next message has them again. */
  lines: Line[];
  /** The 派工. Only with "dispatch". */
  delegation?: string;
  /** When the 派工 came, in the 通話. Only with "dispatch", and not when the 夥伴 gave it back. */
  dispatchedMs?: number;
  /** A 派工, but the echo rule left out a sentence that is newer than the words of the teacher. So maybe the teacher said something. */
  maybeEcho?: true;
}

/** Words that are older than this are never sent. */
const WINDOW_MS = 120_000;
/** After a 派工, or after the last word of a rest: send when no new words came for this time. */
const SETTLE_MS = 600;
/** But a 派工 waits at most this long. */
const LIMIT_MS = 2000;
/** Without a 派工: send when the teacher said nothing for this time, because a teacher who thinks makes pauses (VC-812). An estimate. */
const PAUSE_MS = 2000;
/** A 派工 comes at most this long after the last word that it is for (VC-329). */
const SOON_MS = 1400;

interface WaitingDispatch { readonly id: string; readonly at: number }

export class TeamMessages {
  /** The 派工 that no message had yet, oldest first. The newest can be for 「下一頁」, and then the words before it still go with the one before. */
  private dispatches: WaitingDispatch[] = [];
  private timer: unknown = null;
  /** When the last words of anybody arrived. */
  private wordsAt = -Infinity;
  /** When the last words of the teacher arrived. */
  private teacherAt = -Infinity;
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
  /** The start and the text of each sentence that went out as "heard". */
  private readonly heardAt = new Map<number, string>();
  /** The time of the last 派工, when its message had no words of the teacher and no echo. They can come later. */
  private emptyAt: number | null = null;

  /**
   * `now`: the time in the 通話. `onMessage` gets each message at the time to send it.
   * `onReplaced`: a newer 派工 came before the message of this one, so one message is for both. Or drop() came.
   * `onMaybeEcho`: a 派工 was maybe for a sentence that the echo rule left out, and no message tells of it.
   * `awaitsAnswer`: can words from this time be the answer that a 組員 waits for?
   * `watches`: the 大腦 has something that the teacher can stop or change.
   */
  constructor(
    private readonly clock: Clock,
    private readonly transcript: Transcript,
    private readonly now: () => number,
    private readonly events: { onMessage(message: TeamMessage): void; onReplaced(delegation: string): void; onMaybeEcho(): void; awaitsAnswer(startMs: number): boolean; watches(): boolean },
  ) {}

  /** New words are in the 逐字稿. */
  heard(who: Line["who"]): void {
    this.wordsAt = this.now();
    if (who === "teacher") this.teacherAt = this.wordsAt;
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

  /** The 夥伴 does this sentence itself. Its 派工 has nothing for the 大腦. What had a reason before it still goes. With a 派工 it does not wait longer for this sentence; without one, the 2 seconds start again. */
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

  /** The 夥伴 could not do it, so it goes to the 大腦 now, also after the 通話. Not when the teacher stopped all after it, or started a new 對話. */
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

  /** The teacher stopped all that was said before `beforeMs`. Returns if a 派工 for it waited. One that came later can be for the stop itself. */
  drop(beforeMs: number): boolean {
    const waiting = this.dispatches.some(({ at }) => at < beforeMs) && this.unsent().some((line) => isTeacher(line) && line.startMs < beforeMs);
    this.dropBeforeMs = beforeMs;
    this.replaceAll(this.dispatches);
    this.check();
    return waiting;
  }

  /** How long the teacher said nothing. */
  get quietMs(): number {
    return this.now() - this.teacherAt;
  }

  /** What has a reason to go out goes now, but not while the 夥伴 maybe does it itself. */
  sendNow(): void {
    if (!this.undecided.size) this.check(true);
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
    if (next.reason === "heard") {
      const heard = this.unheard(lines);
      for (const line of heard) this.heardAt.set(line.startMs, line.text);
      return this.events.onMessage({ reason: "heard", lines: heard });
    }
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
    this.events.onMessage({ reason, lines, ...(delegation !== undefined && { delegation }), ...(at !== null && { dispatchedMs: at }), ...(maybeEcho && { maybeEcho }) });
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

  /** Sentences for Jev that did not go out yet, or that have more words now. The 夥伴 does the fixed ones itself. */
  private unheard(lines: Line[]): Line[] {
    if (!this.events.watches()) return [];
    return lines.filter((line) => isTeacher(line) && this.heardAt.get(line.startMs) !== line.text && !mayBeOwn(line) && !STOP.find(line.text) && !STOP_ALL.find(line.text));
  }

  /** Why and when these lines go out, or null while there is no reason. */
  private next(lines: Line[]): { reason: MessageReason; at: number } | null {
    const first = lines.find(isTeacher);
    const dispatch = this.dispatches.at(-1);
    if (dispatch) {
      const limit = dispatch.at + LIMIT_MS;
      const last = lines.filter(isTeacher).at(-1);
      // Jev has the answer for these words already. When they are old, the 派工 is maybe for words that still come.
      if (last && this.heardAt.get(last.startMs) === last.text) return { reason: "dispatch", at: dispatch.at - last.endMs > SOON_MS ? limit : Math.max(dispatch.at, this.wordsAt + SETTLE_MS) };
      return { reason: "dispatch", at: first ? Math.min(limit, Math.max(dispatch.at, this.wordsAt) + SETTLE_MS) : limit };
    }
    if (!first) return null;
    if (first.startMs - this.sentEndMs < NEW_SENTENCE_MS) return { reason: "rest", at: this.wordsAt + SETTLE_MS };
    return this.unheard(lines).length ? { reason: "heard", at: this.teacherAt + PAUSE_MS } : null;
  }
}

export const isTeacher = (line: Line) => line.who === "teacher";
/** The 夥伴 can do this whole line itself. */
const mayBeOwn = (line: Line) => isTeacher(line) && [HANG_UP, NEW_CONVERSATION, NEXT_PAGE, PREVIOUS_PAGE].some((command) => command.find(line.text) !== null);
