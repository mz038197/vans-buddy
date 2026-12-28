// The question of the 組長 that waits for the teacher (ADR 0012). The 組長 reads the answer itself: nothing here judges words.
import { type ConnectedCall, FIRST_WORDS_MS } from "./call-reports";
import { permissionQuestion, type PermissionAsk } from "./permissions";
import type { Clock } from "./ports";
import { hasWordsOf, isLongEnough, isReading, readingEnd } from "./read-aloud";
import { TEXT } from "./text";
import { wordsOf } from "./transcript";

/** No answer in this time means 不同意 (ADR 0012). */
const ANSWER_LIMIT_MS = 10 * 60_000;

/** readingEnd() can find one of the last 3 words, so the last one can come up to 2 words later. */
const LAST_WORDS = 3;

/** `Talk`: one 通話. */
interface OpenQuestion<Talk> {
  /** The 通話 of now. null: the 前台 did not get it in a 通話 of now. It waits for the next one. */
  talk: Talk | null;
  readonly text: string;
  /** With the name of its thing, as the 前台 gets it. */
  readonly named: string;
  /** The number of the message that it belongs to. */
  readonly about: number;
  /** The 組員 that needs the answer, when the 組長 told it. */
  readonly member?: string;
  /** When the 前台 got it, in `talk`. Infinity: it gets it after the 聽寫. */
  askedMs: number;
  /** The start of a 通話 had it, so maybe the 前台 does not read it. */
  opening: boolean;
  /** The start of this 通話 had it. So words of the teacher can come before the 前台 reads it, and those are no answer. */
  fromStart: boolean;
  /** When the 夥伴 gave it to the 前台 one more time, because of that. */
  againMs: number | null;
  /** When the 組長 asked it, in the time of the clock. */
  readonly at: number;
  /** The 組長 got words that the teacher said after that. */
  replied: boolean;
  /** Maybe the teacher answered, but the 夥伴 took it for the echo. So the 組長 can ask it again. */
  maybeEcho: boolean;
  readonly timer: unknown;
}

/** A 組員 waits, because a 權限開關 is off. */
interface PermissionWait<Talk> {
  readonly member: string;
  readonly tool?: string;
  /** The newest question for this 組員, or for nobody that the 組長 named, while this one waits. */
  question: OpenQuestion<Talk> | null;
  /** Start its time again. */
  restart(): void;
  end(agree: boolean): void;
}

export interface TeamQuestionEvents {
  /** The 組長 gets a text to read. `noAnswer`: the question that got no answer in time. */
  tell(text: string, noAnswer?: { member?: string }): void;
  /** The 前台 must read the open question aloud. The 組長 asked it before this 通話. */
  onAsk(named: string): void;
  /** Another question is open now, or none. */
  onChange(): void;
  /** A 聽寫 goes on, so the 前台 must not get the question now. speakAgain() tells the end of this. */
  quiet(): boolean;
}

export class TeamQuestions<Talk> {
  /** By their numbers. */
  private readonly permissions = new Map<number, PermissionWait<Talk>>();
  private permissionCount = 0;
  /** One at a time. */
  private open: OpenQuestion<Talk> | null = null;

  /** The question that the next 通話 starts with. */
  private opened: OpenQuestion<Talk> | null = null;
  /** The connected 通話. */
  private call: ConnectedCall | null = null;
  private readTimer: unknown = null;

  constructor(private readonly clock: Clock, private readonly events: TeamQuestionEvents) {}

  /** The open question, with the name of its thing. Also when the teacher said something after it: only the 組長 knows if that was the answer. */
  get waiting(): string | null {
    return this.open?.named ?? null;
  }

  /** A 通話 starts. Its 前台 gets this question with the start, and reads it first. */
  opening(): string | null {
    this.opened = this.open;
    return this.waiting;
  }

