// 待回報 of the 新版 (ADR 0008): the results that the teacher did not hear yet. The next 通話 starts with them.
// The questions that wait are in call-questions.ts. They always go first.
import type { CommandEnd } from "./call-commands";
import type { QuestionCall } from "./call-questions";
import { forFront } from "./front";
import type { Clock } from "./ports";
import { readingEnd } from "./read-aloud";
import { TEXT } from "./text";
import { wordsOf } from "./transcript";

/** The 前台 said nothing for this time, so it does not read the 待回報 by itself. Then the 夥伴 gives it the next one. */
export const FIRST_WORDS_MS = 3000;
/** The 前台 reads at most this many characters of one result. The bubble has all of it, and the 對話 almost all. */
const READ_LETTERS = 150;
/** A 通話 starts with at most this many results. It gets the others one by one. */
const OPENING_REPORTS = 10;
/** The longest question at the start of a 通話. */
const QUESTION_LETTERS = 400;
/** The last sound of a sentence is heard, also when the times of the events are a little off. */
const SLACK_MS = 500;
/** In a 通話, the 前台 tells a long result in one short sentence. So many words are enough for it. */
const SHORT_SENTENCE = 12;

export interface ReportEvents<Source> {
  /** Let the 前台 read it aloud. `source`: the 派工 of its 指令, in an earlier 通話. */
  onSay(source: Source, text: string): void;
  /** The 前台 read one to its end. */
  onRead(): void;
  /** Something goes first now, for example a question that the 前台 did not read yet. */
  mustWait(): boolean;
}

interface Report<Source> {
  readonly source: Source;
  /** The result itself. */
  readonly full: string;
  /** The whole text, for the bubble. */
  readonly text: string;
  /** What the 前台 reads, and the same without the name of the 指令. */
  readonly aloud: string;
  readonly core: string;
  /** What the 前台 of this 通話 got, or null. */
  given: Given | null;
  /** The 夥伴 does not give it to the 前台 (again) in this 通話. */
  said: boolean;
}
/** `fromMs`: when. `enough`: this many words are enough when they are not the words of the text. Infinity: only the text counts. */
interface Given { fromMs: number; text: string; core: string; enough: number }

export class WaitingReports<Source> {
  /** Oldest first. During a 通話, also the results that the 前台 got but did not say yet. */
  private waiting: Report<Source>[] = [];
  private call: QuestionCall | null = null;
  /** The results that the next 通話 starts with. */
  private opened: Report<Source>[] = [];
  /** Until where the words of the 前台 belong to a result that is read: the word, and the end of its sentence. */
  private read = { wordMs: -Infinity, sentenceMs: -Infinity };
  private timer: unknown = null;

  constructor(private readonly clock: Clock, private readonly events: ReportEvents<Source>) {}

  get count(): number {
    return this.waiting.length;
  }
  /** The newest one, for the bubble. */
  get newest(): string | null {
    return this.waiting.at(-1)?.text ?? null;
  }

  /** A 指令 ended. In a connected 通話, the 前台 gets the result at the same time. `about`: the 指令, in the words of the teacher. `later`: a 聽寫 goes on, so it gets the result at told(). */
  add(source: Source, about: string, end: CommandEnd, later = false): void {
    const letters = [...end.text];
    const core = letters.length > READ_LETTERS ? `${letters.slice(0, READ_LETTERS).join("")}…` : end.text;
    const how = end.ok ? forFront.result : forFront.failure;
    const given = later ? null : this.call && { fromMs: this.call.now(), text: end.text, core: end.text, enough: enoughFor(end.text) };
    this.waiting.push({ source, full: end.text, text: TEXT.questionAbout(about, end.text), aloud: how(TEXT.questionAbout(about, core)), core, given, said: this.call !== null });
  }

