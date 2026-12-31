// The questions of the 組員 for the teacher (ADR 0014). The 前台 reads one at a time; the others wait for their turn.
// The 組員 that asks reads the answer itself: nothing here judges words. It only knows if there can be an answer.
import { type ConnectedCall, FIRST_WORDS_MS } from "./call-reports";
import type { Clock } from "./ports";
import { hasWordsOf, isLongEnough, isReading, readingEnd } from "./read-aloud";
import type { MemberId } from "./things";
import { wordsOf } from "./transcript";

/** No answer in this time means 不同意 (ADR 0012). */
const ANSWER_LIMIT_MS = 10 * 60_000;

/** readingEnd() can find one of the last 3 words, so the last one can come up to 2 words later. */
const LAST_WORDS = 3;

/** `Talk`: one 通話. */
interface Question<Talk> {
  readonly member: MemberId;
  readonly text: string;
  /** With the name of its thing, as the 前台 gets it. */
  readonly named: string;
  /** The 通話 of now. null: the 前台 did not get it in a 通話 of now. It waits for the next one. */
  talk: Talk | null;
  /** When the 前台 got it, in `talk`. Infinity: it gets it after the 聽寫. */
  askedMs: number;
  /** The start of a 通話 had it, so maybe the 前台 does not read it. */
  opening: boolean;
  /** When the 前台 got it one more time, because it did not read it. From then on, a reading in other words counts too. */
  againMs: number | null;
  /** The 組員 got words that the teacher started to say at these times, in `talk`. */
  answers: number[];
  /** The teacher said something new after the 前台 read it. It stays over the end of the 通話. */
  replied: boolean;
  /** Its 組員 works on words that can be the answer, so the next question can be open. */
  read: boolean;
  /** The last 通話 that had it, and when it was read there. The last words of that 通話 can still come. */
  ended: { talk: Talk; readMs: number } | null;
  timer: unknown;
}

/** Why a 組員 cannot register a 同意 now. */
export type NoAnswer = "not asked" | "not read" | "no new words";

export interface TeamQuestionEvents {
  /** The teacher did not answer in time. */
  timeout(member: MemberId, text: string): void;
  /** The 前台 must read the open question aloud now. */
  onAsk(named: string): void;
  /** Another question is open now, or none. */
  onChange(): void;
  /** A 聽寫 goes on, so the 前台 must not get the question now. speakAgain() tells the end of this. */
  quiet(): boolean;
}

export class TeamQuestions<Talk> {
  /** The first one that is not `read` is open. */
  private list: Question<Talk>[] = [];
  /** The question that the next 通話 starts with. */
  private opened: Question<Talk> | null = null;
  /** The connected 通話. */
  private call: { talk: Talk; now: ConnectedCall } | null = null;
  private readTimer: unknown = null;

  constructor(private readonly clock: Clock, private readonly events: TeamQuestionEvents) {}

  private get open(): Question<Talk> | null {
    return this.list.find(({ read }) => !read) ?? null;
  }
  /** The open question, with the name of its thing. Also when the teacher said something after it: only the 組員 knows if that was the answer. */
  get waiting(): string | null {
    return this.open?.named ?? null;
  }
  /** The open question when it is from this 組員. */
  openOf(member: MemberId | null): string | null {
    return this.open && this.open.member === member ? this.open.text : null;
  }
  /** This 組員 works on words that can be the answer to its question. */
  isRead(member: MemberId | null): boolean {
    return this.list.some((one) => one.member === member && one.read);
  }
  /** This 組員 asked, and its question is not over. */
  has(member: MemberId): boolean {
    return this.list.some((one) => one.member === member);
  }