  /** The 通話 connected. The open question goes on in it. One that came after the start of the 通話 is new for the 前台. */
  connected(talk: Talk, call: ConnectedCall): void {
    this.call = call;
    const { open } = this;
    if (!open) return;
    Object.assign(open, { talk, askedMs: 0, opening: open === this.opened, fromStart: open === this.opened, againMs: null });
    if (open.opening) this.frontSpoke();
    else this.ask(open);
  }

  /** The 前台 gets it now, or after the 聽寫. */
  private ask(open: OpenQuestion<Talk>) {
    open.askedMs = this.events.quiet() || !this.call ? Infinity : this.call.now();
    if (open.askedMs !== Infinity) this.events.onAsk(open.named);
  }

  /** The 聽寫 is over. Returns true when the question waited for this. */
  speakAgain(): boolean {
    const { open, call } = this;
    if (!open || !call || open.askedMs !== Infinity) return false;
    this.ask(open);
    return true;
  }

  /** The 通話 is over. The open question waits for the next one, and its time goes on. */
  disconnected(): void {
    this.call = null;
    this.opened = null;
    this.clock.clearTimeout(this.readTimer);
    if (this.open) this.open.talk = null;
  }

  /** The 前台 said something, or its voice stopped. */
  frontSpoke(): void {
    this.clock.clearTimeout(this.readTimer);
    if (this.open?.opening) this.readTimer = this.clock.setTimeout(() => this.askAgain(), FIRST_WORDS_MS);
  }

  /** Nothing promises that the 前台 reads the start of a 通話 aloud (VC-337). Then it gets the question one time more. */
  private askAgain() {
    const { open, call } = this;
    if (!open?.opening || !call) return;
    if (call.frontSpeaks() || this.events.quiet()) return this.frontSpoke();
    open.opening = false;
    if (!this.unread) return;
    open.againMs = call.now();
    this.events.onAsk(open.named);
  }

  /** The 前台 did not read the open question aloud in this 通話, and the teacher did not answer it. */
  get unread(): boolean {
    return this.open !== null && !this.open.replied && this.readMs(this.open) === null;
  }

  /** The teacher did not hear the open question to its end until now. The words can come before the voice ends. */
  get unheard(): boolean {
    const { open, call } = this;
    if (!open || open.replied) return false;
    const readMs = this.readMs(open);
    return readMs === null || (call !== null && readMs > call.now());
  }

  /** When the 前台 had read it aloud in this 通話, or null. After askAgain(), other words count too when there are enough of them (ADR 0008). */
  private readMs({ text, named, askedMs, againMs }: OpenQuestion<Talk>): number | null {
    const { call } = this;
    if (!call) return null;
    const find = (fromMs: number, isRead: typeof isReading) => {
      const front = call.transcript.front(fromMs);
      // A pause can cut the question into two sentences.
      return front.find((f, i) => isRead(text, named, (front[i - 1]?.text ?? "") + f.text))?.endMs ?? null;
    };
    return find(askedMs, isReading) ?? (againMs === null ? null : find(againMs, isLongEnough));
  }

  /** Why the 組長 must not ask about message `about` now, or null. One question at a time, also over a 掛斷. */
  refuse(about: number, member?: string): string | null {
    const { open } = this;
    if (!open || this.isAgain(about, member)) return null;
    return TEXT.questionWaits(open.text, open.about);
  }

  /** The 組長 can ask about the same thing again: the teacher answered the open question, or maybe did. */
  private isAgain(about: number, member?: string): boolean {
    const { open } = this;
    return open !== null && open.about === about && (open.replied || open.maybeEcho) && isFor(open, member);
  }

  /** Maybe the teacher answered the open question, but the 夥伴 took the words for the echo. This is no answer. */
  maybeAnswered(): void {
    if (this.open) this.open.maybeEcho = true;
  }

