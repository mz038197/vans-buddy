// 反問 and 確認點 of the 新版 (ADR 0007, 0008): the 前台 reads a question aloud, and the teacher answers with a 派工.
// The words of the teacher are never enough without a 派工: the microphone is open, so a 「好」 for a student is heard too.
import type { BuddyPorts } from "./ports";
import { NEXT_PAGE, PREVIOUS_PAGE } from "./fixed-phrases";
import { isLongEnough, isReading, isWholeReading } from "./read-aloud";
import { classifyAnswer, isPlainYes, NOT_CLEAR, type TeacherAnswer, type TeacherQuestion, type Verdict } from "./teacher-question";
import { TEXT } from "./text";
import type { TeacherSentence, Transcript } from "./transcript";

/** A question waits this long, from the moment that the teacher could first see or hear it (ADR 0008). */
export const CALL_ANSWER_LIMIT_MS = 10 * 60_000;
/** An answer that is on its way at that moment still counts. The 夥伴 looks again after LOOK_MS, at most this long. */
const ON_ITS_WAY_MS = 20_000;
const LOOK_MS = 500;
/** The 前台 said something, and no 派工 came for this time: ask again. A 派工 comes at most 1400 after the words. */
const NO_DISPATCH_MS = 3000;
/** What the 前台 starts to say this soon after a 派工, or after it got other words to say, belongs to that. */
const BELONGS_MS = 5000;
/** In one 通話, the 夥伴 asks again without any 派工 at most this many times. The bubble still shows the question. */
const MAX_SILENT_ASKS = 3;
/** The same, when the teacher said other words before the answer, or when the judge failed. A lecture has such words all the time. */
const MAX_UNSURE_ASKS = 3;
/** After those, the 夥伴 asks a permission request again only when the teacher was quiet for this time before the answer: then it is not the lecture. */
const QUIET_BEFORE_MS = 5000;

/** What the judge read in an answer. `failed`: the model failed or was too slow, so nobody read it. */
type Judged = Verdict | "failed";

/** The connected 通話, for the questions and the 待回報. All its times count from its start, as in the events. */
export interface QuestionCall {
  readonly transcript: Transcript;
  now(): number;
  frontSpeaks(): boolean;
}

export interface QuestionEvents<Source> {
  /** Let the 前台 read the question aloud. `source`: the 派工 that it belongs to. */
  onAsk(source: Source, text: string): void;
  /** Another question is open now, or none. */
  onChange(): void;
  /** Can a 派工 that is at work now still become an answer? */
  answering(): boolean;
  /** The 前台 must not speak now. speakAgain() tells the end of this. */
  quiet(): boolean;
}

/** One question. `readBy`: the 大腦 reads the answers to its own questions, the model of the router those of a permission request. */
export interface CallQuestion<Source> {
  /** The question itself, for the models. */
  readonly question: string;
  /** With the name of its 指令, for the teacher. */
  readonly text: string;
  readonly kind: TeacherQuestion["kind"];
  readonly readBy: "brain" | "judge";
  readonly source: Source;
  /** Ends it one time. Later calls do nothing. */
  end(answer: TeacherAnswer): void;
}

/**
 * Words of a 派工 that came while `question` was open. `heard`: the teacher said them after the question was read aloud.
 * `before`: what the teacher said before the answer, and the question was not read again after it. It can be a condition, or the lecture.
 * `others`: the earlier 派工. `noCommand`: the small model did not make a 指令 of it. `judged`: what the judge read in it, for a permission request.
 */
export interface PossibleAnswer<Source> {
  readonly question: CallQuestion<Source>;
  readonly heard: boolean;
  readonly sentence?: TeacherSentence;
  readonly before: TeacherSentence[];
  readonly others: PossibleAnswer<Source>[];
  noCommand?: true;
  judged?: { words: string; verdict: Promise<Judged> };
}

/** How often the 夥伴 asked the open question in this 通話. `unsure`: how often because of other words before the answer, or because the answer judge failed. `firstMs` and `lastMs`: when. `opening`: only the start of the 通話 had it. */
interface Asked { times: number; silent: number; unsure: number; firstMs: number; lastMs: number; readMs: number | null; opening?: true }

