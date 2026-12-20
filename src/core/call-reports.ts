// 待回報 of the 新版 (ADR 0008): the results that the teacher did not hear yet. The next 通話 starts with them.
// The questions that wait are in call-questions.ts. They always go first.
import type { CommandEnd } from "./call-commands";
import type { QuestionCall } from "./call-questions";
import { plain } from "./fixed-phrases";
import { endForFront, forFront } from "./front";
import type { Clock } from "./ports";
import { ofEnd, type Output, shown } from "./privacy";
import { isPartOf, readingEnd } from "./read-aloud";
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
/** The 前台 tells a result in its own words in sentences with shorter breaks than this between them. */
const SAME_TELLING_MS = 1500;
/** The 前台 ended by itself when nobody spoke, and the 通話 went on, for this time after its last word. */
const ENDED_MS = 700;
/** When the 前台 got another result this short before, its own words can be about that one. */
const MIXED_MS = 10_000;
/** The 前台 only heard something, or it promises to do something. That is no result. */
const ONLY_HEARD = /^(?:好的?|收到|沒問題|嗯|ok|okay|sure)+$/;
const PROMISE = /我(?:來|會|先|去|再|這就|馬上|現在)|馬上|立刻|正在|稍等|等一下|等我|交給|處理中|\b(?:i'll|i will|let me|working on|on it|one moment|right away)\b/i;

export interface ReportEvents<Source> {
  /** Let the 前台 read it aloud. `source`: the 派工 of its 指令, in an earlier 通話. */
  onSay(source: Source, text: Output): void;
  /** The 前台 read one to its end. */
  onRead(): void;
  /** Something goes first now, for example a question that the 前台 did not read yet. */
  mustWait(): boolean;
  /** 隱私模式 is on now. */
  privacyMode(): boolean;
}

interface Report<Source> {
  readonly source: Source;
  /** The result itself. */
  readonly full: string;
  /** The whole text, for the bubble. */
  readonly text: Output;
  /** What the 前台 gets to read. */
  readonly aloud: Output;
  /** The same without the name of the 指令. */
  readonly core: string;
  /** What it says in 隱私模式. */
  readonly hidden: Words[];
  /** What the 前台 of this 通話 got, or null. */
  given: Given | null;
  /** The 夥伴 does not give it to the 前台 (again) in this 通話. */
  said: boolean;
}
interface Words { text: string; core: string }
/**
 * The 前台 must read one of `texts`. `enough`: this many words are enough when they are not the words of the text. Infinity: only the text counts.
 * `alone`: the text counts only in a sentence with nothing else in it.
 */
interface Reading { texts: Words[]; enough: number; alone?: RegExp }
/** `fromMs`: when. `untilMs`: the 前台 got something else to say, or gave a 派工. Its own words after that can be about that. */
interface Given extends Reading { fromMs: number; untilMs: number }

const words = (text: string): Words => ({ text, core: text });
/** The one word of 隱私模式, in each 夥伴語言 (see the instructions of the 前台), and other ways to say it. A 「好」 is not one: it can be the answer to a 派工. */
const DONE = [TEXT.privateDone, "做好", "做完", "done"].map(words);
const FAILED = [TEXT.privateFailed, "沒有做成", "沒做成", "failed"].map(words);
/** A sentence with one or more of these words and nothing else. 「完成後告訴你」 is not one. */
const ONLY_HIDDEN = new RegExp(`^(?:${[...DONE, ...FAILED].map((w) => w.text).join("|")}|好的?|嗯|都|已經|全部|這件事|了|囉|啦|ok|okay|its|all)+$`);

export class WaitingReports<Source> {
  /** Oldest first. During a 通話, also the results that the 前台 got but did not say yet. */
  private waiting: Report<Source>[] = [];
  private call: QuestionCall | null = null;
  /** The results that the next 通話 starts with. */
  private opened: { report: Report<Source>; reading: Reading }[] = [];
  /** Until where the words of the 前台 belong to a result that is read: the word, and the end of its sentence. */
  private read = { wordMs: -Infinity, sentenceMs: -Infinity };
  private timer: unknown = null;

  constructor(private readonly clock: Clock, private readonly events: ReportEvents<Source>) {}

  get count(): number {
    return this.waiting.length;
  }
  /** The newest one, for the bubble. */
  get newest(): Output | null {
    return this.waiting.at(-1)?.text ?? null;
  }

  /** A 指令 ended. In a connected 通話, the 前台 gets the result at the same time. `about`: the 指令, in the words of the teacher. `later`: a 聽寫 goes on, so it gets the result at told(). */
  add(source: Source, about: string, end: CommandEnd, later = false): void {
    const named = (text: string): CommandEnd => ({ ...end, text: TEXT.questionAbout(about, text) });
    const letters = [...end.text];
    const core = letters.length > READ_LETTERS ? `${letters.slice(0, READ_LETTERS).join("")}…` : end.text;
    const hidden = end.ok ? DONE : FAILED;
    this.waiting.push({ source, full: end.text, text: ofEnd(named(end.text)), aloud: endForFront(named(core)), core, hidden, given: null, said: this.call !== null });
    if (!later) this.told(source);
  }

  /** The 前台 gets the result of `source` now. Its words before this were about something else. */
  told(source: Source): void {
    const { call } = this;
    if (!call) return;
    for (const report of this.waiting)
      if (report.source === source && !report.given) report.given = { fromMs: call.now(), untilMs: Infinity, ...this.reading(report, words(report.full), enoughFor(report.full)) };
  }

  /** At `atMs`, the 前台 gave a 派工 or got something to say. */
  otherWords(atMs: number): void {
    for (const { given } of this.waiting) if (given && given.fromMs < atMs) given.untilMs = Math.min(given.untilMs, atMs);
  }

  /** What the 前台 of a new 通話 reads first, or undefined when nothing waits. `question`: the open one. */
  opening(question: string | null): string | undefined {
    const privacyMode = this.events.privacyMode();
    // 「完成」 can be a part of the question too. So then the 前台 gets the results one by one, after the question.
    const first = privacyMode && question !== null ? [] : this.waiting.slice(0, OPENING_REPORTS);
    // Only the full text counts: half of it can be a reading that stopped.
    this.opened = first.map((report) => ({ report, reading: { ...this.reading(report, { text: report.aloud.full, core: report.core }, Infinity), enough: Infinity } }));
    const all = [...(question === null ? [] : [forFront.question([...question].slice(0, QUESTION_LETTERS).join(""))]), ...first.flatMap((r) => shown(r.aloud, privacyMode) ?? [])];
    return all.length ? forFront.waiting(all) : undefined;
  }

  connected(call: QuestionCall): void {
    this.call = call;
    this.read = { wordMs: -Infinity, sentenceMs: -Infinity };
    for (const { report, reading } of this.opened) report.given = { fromMs: 0, untilMs: Infinity, ...reading };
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
      next.given = { fromMs: call.now(), untilMs: Infinity, ...this.reading(next, { text: next.aloud.full, core: next.core }, half(next.aloud.full)) };
      this.events.onSay(next.source, next.aloud);
    }
    this.wait();
  }

  /** What the 前台 must read when it gets `report` now. `text` and `enough` are for when 隱私模式 is off. */
  private reading(report: Report<Source>, text: Words, enough: number): Reading {
    return this.events.privacyMode() ? { texts: report.hidden, enough: Infinity, alone: ONLY_HIDDEN } : { texts: [text], enough };
  }

  /** Take out what the 前台 read to its end. It reads in their order, so each one needs words after the one before it. */
  private check() {
    const { call } = this;
    if (!call) return;
    const toMs = call.now() + SLACK_MS;
    let unreadMs = -Infinity;
    for (const report of [...this.waiting]) {
      const { given } = report;
      if (!given) continue;
      if (!this.isRead(given, call, toMs) && !(given.fromMs - unreadMs > MIXED_MS && this.isTold(given, call))) {
        unreadMs = given.fromMs;
        continue;
      }
      this.waiting = this.waiting.filter((r) => r !== report);
      this.events.onRead();
    }
  }

  /** The 前台 read the text itself to its end. */
  private isRead({ fromMs, texts, alone }: Given, { transcript }: QuestionCall, toMs: number): boolean {
    const heard = transcript.frontWords(fromMs, toMs).filter((w) => w.at > this.read.wordMs);
    const said = heard.map((w) => w.word);
    const end = Math.min(...texts.map(({ text, core }) => readingEnd(core, text, said) ?? Infinity));
    if (end === Infinity) return false;
    const wordMs = heard[end].at;
    const sentence = transcript.front(fromMs).find((s) => s.startMs <= wordMs && wordMs <= s.endMs);
    if (alone && !alone.test(plain(sentence?.text ?? ""))) return false;
    this.read = { wordMs, sentenceMs: sentence?.endMs ?? wordMs };
    return true;
  }

  /**
   * The 前台 told it in its own words. No event says that these are about the result, or that they are complete. So the
   * result counts as told only when the 前台 had nothing else to say, and stopped by itself. In doubt, it stays.
   */
  private isTold({ fromMs, untilMs, texts: [{ core }], enough }: Given, { transcript, now, frontSpeaks }: QuestionCall): boolean {
    if (enough === Infinity) return false;
    const own = transcript.front(fromMs).filter((s) => s.startMs >= this.read.sentenceMs && s.startMs < untilMs && !ONLY_HEARD.test(plain(s.text)) && !PROMISE.test(s.text));
    for (let i = 0; i < own.length; ) {
      const telling = [own[i++]];
      while (i < own.length && own[i].startMs - telling.at(-1)!.endMs < SAME_TELLING_MS) telling.push(own[i++]);
      const text = telling.map((s) => s.text).join(" ");
      if (wordsOf(text).length < enough) continue;
      const { endMs } = telling.at(-1)!;
      if (now() < endMs + ENDED_MS || (frontSpeaks() && i === own.length)) return false;
      if (transcript.between(telling[0].startMs, endMs + ENDED_MS).some((s) => s.text)) return false;
      // The words of the result itself, but not to its end: a reading that stopped.
      if (isPartOf(core, text) && readingEnd(core, core, wordsOf(text)) === null) return false;
      this.read = { wordMs: endMs, sentenceMs: endMs };
      return true;
    }
    return false;
  }
}

const enoughFor = (text: string) => Math.min(half(text), SHORT_SENTENCE);
const half = (text: string) => Math.ceil(wordsOf(text).length / 2);