  /**
   * The 組長 asks this. `given`: the 通話 whose 前台 got it, and when. null: no 通話 is connected, so the next one starts with it.
   * Returns the question that it replaces before the teacher said something, or null.
   */
  asked(given: { talk: Talk; askedMs: number } | null, { about, text, named, member }: Pick<OpenQuestion<Talk>, "about" | "text" | "named" | "member">): { text: string; about: number } | null {
    const before = this.open?.replied === false && !this.isAgain(about, member) ? this.open : null;
    this.end();
    const timer = this.clock.setTimeout(() => {
      this.end();
      this.events.tell(TEXT.questionTimeout(text, about), { member });
    }, ANSWER_LIMIT_MS);
    this.open = { talk: given?.talk ?? null, about, text, named, member, askedMs: given ? (this.events.quiet() ? Infinity : given.askedMs) : 0, opening: false, fromStart: false, againMs: null, at: this.clock.now(), replied: false, maybeEcho: false, timer };
    for (const permission of this.permissions.values()) {
      if (isFor(this.open, permission.member)) permission.question = this.open;
      permission.restart();
    }
    this.events.onChange();
    return before;
  }

  /** The 前台 spoke at `startMs`, and it had not read the question that is open in `talk` to its end. So maybe the teacher did not hear all of it. */
  tooEarly(talk: Talk, startMs: number): boolean {
    const { open, call } = this;
    if (!open || !call || open.talk !== talk) return false;
    return call.transcript.front(open.askedMs).some((f) => f.startMs <= startMs && startMs < f.endMs) && startMs <= (this.lastWordMs(open, call) ?? Infinity);
  }

  /** When the 前台 said the last word of it, or null. A result can follow in the same sentence. */
  private lastWordMs(open: OpenQuestion<Talk>, { transcript }: ConnectedCall): number | null {
    const said = transcript.frontWords(open.askedMs, Infinity);
    const end = readingEnd(open.text, open.named, said.map(({ word }) => word));
    if (end === null) return this.readMs(open);
    const last = wordsOf(open.text).at(-1);
    return (said.slice(end, end + LAST_WORDS).filter(({ word }) => word === last).at(-1) ?? said[end]).at;
  }

  /** The 組長 gets words that the teacher started to say at `startMs`. */
  told(talk: Talk, startMs: number): void {
    if (this.open?.talk === talk && startMs >= this.canAnswerMs(this.open)) this.open.replied = true;
  }

  /** Can words of the teacher from `startMs` be the first answer to the open question? */
  awaitsAnswer(talk: Talk, startMs: number): boolean {
    return this.open?.talk === talk && !this.open.replied && startMs >= this.canAnswerMs(this.open);
  }

  /** From when on the teacher can answer it in this 通話. One from the start needs the first words of it, or after askAgain() any words of the 前台. */
  private canAnswerMs({ text, askedMs, fromStart, againMs }: OpenQuestion<Talk>): number {
    if (!fromStart) return askedMs;
    const begins = this.call?.transcript.front(askedMs).find((f) => (againMs !== null && f.startMs >= againMs) || hasWordsOf(text, wordsOf(f.text)));
    return begins?.startMs ?? Infinity;
  }

  /** The teacher said something after the open question, and the 組長 did not say which 組員 it is for. */
  get answeredForNobody(): boolean {
    return this.open?.replied === true && this.open.member === undefined;
  }

  /**
   * The 組長 goes on with the work. After words of the teacher, this means that it read the answer.
   * `member`: only for this 組員. Returns the question that is over now.
   */
  goesOn({ member }: { member?: string } = {}): { member?: string } | null {
    const { open } = this;
    if (!open?.replied || !isFor(open, member)) return null;
    this.end();
    return open;
  }

  /**
   * The 組長 says something about a thing of message `about`. This ends the open question only when it is about the same thing.
   * One message can have several things. `member`: the 組員 that has it, or undefined for a thing without one. `since`: when that one started.
   */
  toldAbout(about: number, member?: string, since = -Infinity): void {
    const { open } = this;
    if (!open?.replied || open.about !== about) return;
    // A question for no 組員 came before the start of the one that does the thing.
    if (open.member === member || (open.member === undefined && since >= open.at)) this.end();
  }

