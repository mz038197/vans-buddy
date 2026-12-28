// 待回報 of the 新版 (ADR 0008): the results that the teacher did not hear yet. The next 通話 starts with them.
// The questions that wait are in team-questions.ts. They always go first.
import { plain } from "./fixed-phrases";
import { endForFront, forFront } from "./front";
import type { BuddyLanguage } from "./language";
import type { Clock } from "./ports";
import { type CommandEnd, ofEnd, type Output, shown } from "./privacy";
import { hasWordsOf, readingEnd } from "./read-aloud";
import { isPlainYes } from "./teacher-question";
import { TEXT } from "./text";
import type { Transcript } from "./transcript";

/** The connected 通話, for the questions and the 待回報. All its times count from its start, as in the events. */
export interface ConnectedCall {
  readonly transcript: Transcript;
  now(): number;
  frontSpeaks(): boolean;
}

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
/** A longer break in the voice of the 前台 ends what it was telling. So do words of the teacher in a break. */
const SAME_TELLING_MS = 2000;
/** The 前台 ended by itself when the teacher said no more than a plain yes, and the 通話 went on, for this time after its last word. */
const ENDED_MS = 700;

export interface ReportEvents<Source> {
  /** Let the 前台 read it aloud. `source`: the 派工 of its 指令, in an earlier 通話. */
  onSay(source: Source, text: Output): void;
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
  /** How the 前台 reads it in 隱私模式. */
  readonly hidden: Reading;
  /** What the 前台 of this 通話 got, or null. */
  given: Given | null;
  /** The 前台 told a part of it, or told it in a short way, in an earlier 通話. It comes back only one time for this. */
  partlyTold: boolean;
  /** The 夥伴 does not give it to the 前台 (again) in this 通話. */
  said: boolean;
}
interface Words { text: string; core: string }
/** The 前台 must read one of `texts`. `alone`: the text counts only in a sentence with nothing else in it. */
interface Reading { texts: Words[]; alone?: RegExp }
/** `fromMs`: when the 前台 got it the first time in this 通話. */
interface Given extends Reading { fromMs: number }
/** What the 前台 said without a break. */
interface Telling { startMs: number; endMs: number }

const words = (text: string): Words => ({ text, core: text });
/** The one word of 隱私模式, in each 夥伴語言 (see the instructions of the 前台), and other ways to say it. A 「好」 is not one: it can be the answer to a 派工. */
const DONE = [TEXT.privateDone, "做好", "做完", "done"].map(words);
const FAILED = [TEXT.privateFailed, "沒有做成", "沒做成", "failed"].map(words);
/** A sentence with one or more of these words and nothing else. 「完成後告訴你」 is not one. */
const ONLY_HIDDEN = new RegExp(`^(?:${[...DONE, ...FAILED].map((w) => w.text).join("|")}|好的?|嗯|都|已經|全部|這件事|了|囉|啦|ok|okay|its|all)+$`);

export class WaitingReports<Source> {
  /** Oldest first. During a 通話, also the results that the 前台 got but did not say yet. */
  private waiting: Report<Source>[] = [];
  private call: ConnectedCall | null = null;
  /** The results that the next 通話 starts with. */
  private opened: { report: Report<Source>; reading: Reading }[] = [];
  /** Until where the words of the 前台 belong to a result that is read. */
  private readMs = -Infinity;
  private timer: unknown = null;

  constructor(private readonly clock: Clock, private readonly events: ReportEvents<Source>) {}

  get count(): number {
    return this.waiting.length;
  }
  /** The newest one, for the bubble. */
  get newest(): Output | null {
    return this.waiting.at(-1)?.text ?? null;
  }

  /** A 指令 ended. In a connected 通話, the 前台 gets the result at the same time. `about`: the 指令, in the words of the teacher. `later`: a 聽寫 goes on, so it gets the result at told(). `language`: that of the result, when it can be another one than 繁體中文. */
  add(source: Source, about: string, end: CommandEnd, later = false, language?: BuddyLanguage): void {
    const named = (text: string): CommandEnd => ({ ...end, text: TEXT.questionAbout(about, text, language) });
    const letters = [...end.text];
    const core = letters.length > READ_LETTERS ? `${letters.slice(0, READ_LETTERS).join("")}…` : end.text;
    const hidden: Reading = end.interrupted ? { texts: [words(TEXT.interrupted)] } : { texts: end.ok ? DONE : FAILED, alone: ONLY_HIDDEN };
    this.waiting.push({ source, full: end.text, text: ofEnd(named(end.text)), aloud: endForFront(named(core)), core, hidden, given: null, partlyTold: false, said: this.call !== null });
    if (!later) this.told(source);
  }

  /** The 前台 gets the result of `source` now. Its words before this were about something else. */
  told(source: Source): void {
    const { call } = this;
    if (!call) return;
    for (const report of this.waiting)
      if (report.source === source && !report.given) report.given = { fromMs: call.now(), ...this.reading(report, words(report.full)) };
  }

