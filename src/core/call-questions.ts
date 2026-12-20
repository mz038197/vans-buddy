// 反問 and 確認點 of the 新版 (ADR 0007, 0008): the 前台 reads a question aloud, and the teacher answers with a 派工.
// The words of the teacher are never enough without a 派工: the microphone is open, so a 「好」 for a student is heard too.
import type { BuddyPorts } from "./ports";
import { classifyAnswer, NOT_CLEAR, type TeacherAnswer, type TeacherQuestion, type Verdict } from "./teacher-question";
import { TEXT } from "./text";
import { wordsOf, type TeacherSentence, type Transcript } from "./transcript";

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

/** The connected 通話, for the questions. All its times count from its start, as in the events. */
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

/** Words of a 派工 that came while `question` was open. `sure`: the teacher said them after the question was read aloud. */
export interface PossibleAnswer<Source> { question: CallQuestion<Source>; sure: boolean }

/** How often the 夥伴 asked the open question in this 通話. `firstMs` and `lastMs`: when. */
interface Asked { times: number; silent: number; firstMs: number; lastMs: number; readMs: number | null }

export class CallQuestions<Source> {
  private waiting: CallQuestion<Source>[] = [];
  private current: CallQuestion<Source> | null = null;
  private call: QuestionCall | null = null;
  private asked: Asked | null = null;
  /** The open question waits here while the 前台 must not speak. The teacher did not hear it, so nothing answers it yet. */
  private unsaid: (() => void) | null = null;
  /** What the 前台 starts to say before this belongs to a 派工 or to other words that it got. */
  private belongsMs = -Infinity;
  private limitTimer: unknown = null;
  private checkTimer: unknown = null;
  /** The newest answer that the model judges. A newer answer replaces an older one. */
  private judging: object | null = null;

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

  /** A 通話 connected. The 前台 of this 通話 does not know the open question yet. */
  connected(call: QuestionCall): void {
    this.call = call;
    this.belongsMs = -Infinity;
    this.asked = null;
    if (this.current) this.pose();
  }
  /** The 通話 is over. The open question waits for the next one, and its time goes on. */
  disconnected(): void {
    this.call = null;
    this.asked = null;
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
    const words = sentences.at(-1);
    const after = readMs !== null && words !== undefined && words.startMs > readMs;
    // Only the words of the 派工 count. But a 「不要」 just before them makes a 確認點 unclear.
    const no = question.kind === "confirm" && sentences.slice(0, -1).some((s) => s.startMs > (readMs ?? 0) && classifyAnswer(s.text) === "disagree");
    return { question, sure: after && !no };
  }

  /** The small model says that it is an answer. `words`: exactly as heard. `source`: the 派工 of the answer. */
  async answer({ question: to, sure }: PossibleAnswer<Source>, words: string, source: Source): Promise<void> {
    if (to !== this.current) return;
    if (!sure) return this.askAgain(source);
    if (to.kind === "ask_back") return to.end({ kind: "reply", text: words });
    if (to.readBy === "brain") return to.end({ kind: "confirm_reply", text: words });
    const mine = (this.judging = {});
    const verdict = await this.judge(to.question, words);
    if (mine !== this.judging) return;
    this.judging = null;
    if (verdict === "agree") to.end({ kind: "agree" });
    else if (verdict === "disagree") to.end({ kind: "disagree", reason: "said" });
    else this.askAgain(source);
  }

  /** It is not sure what the teacher answered. Never guess. */
  askAgain(source: Source): void {
    this.pose(NOT_CLEAR, source);
  }

  /** The same rule as in the old version (ADR 0007): the word list reads the answer only when the model fails. */
  private async judge(question: string, words: string): Promise<Verdict> {
    try {
      return await this.ports.answerJudge.judge(question, words);
    } catch (err) {
      this.ports.log?.(`answer judge failed: ${err instanceof Error ? err.message : String(err)}`);
      return classifyAnswer(words);
    }
  }

  private next() {
    this.current = this.waiting.shift() ?? null;
    this.asked = null;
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
    this.asked = { times: (this.asked?.times ?? 0) + 1, silent: this.asked?.silent ?? 0, firstMs: this.asked?.firstMs ?? now, lastMs: now, readMs };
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
    const last = call.transcript.front(asked.lastMs).at(-1);
    if (!last || last.startMs <= this.belongsMs) return;
    const readMs = this.findRead(asked.lastMs, isReading) ?? this.findRead(asked.lastMs, isLongEnough);
    if (readMs !== null && last.endMs <= readMs) return;
    if (++asked.silent <= MAX_SILENT_ASKS) this.pose(TEXT.noAnswerYet);
  }
}

const CANCELLED: TeacherAnswer = { kind: "disagree", reason: "cancelled" };

/** Is `said` the question? It needs almost all words of the text with the name, and most words of the question itself. */
const isReading = (question: string, text: string, said: string) => shareIn(text, said) >= 0.8 && shareIn(question, said) >= 0.7;
/** The same for other words or another language: English needs fewer words than Chinese has characters. */
const isLongEnough = (question: string, _text: string, said: string) => wordsOf(said).length * 2 >= wordsOf(question).length;

/** How much of `text` is in `said`, in the same order: 0 to 1 (the longest common subsequence). */
function shareIn(text: string, said: string): number {
  const a = wordsOf(text);
  let row = new Array<number>(a.length + 1).fill(0);
  for (const word of wordsOf(said)) {
    const above = row;
    row = [0];
    for (let i = 0; i < a.length; i++) row.push(a[i] === word ? above[i] + 1 : Math.max(above[i + 1], row[i]));
  }
  return a.length ? row[a.length] / a.length : 0;
}
