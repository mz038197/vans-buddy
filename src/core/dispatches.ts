// The 派工 of one 通話. A 派工 has only an id, so this finds its words in the 逐字稿: they can come later, or not at all.
// It compares the times of the events, not the times when they arrive.
import { HANG_UP } from "./fixed-phrases";
import type { Clock, DispatchWords } from "./ports";
import type { TeacherSentence, Transcript } from "./transcript";

export interface DispatchEvents {
  /** The words of a 派工 are complete. It comes one time for each sentence. */
  onWords(id: string, said: DispatchWords): void;
  /** More words of the sentence of `id` came. Returns false when it is too late to use them. */
  onMoreWords(id: string, words: string): boolean;
  /** The 前台 must ask the teacher: there are no words, or not all of them. */
  onUnclear(id: string): void;
  /** A second 派工 for the same sentence, or one for an echo. The 前台 must say nothing about it. */
  onNothing(id: string): void;
}

/** A 派工 waits at most this long for its first words. */
const WORDS_LIMIT_MS = 2000;
/** A 派工 comes 0 to 1400 after the last word (VC-329). An older sentence can be the one before, so wait for other words first. */
const SOON_MS = 1400;
/** When no other words come, a sentence that ended at most this long before the 派工 is the one. */
const LATE_MS = 3000;
/** A 派工 without new words, this soon after the one before it, is for the same sentence. */
const SAME_SENTENCE_MS = 2000;
/** How old the sentences in DispatchWords.before can be. */
const BEFORE_MS = 10_000;

interface Waiting { id: string; atMs: number; timer: unknown; late: boolean }

export class Dispatches {
  private readonly ids = new Set<string>();
  private waiting: Waiting[] = [];
  /** The last 派工 that got words, and its sentence. Every sentence that starts before `untilMs` has its 派工 already. */
  private last = { id: "", atMs: -Infinity, text: "", fromMs: -Infinity, untilMs: -Infinity };
  /** The 前台 asked because of an echo. It must not ask again for the echo of its own question. */
  private askedForEcho = false;

  constructor(private readonly clock: Clock, private readonly transcript: Transcript, private readonly events: DispatchEvents) {}

  /** The 前台 gave a 派工. */
  add(id: string, atMs: number): void {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    const one: Waiting = { id, atMs, late: false, timer: this.clock.setTimeout(() => {
      one.late = true;
      this.check(one);
    }, WORDS_LIMIT_MS) };
    this.waiting.push(one);
    this.check(one);
  }

  /** The 逐字稿 changed: more words came, or a sentence is complete. */
  update(): void {
    const { last } = this;
    const more = this.lastWithMore();
    if (more && !more.unclear && this.events.onMoreWords(last.id, more.text)) this.last = { ...last, text: more.text, fromMs: more.startMs, untilMs: more.endMs };
    for (const one of [...this.waiting]) this.check(one);
  }

  /** The 通話 is over. Returns true when the teacher asked for something that nobody does now. */
  close(): boolean {
    const lost = this.waiting.some((one) => {
      const words = this.newSentences(one).filter((s) => s.text).at(-1);
      return words ? !words.says(HANG_UP) : !this.isSecond(one);
    });
    for (const { timer } of this.waiting) this.clock.clearTimeout(timer);
    this.waiting = [];
    return lost;
  }

  /** The sentences before this 派工 that have no 派工 yet. */
  private newSentences({ atMs }: Waiting) {
    return this.transcript.between(atMs - LATE_MS - BEFORE_MS, atMs).filter((s) => s.startMs > this.last.untilMs);
  }
  /** The sentence of the last 派工, when it has more words now. An echo after it adds none. */
  private lastWithMore(): TeacherSentence | undefined {
    const { id, text, fromMs, untilMs } = this.last;
    return id ? this.transcript.between(fromMs, untilMs + 1).find((s) => s.text && s.text !== text) : undefined;
  }

  private isSecond({ atMs }: Waiting) {
    return atMs <= this.last.atMs + SAME_SENTENCE_MS;
  }

  private check(one: Waiting) {
    const sentences = this.newSentences(one);
    const words = sentences.filter((s) => s.text).at(-1);
    const newest = sentences.at(-1);
    // A long echo came after the words, so the 派工 can be for the echo.
    const afterEcho = newest?.text === "" && newest.unclear;
    const age = words ? one.atMs - words.endMs : Infinity;
    if (words && (age <= SOON_MS || (one.late && age <= LATE_MS && !afterEcho))) {
      if (words.complete) this.take(one, words, sentences);
      return;
    }
    if (!one.late) return;
    this.done(one);
    const more = this.lastWithMore();
    if (more) {
      // The first part is at work already. Do not do the sentence twice, and do not lose the rest.
      this.last = { ...this.last, text: more.text, untilMs: more.endMs };
      return this.events.onUnclear(one.id);
    }
    if (this.isSecond(one)) return this.events.onNothing(one.id);
    if (newest?.text === "") {
      if (this.askedForEcho) return this.events.onNothing(one.id);
      this.askedForEcho = true;
    }
    this.events.onUnclear(one.id);
  }

  private take(one: Waiting, words: TeacherSentence, sentences: TeacherSentence[]) {
    this.done(one);
    this.last = { id: one.id, atMs: one.atMs, text: words.text, fromMs: words.startMs, untilMs: words.endMs };
    if (words.unclear) return this.events.onUnclear(one.id);
    this.askedForEcho = false;
    const before = sentences.filter((s) => s.text && !s.unclear && s.endMs < words.startMs && s.endMs >= words.startMs - BEFORE_MS);
    this.events.onWords(one.id, { words: words.text, before: before.map((s) => s.text) });
  }

  private done(one: Waiting) {
    this.clock.clearTimeout(one.timer);
    this.waiting = this.waiting.filter((w) => w !== one);
  }
}