  /** What the 前台 of a new 通話 reads first, or undefined when nothing waits. `question`: the open one. */
  opening(question: string | null): string | undefined {
    const privacyMode = this.events.privacyMode();
    // 「完成」 can be a part of the question too. So then the 前台 gets the results one by one, after the question.
    const first = privacyMode && question !== null ? [] : this.waiting.slice(0, OPENING_REPORTS);
    this.opened = first.map((report) => ({ report, reading: this.reading(report, { text: report.aloud.full, core: report.core }) }));
    const all = [...(question === null ? [] : [forFront.question([...question].slice(0, QUESTION_LETTERS).join(""))]), ...first.flatMap((r) => shown(r.aloud, privacyMode) ?? [])];
    return all.length ? forFront.waiting(all) : undefined;
  }

  connected(call: ConnectedCall): void {
    this.call = call;
    this.readMs = -Infinity;
    for (const { report, reading } of this.opened) report.given = { fromMs: 0, ...reading };
    this.wait();
  }

  /** The 通話 ends now. What the 前台 did not read to its end waits for the next one, but see checkPartlyTold(). */
  disconnected(): void {
    this.check();
    this.checkPartlyTold();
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
      next.given = { fromMs: next.given?.fromMs ?? call.now(), ...this.reading(next, { text: next.aloud.full, core: next.core }) };
      this.events.onSay(next.source, next.aloud);
    }
    this.wait();
  }

  /** What the 前台 must read when it gets `report` now. `text` is for when 隱私模式 is off. */
  private reading(report: Report<Source>, text: Words): Reading {
    return this.events.privacyMode() ? report.hidden : { texts: [text] };
  }

  /** Take out what the 前台 read to its end. It reads in their order, so each one needs words after the one before it. */
  private check() {
    const { call } = this;
    if (!call) return;
    const toMs = call.now() + SLACK_MS;
    for (const report of [...this.waiting]) {
      if (!report.given || !this.isRead(report.given, call, toMs)) continue;
      this.waiting = this.waiting.filter((r) => r !== report);
    }
  }

  /** The 前台 read the text itself to its end, in one telling. */
  private isRead({ fromMs, texts, alone }: Given, { transcript }: ConnectedCall, toMs: number): boolean {
    const heard = transcript.frontWords(fromMs, toMs).filter((w) => w.at > this.readMs);
    for (const { startMs, endMs } of this.tellings(fromMs)) {
      const told = heard.filter((w) => w.at >= startMs && w.at <= endMs);
      const end = Math.min(...texts.map(({ text, core }) => readingEnd(core, text, told.map((w) => w.word)) ?? Infinity));
      if (end === Infinity) continue;
      const { at } = told[end];
      if (alone && !alone.test(plain(transcript.front(fromMs).find((s) => s.startMs <= at && at <= s.endMs)?.text ?? ""))) continue;
      this.readMs = at;
      return true;
    }
    return false;
  }

  /**
   * The 前台 can stop in the middle, or tell a result in one short sentence. No event and no words tell which one it was.
   * So a result with some of its words told comes back one time. The second time, the teacher heard it two times.
   * When the teacher or the end of the 通話 cut the 前台 off, it does not count.
   */
  private checkPartlyTold() {
    const { call } = this;
    if (!call) return;
    this.waiting = this.waiting.filter((report) => {
      const { given } = report;
      if (!given || given.alone) return true;
      const heard = call.transcript.frontWords(given.fromMs, Infinity).filter((w) => w.at > this.readMs);
      const told = this.tellings(given.fromMs).some(({ startMs, endMs }, i, all) => {
        const cutOff = call.now() < endMs + ENDED_MS || (call.frontSpeaks() && i === all.length - 1) || this.teacherTalks(startMs, endMs + ENDED_MS);
        return !cutOff && hasWordsOf(given.texts[0].core, heard.filter((w) => w.at >= startMs && w.at <= endMs).map((w) => w.word));
      });
      const again = !told || !report.partlyTold;
      report.partlyTold ||= told;
      return again;
    });
  }

  private tellings(fromMs: number): Telling[] {
    const { call } = this;
    const out: Telling[] = [];
    for (const { startMs, endMs } of call?.transcript.front(fromMs) ?? []) {
      const last = out.at(-1);
      const goesOn = last && startMs - last.endMs < SAME_TELLING_MS && !this.teacherTalks(last.endMs - SLACK_MS, startMs);
      if (goesOn) last.endMs = endMs;
      else out.push({ startMs, endMs });
    }
    return out;
  }

  /** A plain yes does not stop the 前台. */
  private teacherTalks(fromMs: number, toMs: number): boolean {
    return this.call?.transcript.between(fromMs, toMs).some((s) => s.text && !isPlainYes(s.text)) ?? false;
  }
}