  /** The 組員 asks. A new question of the same 組員 takes the place of its old one. Returns if the 前台 has it now or in the next 通話. */
  ask(member: MemberId, text: string, named: string): "asked" | "kept" | "queued" {
    const before = this.list.findIndex((one) => one.member === member);
    const old = this.list[before];
    const one: Question<Talk> = { member, text, named, talk: null, askedMs: 0, opening: false, againMs: null, answers: [], replied: false, read: false, ended: null, timer: null };
    this.clock.clearTimeout(old?.timer);
    // The question of another one can be open since the teacher answered the old one.
    if (old?.read) this.list.splice(before, 1);
    if (old && !old.read) this.list[before] = one;
    else this.list.push(one);
    if (this.open !== one) return "queued";
    // The 前台 did not read the same words before, so it can say them in its own words.
    this.begin(old?.text === text);
    return this.call ? "asked" : "kept";
  }

  private limit(one: Question<Talk>) {
    this.clock.clearTimeout(one.timer);
    one.timer = this.clock.setTimeout(() => {
      this.end(one.member);
      this.events.timeout(one.member, one.text);
    }, ANSWER_LIMIT_MS);
  }

  /** The first question is open from now on. */
  private begin(again = false) {
    const { open, call } = this;
    if (open) {
      this.limit(open);
      if (call) {
        open.talk = call.talk;
        this.read(open);
        if (again) open.againMs = open.askedMs;
      }
    }
    this.events.onChange();
  }

  /** The 前台 gets it now, or after the 聽寫. */
  private read(open: Question<Talk>) {
    open.askedMs = this.events.quiet() || !this.call ? Infinity : this.call.now.now();
    if (open.askedMs !== Infinity) this.events.onAsk(open.named);
  }

  /** A 通話 starts. Its 前台 gets this question with the start, and reads it first. */
  opening(): string | null {
    this.opened = this.open;
    return this.waiting;
  }

  /** The 通話 connected. The open question goes on in it. One that came after the start of the 通話 is new for the 前台. */
  connected(talk: Talk, now: ConnectedCall): void {
    this.call = { talk, now };
    const { open } = this;
    if (!open || open.replied) return;
    Object.assign(open, { talk, askedMs: 0, opening: open === this.opened, againMs: null, answers: [] });
    if (open.opening) this.frontSpoke();
    else this.read(open);
  }

  /** The 聽寫 is over. Ask the question that waited for it. */
  speakAgain(): void {
    if (this.open && this.call && this.open.askedMs === Infinity) this.read(this.open);
  }

  /** The 通話 is over. The open question waits for the next one, and its time goes on. */
  disconnected(): void {
    for (const one of this.list) {
      const readMs = this.lastWordMs(one);
      one.ended = one.talk !== null && readMs !== null ? { talk: one.talk, readMs } : null;
      one.replied = this.isAnswered(one);
      one.talk = null;
    }
    this.call = null;
    this.opened = null;
    this.clock.clearTimeout(this.readTimer);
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
    if (call.now.frontSpeaks() || this.events.quiet()) return this.frontSpoke();
    open.opening = false;
    if (!this.unread) return;
    open.againMs = call.now.now();
    this.events.onAsk(open.named);
  }

  /** The 前台 did not read the open question aloud in this 通話, and the teacher did not answer it. */
  get unread(): boolean {
    return this.open !== null && !this.isAnswered(this.open) && this.readMs(this.open) === null;
  }

  /** The teacher did not hear the open question to its end until now. The words can come before the voice ends. */
  get unheard(): boolean {
    const { open, call } = this;
    if (!open || this.isAnswered(open)) return false;
    const readMs = this.readMs(open);
    return readMs === null || (call !== null && readMs > call.now.now());
  }

  /** When the 前台 had read it aloud in this 通話, or null. The 前台 often leaves out the name of its thing, so only the question counts (VC-812). After askAgain(), other words count too when there are enough of them (ADR 0008). */
  private readMs({ text, askedMs, againMs }: Question<Talk>): number | null {
    const { call } = this;
    if (!call) return null;
    const find = (fromMs: number, isRead: typeof isReading) => {
      const front = call.now.transcript.front(fromMs);
      // A pause can cut the question into two sentences.
      return front.find((f, i) => isRead(text, (front[i - 1]?.text ?? "") + f.text))?.endMs ?? null;
    };
    return find(askedMs, isReading) ?? (againMs === null ? null : find(againMs, isLongEnough));
  }