  /** The 聽寫 is over, and the 前台 gets the result of `source` now. Its words before this were about something else. */
  told(source: Source): void {
    const { call } = this;
    if (!call) return;
    for (const report of this.waiting)
      if (report.source === source && !report.given) report.given = { fromMs: call.now(), text: report.full, core: report.full, enough: enoughFor(report.full) };
  }

  /** What the 前台 of a new 通話 reads first, or undefined when nothing waits. `question`: the open one. */
  opening(question: string | null): string | undefined {
    this.opened = this.waiting.slice(0, OPENING_REPORTS);
    const all = [...(question === null ? [] : [forFront.question([...question].slice(0, QUESTION_LETTERS).join(""))]), ...this.opened.map((r) => r.aloud)];
    return all.length ? forFront.waiting(all) : undefined;
  }

  connected(call: QuestionCall): void {
    this.call = call;
    this.read = { wordMs: -Infinity, sentenceMs: -Infinity };
    // Only the full text counts now: half of it can be a reading that stopped.
    for (const report of this.opened) report.given = { fromMs: 0, text: report.aloud, core: report.core, enough: Infinity };
    this.wait();
  }

  /** The 通話 ends now. What the 前台 did not read to its end waits for the next one. */
  disconnected(): void {
    this.check();
    this.clock.clearTimeout(this.timer);
    this.call = null;
    this.opened = [];
    for (const report of this.waiting) Object.assign(report, { given: null, said: false });
  }

  /** The 前台 said something, or its voice stopped. */
  frontSpoke(): void {
    this.check();
    this.wait();
  }

  /** The teacher wants no more words now. The results wait for the next 通話. */
  hush(): void {
    for (const report of this.waiting) report.said = true;
  }

  /** 開新對話. */
  clear(): void {
    this.waiting = [];
    this.opened = [];
  }

  private wait() {
    this.clock.clearTimeout(this.timer);
    if (this.call && this.waiting.some((r) => !r.said)) this.timer = this.clock.setTimeout(() => this.sayNext(), FIRST_WORDS_MS);
  }

  private sayNext() {
    this.check();
    const { call } = this;
    const next = this.waiting.find((r) => !r.said);
    if (!call || !next) return;
    if (!call.frontSpeaks() && !this.events.mustWait()) {
      next.said = true;
      next.given = { fromMs: call.now(), text: next.aloud, core: next.core, enough: half(next.aloud) };
      this.events.onSay(next.source, next.aloud);
    }
    this.wait();
  }

  /** Take out what the 前台 read to its end. It reads in their order, so each one needs words after the one before it. */
  private check() {
    const { call } = this;
    if (!call) return;
    const toMs = call.now() + SLACK_MS;
    for (const report of [...this.waiting]) {
      if (!report.given || !this.isRead(report.given, call, toMs)) continue;
      this.waiting = this.waiting.filter((r) => r !== report);
      this.events.onRead();
    }
  }

  private isRead({ fromMs, text, core, enough }: Given, { transcript, frontSpeaks }: QuestionCall, toMs: number): boolean {
    const words = transcript.frontWords(fromMs, toMs).filter((w) => w.at > this.read.wordMs);
    const end = readingEnd(core, text, words.map((w) => w.word));
    if (end !== null) {
      const wordMs = words[end].at;
      const sentence = transcript.front(fromMs).find((s) => s.startMs <= wordMs && wordMs <= s.endMs);
      this.read = { wordMs, sentenceMs: sentence?.endMs ?? wordMs };
      return true;
    }
    // The 前台 can use its own words. Then only its voice tells that it is at the end.
    if (enough === Infinity || frontSpeaks()) return false;
    const own = transcript.front(fromMs).find((s) => s.startMs >= this.read.sentenceMs && s.endMs <= toMs && wordsOf(s.text).length >= enough);
    if (own) this.read = { wordMs: own.endMs, sentenceMs: own.endMs };
    return own !== undefined;
  }
}

const enoughFor = (text: string) => Math.min(half(text), SHORT_SENTENCE);
const half = (text: string) => Math.ceil(wordsOf(text).length / 2);
