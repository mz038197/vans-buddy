// The 派工 of one 通話. A 派工 has only an id, so this finds its words in the 逐字稿: they can come later, or not at all.
// It compares the times of the events, not the times when they arrive.
import { NEW_CONVERSATION, NEXT_PAGE, PREVIOUS_PAGE } from "./fixed-phrases";
import type { Clock, DispatchWords, PageTurn } from "./ports";
import type { TeacherSentence, Transcript } from "./transcript";

export interface DispatchEvents {
  /** Is this sentence a fixed command that the 夥伴 does when it sees the words? Then its 派工 has nothing to do. */
  isFixed(sentence: TeacherSentence): boolean;
  /** The words of a 派工 are complete. It comes one time for each sentence. `sentences`: those of `said`, with their times. The last one is the sentence of the 派工. */
  onWords(id: string, said: DispatchWords, sentences: TeacherSentence[]): void;
  /** The same, when the whole sentence is 「下一頁」 or 「上一頁」. */
  onPageTurn(id: string, to: PageTurn, said: DispatchWords, sentences: TeacherSentence[]): void;
  /** The whole sentence is 「開新對話」. It ends this 通話. */
  onNewConversation(): void;
  /** More words of the sentence of `id` came. Returns false when it is too late to use them. */
  onMoreWords(id: string, words: string): boolean;
  /** The 前台 must ask the teacher: there are no words, or not all of them. */
  onUnclear(id: string): void;
  /**
   * There are no new words, and the 派工 can be for the sentence before it, which is a 指令 already, or for a new one.
   * The 前台 must ask, but only for something new.
   */
  onMaybeSecond(id: string): void;
  /** A second 派工 for the same sentence, one for the echo of a question, or one for a fixed command. The 前台 must say nothing about it. */
  onNothing(id: string): void;
}

/** A 派工 waits at most this long for its first words. */
const WORDS_LIMIT_MS = 2000;
/** A 派工 comes 0 to 1400 after the last word (VC-329). An older sentence can be the one before, so wait for other words first. */
const SOON_MS = 1400;
/** When no other words come, a sentence that ended at most this long before the 派工 is the one. */
const LATE_MS = 3000;
/**
 * A 派工 without new words, this soon after the one before it or after its sentence, is for the same sentence: a new
 * sentence needs 700 of quiet and some words.
 */
const SAME_SENTENCE_MS = 1200;
/** Until this long after the one before it, it can be for the same sentence or for a new one. */
const MAYBE_SAME_MS = 4000;
/** An echo that starts this soon after a 派工 that made the 前台 ask is the echo of that question. */
const QUESTION_MS = 8000;
/** How old the sentences in DispatchWords.before can be. */
const BEFORE_MS = 10_000;

interface Waiting { id: string; atMs: number; timer: unknown; late: boolean }