  /** The open question is for this 組員. */
  isOpenFor(member: string): boolean {
    return this.open?.member === member;
  }

  /** This 組員 waits for the answer to a permission request. */
  waits(member: string): boolean {
    return [...this.permissions.values()].some((permission) => permission.member === member);
  }

  /**
   * The 組長 must ask the teacher. Without an answer in ANSWER_LIMIT_MS, also when nobody asked, this is 不同意. Resolves with the optionId.
   * `note`: more for the 組長, now that this 組員 waits.
   */
  permission(ask: PermissionAsk, member: string, note: () => string = () => ""): Promise<string | null> {
    return new Promise((resolve) => {
      const n = ++this.permissionCount;
      let timer: unknown;
      const permission: PermissionWait<Talk> = {
        member,
        tool: ask.tool,
        question: null,
        restart: () => {
          this.clock.clearTimeout(timer);
          timer = this.clock.setTimeout(() => permission.end(false), ANSWER_LIMIT_MS);
        },
        end: (agree) => {
          this.clock.clearTimeout(timer);
          this.permissions.delete(n);
          resolve(ask.options.find((o) => o.kind === (agree ? "allow_once" : "reject_once"))?.optionId ?? null);
        },
      };
      this.permissions.set(n, permission);
      permission.restart();
      ask.signal?.addEventListener("abort", () => permission.end(false), { once: true });
      this.events.tell(TEXT.permissionNeeded(n, member, ask.title ?? ask.tool ?? TEXT.unknownTool, permissionQuestion(ask), note()));
    });
  }

  /**
   * The 組長 can allow it only after words of the teacher: it must not answer for the teacher.
   * `later`: the teacher agreed, but the step must come again. The 組員 does not wait any more when it is called.
   */
  answerPermission(n: number, agree: boolean, later: (member: string, tool?: string) => boolean = () => false): string {
    const permission = this.permissions.get(n);
    if (!permission) return TEXT.permissionGone(n);
    if (agree && !permission.question?.replied) return TEXT.permissionNotAsked;
    this.permissions.delete(n);
    const again = agree && later(permission.member, permission.tool);
    permission.end(agree && !again);
    this.goesOn({ member: permission.member });
    return again ? TEXT.permissionLater(permission.member) : TEXT.permissionAnswered(agree);
  }

  /** What the teacher answered until now does not count for a permission request: the 組長 must ask again. Returns if there was such an answer. */
  forgetAnswers(): boolean {
    const answered = [...this.permissions.values()].filter(({ question }) => question?.replied);
    for (const permission of answered) permission.question = null;
    return answered.length > 0;
  }

  /** This 組員 was stopped: nobody needs an answer for it any more. */
  stopped(member: string): void {
    for (const permission of [...this.permissions.values()]) {
      if (permission.member !== member) continue;
      permission.end(false);
      const others = [...this.permissions.values()].some(({ question }) => question === this.open);
      if (this.open && permission.question === this.open && this.open.member === undefined && !others) this.end();
    }
    if (this.open?.member === member) this.end();
  }

  /** What the open question is about is over. Returns it, or null. */
  drop(): { about: number; member?: string } | null {
    const { open } = this;
    this.end();
    return open;
  }

  /** 開新對話: nobody waits for an answer any more, and the 組長 hears nothing of it. */
  clear(): void {
    this.end();
    for (const permission of [...this.permissions.values()]) permission.end(false);
  }

  private end() {
    if (!this.open) return;
    this.clock.clearTimeout(this.open.timer);
    this.open = null;
    this.events.onChange();
  }
}

/** Is this question for `member`? Yes also when one of them is not known. */
const isFor = (question: { member?: string }, member?: string) => question.member === undefined || member === undefined || question.member === member;