  /** When the 前台 said the last word of it, or null. A result can follow in the same sentence. */
  private lastWordMs(one: Question<Talk>): number | null {
    if (!this.call || one.talk !== this.call.talk) return null;
    const said = this.call.now.transcript.frontWords(one.askedMs, Infinity);
    const end = readingEnd(one.text, one.text, said.map(({ word }) => word));
    if (end === null) return this.readMs(one);
    const last = wordsOf(one.text).at(-1);
    return (said.slice(end, end + LAST_WORDS).filter(({ word }) => word === last).at(-1) ?? said[end]!).at;
  }

  /** When the 前台 said the last word of the open question in this 通話, or null. */
  get readUntilMs(): number | null {
    return this.open && this.lastWordMs(this.open);
  }

  private isAnswered(one: Question<Talk>): boolean {
    if (one.replied) return true;
    if (!one.answers.length) return false;
    const readMs = this.lastWordMs(one);
    return readMs !== null && one.answers.some((ms) => ms >= readMs);
  }

  /** The 組員 gets words that the teacher started to say at `startMs` in `talk`. Returns if they can be the answer to its question. */
  told(member: MemberId, talk: Talk, startMs: number): boolean {
    const one = this.list.find((q) => q.member === member);
    if (!one || (one !== this.open && !one.read)) return false;
    if (one.talk === talk) {
      one.answers.push(startMs);
      if (!this.isAnswered({ ...one, answers: [startMs] })) return false;
    } else if (one.ended?.talk === talk && startMs >= one.ended.readMs) one.replied = true;
    else return false;
    if (one.read) return true;
    one.read = true;
    this.clock.clearTimeout(one.timer);
    this.begin();
    return true;
  }

  /** The turn of this 組員 is over, and the words were not the answer: its question waits for new words, behind the others. */
  waitsAgain(member: MemberId): void {
    const one = this.list.find((q) => q.member === member);
    if (!one?.read) return;
    Object.assign(one, { read: false, replied: false, answers: [], ended: null });
    this.list = [...this.list.filter((q) => q !== one), one];
    if (this.open !== one) return;
    // The 前台 of a new 通話 did not get it yet.
    if (this.call && one.talk !== this.call.talk) return this.begin();
    this.limit(one);
    this.events.onChange();
  }

  /** Can words of the teacher from `startMs` be the first answer to the open question? */
  awaitsAnswer(talk: Talk, startMs: number): boolean {
    const { open, call } = this;
    if (!open || !call || open.talk !== talk || this.isAnswered(open)) return false;
    if (open !== this.opened) return startMs >= open.askedMs;
    // One from the start needs the first words of it, or after askAgain() any words of the 前台.
    const begins = call.now.transcript.front(open.askedMs).find((f) => (open.againMs !== null && f.startMs >= open.againMs) || hasWordsOf(open.text, wordsOf(f.text)));
    return begins !== undefined && startMs >= begins.startMs;
  }

  /** Can this 組員 register a 同意 now? null: yes. */
  cannotRegister(member: MemberId): NoAnswer | null {
    const one = this.list.find((q) => q.member === member);
    if (!one) return "not asked";
    if (this.isAnswered(one)) return null;
    return one !== this.open || (this.readMs(one) === null && this.lastWordMs(one) === null) ? "not read" : "no new words";
  }

  /** The answers until now do not count any more. The teacher must say something new. */
  forgetAnswers(): void {
    for (const one of this.list) Object.assign(one, { answers: [], replied: false, ended: null });
  }

  /** Nobody needs the answer to the question of this 組員 any more. */
  end(member: MemberId): void {
    const one = this.list.find((q) => q.member === member);
    if (!one) return;
    const wasOpen = one === this.open;
    this.clock.clearTimeout(one.timer);
    this.list = this.list.filter((q) => q !== one);
    if (wasOpen) this.begin();
  }

  /** 開新對話, or everything stops: nobody waits for an answer any more. */
  clear(): void {
    for (const { timer } of this.list) this.clock.clearTimeout(timer);
    this.list = [];
    this.events.onChange();
  }
}