export class Dispatches {
  private readonly ids = new Set<string>();
  private waiting: Waiting[] = [];
  /** The last 派工 that got words, and its sentence. Every sentence that starts before `untilMs` has its 派工 already. */
  private last = { id: "", atMs: -Infinity, text: "", fromMs: -Infinity, untilMs: -Infinity, unclear: false, fixed: false };
  /** The time of the last 派工 that made the 前台 ask. It must not ask again for the echo of its own question. */
  private askedMs = -Infinity;
  /** 「全部停」 came at this time. What the teacher said before it is not a 指令 any more. */
  private droppedMs = -Infinity;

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
    if (more && last.fixed && !more.unclear) {
      // Nothing is at work for 「停止」. With more words it can be a 指令: 「停止播放音樂」.
      const fixed = this.events.isFixed(more);
      this.last = { ...last, text: more.text, fromMs: more.startMs, untilMs: more.endMs, fixed };
      if (!fixed) this.events.onWords(last.id, { words: more.text, before: [] }, [more]);
    } else if (more && !more.unclear && this.events.onMoreWords(last.id, more.text)) this.last = { ...last, text: more.text, fromMs: more.startMs, untilMs: more.endMs };
    for (const one of [...this.waiting]) this.check(one);
  }

  /** 「全部停」: forget each sentence that started before `atMs`, also when its 派工 or its words come later. */
  drop(atMs: number): void {
    this.droppedMs = Math.max(this.droppedMs, atMs);
    for (const one of this.waiting.filter((w) => w.atMs < atMs)) {
      this.done(one);
      this.events.onNothing(one.id);
    }
  }

  /** A 派工 still waits for its words. */
  get open(): boolean {
    return this.waiting.length > 0;
  }

  /** The 通話 is over. Returns true when the teacher asked for something that nobody does now. */
  close(): boolean {
    const lost = this.waiting.some((one) => {
      const words = this.newSentences(one).filter((s) => s.text).at(-1);
      return words ? !this.events.isFixed(words) : !this.isSecond(one);
    });
    for (const { timer } of this.waiting) this.clock.clearTimeout(timer);
    this.waiting = [];
    return lost;
  }

  /** The sentences before this 派工 that have no 派工 yet. */
  private newSentences({ atMs }: Waiting) {
    return this.transcript.between(atMs - LATE_MS - BEFORE_MS, atMs).filter((s) => s.startMs > this.last.untilMs && s.startMs >= this.droppedMs);
  }
  /** The sentence of the last 派工, as it is now. */
  private lastSentence(): TeacherSentence | undefined {
    const { id, fromMs, untilMs } = this.last;
    return id ? this.transcript.between(fromMs, untilMs + 1).find((s) => s.text) : undefined;
  }
  /** The same, when it has more words now. An echo that joined it adds none. */
  private lastWithMore(): TeacherSentence | undefined {
    const now = this.lastSentence();
    return now && !this.last.text.includes(now.rest) ? now : undefined;
  }

  private isSecond({ atMs }: Waiting) {
    return atMs <= Math.max(this.last.atMs, this.lastSentence()?.endMs ?? -Infinity, this.askedMs, this.droppedMs) + SAME_SENTENCE_MS;
  }

  private check(one: Waiting) {
    if (!this.waiting.includes(one)) return; // The one before it ended the 通話.
    const sentences = this.newSentences(one);
    const spoken = sentences.filter((s) => s.text);
    // After 「下一頁」 or 「開新對話」 the teacher goes on with the lecture at once. A sentence that was not over yet is not the one.
    const over = spoken.filter((s) => s.endMs <= one.atMs).at(-1);
    const words = over && one.atMs - over.endMs <= SOON_MS && (pageTurnOf(over) || over.says(NEW_CONVERSATION)) ? over : spoken.at(-1);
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
      return this.ask(one);
    }
    const ofQuestion = newest?.text === "" && newest.startMs > this.askedMs && newest.startMs <= this.askedMs + QUESTION_MS;
    if (ofQuestion && one.atMs <= newest.endMs + SOON_MS) return this.events.onNothing(one.id);
    // Something was said after the 派工 before this one. It looks like an echo, but the teacher can have said the same words.
    const maybeNew = afterEcho && newest.endMs > Math.max(this.last.atMs, this.askedMs);
    if (this.isSecond(one) && !maybeNew) return this.events.onNothing(one.id);
    this.ask(one, !this.last.unclear && one.atMs <= this.last.atMs + MAYBE_SAME_MS);
  }

  private ask({ id, atMs }: Waiting, maybeSecond = false) {
    this.askedMs = atMs;
    if (maybeSecond) this.events.onMaybeSecond(id);
    else this.events.onUnclear(id);
  }

  private take(one: Waiting, words: TeacherSentence, sentences: TeacherSentence[]) {
    this.done(one);
    const to = pageTurnOf(words);
    const newConversation = words.says(NEW_CONVERSATION);
    const unclear = words.unclear && !to && !newConversation;
    // The echo rule can leave only a part of the command, but the whole command is known.
    const text = to && words.unclear ? { next: "下一頁", previous: "上一頁" }[to] : words.text;
    this.last = { id: one.id, atMs: one.atMs, text, fromMs: words.startMs, untilMs: words.endMs, unclear, fixed: this.events.isFixed(words) };
    if (this.last.fixed) return this.events.onNothing(one.id);
    if (unclear) return this.ask(one);
    if (newConversation) return this.events.onNewConversation();
    this.askedMs = -Infinity;
    const afterFixed = sentences.slice(sentences.map((s) => this.events.isFixed(s)).lastIndexOf(true) + 1);
    const before = afterFixed.filter((s) => s.text && !s.unclear && s.endMs < words.startMs && s.endMs >= words.startMs - BEFORE_MS);
    const said = { words: text, before: before.map((s) => s.text) };
    if (to) this.events.onPageTurn(one.id, to, said, [...before, words]);
    else this.events.onWords(one.id, said, [...before, words]);
  }

  private done(one: Waiting) {
    this.clock.clearTimeout(one.timer);
    this.waiting = this.waiting.filter((w) => w !== one);
  }
}

const pageTurnOf = (sentence: TeacherSentence): PageTurn | null =>
  sentence.says(NEXT_PAGE) ? "next" : sentence.says(PREVIOUS_PAGE) ? "previous" : null;