export class CallQuestions<Source> {
  private waiting: CallQuestion<Source>[] = [];
  private current: CallQuestion<Source> | null = null;
  private call: QuestionCall | null = null;
  private asked: Asked | null = null;
  /** The question that the next 通話 starts with. */
  private opened: CallQuestion<Source> | null = null;
  /** The open question waits here while the 前台 must not speak. The teacher did not hear it, so nothing answers it yet. */
  private unsaid: (() => void) | null = null;
  /** What the 前台 starts to say before this belongs to a 派工 or to other words that it got. */
  private belongsMs = -Infinity;
  private limitTimer: unknown = null;
  private checkTimer: unknown = null;
  /** The newest answer that the model judges. A newer answer replaces an older one. */
  private judging: object | null = null;
  /** The 派工 since the question is open in this 通話. */
  private dispatched: PossibleAnswer<Source>[] = [];

  constructor(private readonly ports: Pick<BuddyPorts, "clock" | "answerJudge" | "log">, private readonly events: QuestionEvents<Source>) {}

  /** The question that waits for the teacher now. The others wait for its end. */
  get open(): CallQuestion<Source> | null {
    return this.current;
  }

  /** `about`: the 指令 of the question, in the words of the teacher. */
  ask({ question, kind, signal }: TeacherQuestion, about: string, source: Source, readBy: CallQuestion<Source>["readBy"]): Promise<TeacherAnswer> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(CANCELLED);
      const onAbort = () => one.end(CANCELLED);
      const one: CallQuestion<Source> = {
        question, kind, source, readBy, text: TEXT.questionAbout(about, question),
        end: (answer) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(answer);
          this.over(one);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(one);
      if (!this.current) this.next();
    });
  }

  /** Nobody waits for an answer any more: the 大腦 stopped, or its 指令 is over. */
  cancelAll(): void {
    const all = [...this.waiting, ...(this.current ? [this.current] : [])];
    this.waiting = [];
    for (const one of all) one.end(CANCELLED);
  }

  /** A 通話 starts. Its 前台 gets this question with the start, and reads it first. */
  opening(): string | null {
    this.opened = this.current;
    return this.current?.text ?? null;
  }
  /** The 前台 did not read the open question aloud in this 通話. */
  get unread(): boolean {
    return this.current !== null && this.readAloud() === null;
  }

  /** The teacher did not hear the open question to its end until now. The words can come before the voice ends. */
  get unheard(): boolean {
    const readMs = this.readAloud();
    return this.current !== null && (readMs === null || (this.call !== null && readMs > this.call.now()));
  }

  /** A 通話 connected. A question that came after its start is new for the 前台. */
  connected(call: QuestionCall): void {
    this.call = call;
    this.belongsMs = -Infinity;
    this.asked = null;
    this.dispatched = [];
    if (this.current && this.current === this.opened) {
      this.asked = { times: 1, silent: 0, unsure: 0, firstMs: 0, lastMs: 0, readMs: null, opening: true };
      this.frontSpoke();
    } else this.pose();
  }
  /** The 通話 is over. The open question waits for the next one, and its time goes on. */
  disconnected(): void {
    this.call = null;
    this.asked = null;
    this.opened = null;
    this.unsaid = null;
    this.ports.clock.clearTimeout(this.checkTimer);
  }

  /** The 前台 may speak again. Returns true when the question waited for this. */
  speakAgain(): boolean {
    const { unsaid } = this;
    this.unsaid = null;
    unsaid?.();
    return unsaid !== null;
  }

  /** The 前台 said something, or its voice stopped. */
  frontSpoke(): void {
    this.ports.clock.clearTimeout(this.checkTimer);
    if (this.asked) this.checkTimer = this.ports.clock.setTimeout(() => this.checkDispatch(), NO_DISPATCH_MS);
  }
  /** The 前台 gave a 派工 at `atMs`, or it got other words to say. So what it says next is not an answer that got lost. */
  expectWords(atMs: number, dispatch = false): void {
    this.belongsMs = Math.max(this.belongsMs, atMs + BELONGS_MS);
    if (dispatch && this.asked) this.asked.silent = 0;
  }

  /**
   * Words of a 派工 came. Can they answer the open question? `sentences`: the sentence of the 派工, and before it those without one.
   * Ask this at once, because the teacher can hang up before the small model read the words.
   */
  possibleAnswer(sentences: TeacherSentence[]): PossibleAnswer<Source> | undefined {
    const question = this.current;
    if (!question) return undefined;
    const readMs = this.readAloud();
    const sentence = sentences.at(-1);
    const heard = readMs !== null && sentence !== undefined && sentence.startMs > readMs;
    const one: PossibleAnswer<Source> = { question, heard, sentence, before: sentence ? this.saidBefore(sentence.startMs) : [], others: this.dispatched };
    this.dispatched = [...this.dispatched, one];
    return one;
  }

  /**
   * What the teacher said before `toMs`, since the 前台 got the question, without page turns. Only a reading of the whole
   * question clears what ended before that reading: then the teacher answers again. Other words of the 前台 clear nothing.
   */
  private saidBefore(toMs: number): TeacherSentence[] {
    const { call, asked, current } = this;
    if (!call || !asked || !current) return [];
    const front = call.transcript.front(asked.firstMs);
    let fromMs = asked.firstMs;
    front.forEach((f, i) => {
      if (f.endMs > toMs) return;
      if (isWholeReading(current.question, current.text, f.text)) fromMs = f.startMs;
      else if (i > 0 && isWholeReading(current.question, current.text, front[i - 1].text + f.text)) fromMs = front[i - 1].startMs;
    });
    // An unclear sentence can be an echo. It counts only with a 「不要」 that is not from the question.
    const noInQuestion = classifyAnswer(current.text) === "disagree";
    return call.transcript
      .between(fromMs, toMs)
      .filter((s) => s.text && (!s.unclear || (!noInQuestion && classifyAnswer(s.text) === "disagree")) && !s.says(NEXT_PAGE) && !s.says(PREVIOUS_PAGE));
  }

  /** The small model says that it is an answer. `words`: exactly as heard. `source`: the 派工 of the answer. */
  async answer(one: PossibleAnswer<Source>, words: string, source: Source): Promise<void> {
    const { question: to, others } = one;
    one.noCommand = true;
    if (to !== this.current) return;
    if (to.readBy === "judge") one.judged = { words, verdict: this.judge(to.question, words) };
    if (!one.heard) return this.askAgain(source);
    const said = one.before.filter((s) => !isPlainYes(s.text));
    if (!one.judged) {
      // The small model reads the 派工 in their order. So the earlier ones that did not come back here are a 指令. With a 「不要」, it can be wrong.
      const commands = others.flatMap(({ noCommand, sentence }) => (noCommand || !sentence ? [] : [sentence]));
      const before = said.map((s) => s.text).filter((text, i) => classifyAnswer(text) === "disagree" || !commands.some((c) => c.startMs <= said[i].endMs && said[i].startMs <= c.endMs));
      const extra = before.length ? { before } : {};
      if (to.kind === "ask_back") return to.end({ kind: "reply", text: words, ...extra });
      // A 「不要」 before the answer to a 確認點 makes it unclear. After some times, the 大腦 gets all the words and reads them itself.
      if (before.some((text) => classifyAnswer(text) === "disagree") && this.mayAskOver()) return this.askAgain(source);
      return to.end({ kind: "confirm_reply", text: words, ...extra });
    }
    const mine = (this.judging = {});
    const verdict = await one.judged.verdict;
    // An earlier 同意 is no condition. Each other sentence can be one, also when it is a 指令.
    const agreed = new Set<string>();
    if (verdict === "agree") for (const { judged } of others) if (judged && (await judged.verdict) === "agree") agreed.add(judged.words);
    if (mine !== this.judging) return;
    this.judging = null;
    if (verdict === "agree") {
      // The tool is allowed or not, with no place for a condition. So 同意 counts only when no other words came before it.
      const before = said.filter((s) => !agreed.has(s.text));
      if (!before.length) to.end({ kind: "agree" });
      else if (this.mayAskOver(one.sentence!.startMs - before.at(-1)!.endMs)) this.askAgain(source);
    } else if (verdict === "disagree") to.end({ kind: "disagree", reason: "said" });
    // Nobody read a failed answer. Ask again, but not without end: after that, the question stays open until its time limit.
    else if (verdict === "unclear" || this.mayAskOver()) this.askAgain(source);
  }

  /** Counts one more time that the 夥伴 asks because of other words before the answer, or because the judge failed. False: it was too often, and the teacher was not quiet for long enough. */
  private mayAskOver(quietMs = 0): boolean {
    return this.asked === null || ++this.asked.unsure <= MAX_UNSURE_ASKS || quietMs >= QUIET_BEFORE_MS;
  }

  /** It is not sure what the teacher answered. Never guess. `unread`: its words, when the small model could not read them. */
  askAgain(source: Source, unread?: PossibleAnswer<Source>): void {
    if (unread) unread.noCommand = true;
    this.pose(NOT_CLEAR, source);
  }

  /** The model reads the answer. When it fails, nobody read it: the 夥伴 never guesses with the word list (VC-334). */
  private async judge(question: string, words: string): Promise<Judged> {
    try {
      return await this.ports.answerJudge.judge(question, words);
    } catch (err) {
      this.ports.log?.(`answer judge failed: ${err instanceof Error ? err.message : String(err)}`);
      return "failed";
    }
  }

  private next() {
    this.current = this.waiting.shift() ?? null;
    this.asked = null;
    this.dispatched = [];
    this.unsaid = null;
    this.judging = null;
    this.ports.clock.clearTimeout(this.limitTimer);
    this.ports.clock.clearTimeout(this.checkTimer);
    if (this.current) {
      this.limitTimer = this.ports.clock.setTimeout(() => this.limitReached(0), CALL_ANSWER_LIMIT_MS);
      this.pose();
    }
    this.events.onChange();
  }

  private over(one: CallQuestion<Source>) {
    this.waiting = this.waiting.filter((w) => w !== one);
    if (one === this.current) this.next();
  }

  private limitReached(lateMs: number) {
    if (lateMs < ON_ITS_WAY_MS && (this.judging || this.events.answering())) {
      this.limitTimer = this.ports.clock.setTimeout(() => this.limitReached(lateMs + LOOK_MS), LOOK_MS);
    } else this.current?.end({ kind: "disagree", reason: "timeout" });
  }

  private pose(first = "", source = this.current?.source) {
    if (!this.call || !this.current || source === undefined) return;
    if (this.events.quiet()) {
      this.unsaid = () => this.pose(first, source);
      return;
    }
    const now = this.call.now();
    // An answer can come after the first time that the teacher heard the question, also when the 夥伴 asks again now.
    const readMs = this.readAloud();
    this.asked = { times: (this.asked?.times ?? 0) + 1, silent: this.asked?.silent ?? 0, unsure: this.asked?.unsure ?? 0, firstMs: this.asked?.firstMs ?? now, lastMs: now, readMs };
    this.events.onAsk(source, first + this.current.text);
  }

  /**
   * When the 前台 had read the question aloud in this 通話, or null. No event tells this, so it compares the words.
   * The 前台 can use other words, for example in English. Then the length decides, but only after the 夥伴 asked again:
   * before that, the words can be a 旁白 that the 前台 had to say first.
   */
  private readAloud(): number | null {
    const { asked } = this;
    if (!asked) return null;
    return (asked.readMs ??= this.findRead(asked.firstMs, isReading) ?? (asked.times > 1 ? this.findRead(asked.lastMs, isLongEnough) : null));
  }
  private findRead(fromMs: number, isRead: (question: string, text: string, said: string) => boolean): number | null {
    const { call, current } = this;
    if (!call || !current) return null;
    const front = call.transcript.front(fromMs);
    // A pause can cut the question into two sentences.
    const i = front.findIndex((f, n) => isRead(current.question, current.text, (front[n - 1]?.text ?? "") + f.text));
    return i < 0 ? null : front[i].endMs;
  }

  /** The 前台 said something, for example 「好」, and gave no 派工. The teacher can think that the answer arrived. */
  private checkDispatch() {
    const { call, asked } = this;
    if (!call || !asked || call.frontSpeaks()) return;
    if (asked.opening) {
      delete asked.opening;
      // Nothing promises that the 前台 reads the start of a 通話 aloud (VC-337).
      if (this.unread) return this.pose();
    }
    const last = call.transcript.front(asked.lastMs).at(-1);
    if (!last || last.startMs <= this.belongsMs) return;
    const readMs = this.findRead(asked.lastMs, isReading) ?? this.findRead(asked.lastMs, isLongEnough);
    if (readMs !== null && last.endMs <= readMs) return;
    if (++asked.silent <= MAX_SILENT_ASKS) this.pose(TEXT.noAnswerYet);
  }
}

const CANCELLED: TeacherAnswer = { kind: "disagree", reason: "cancelled" };
