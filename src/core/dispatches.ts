// Finds the 派工 that the 夥伴 does itself: 「下一頁」, 「上一頁」, 「不要看了」 and 「開新對話」. The 組長 gets all others.
// A 派工 has only an id, so this finds its words in the 逐字稿: they can come later, or not at all.
// It compares the times of the events, not the times when they arrive.
import { NEW_CONVERSATION, NEXT_PAGE, PREVIOUS_PAGE } from "./fixed-phrases";
import type { Clock, PageTurn } from "./ports";
import type { TeacherSentence, Transcript } from "./transcript";

export interface DispatchEvents {
  /** Is this sentence a fixed command that the 夥伴 does when it sees the words? Then its 派工 has nothing to do. */
  isFixed(sentence: TeacherSentence): boolean;
  /** The whole sentence of a 派工 is 「下一頁」 or 「上一頁」. */
  onPageTurn(id: string, to: PageTurn, sentence: TeacherSentence): void;
  /** The whole sentence is 「開新對話」. It ends this 通話. */
  onNewConversation(): void;
  /** This sentence is 「不要看了」 about the 視訊, and the 夥伴 did it when it saw the words. */
  stoppedVideo(sentence: TeacherSentence): boolean;
  /** This 派工 is for such a sentence. */
  onVideoStop(id: string, sentence: TeacherSentence): void;
  /** The 夥伴 does nothing itself for this 派工. It can come two times. */
  onOther(id: string): void;
}

/** A 派工 waits at most this long for its first words. */
const WORDS_LIMIT_MS = 2000;
/** A 派工 comes 0 to 1400 after the last word (VC-329). An older sentence can be the one before, so wait for other words first. */
const SOON_MS = 1400;
/** When no other words come, a sentence that ended at most this long before the 派工 is the one. */
const LATE_MS = 3000;
/** How much older than that the start of the sentence can be. */
const BEFORE_MS = 10_000;

interface Waiting { id: string; atMs: number; timer: unknown; late: boolean }

export class Dispatches {
  private readonly ids = new Set<string>();
  private waiting: Waiting[] = [];
  /** The last 派工 that got words, and its sentence. Every sentence that starts before `untilMs` has its 派工 already. */
  private last = { id: "", text: "", fromMs: -Infinity, untilMs: -Infinity, fixed: false, stop: null as TeacherSentence | null };

  constructor(private readonly clock: Clock, private readonly transcript: Transcript, private readonly events: DispatchEvents) {}

  /** The event of this 派工 came before. It can come two times. */
  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** The 前台 gave a new 派工. */
  add(id: string, atMs: number): void {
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
    if (more && !more.unclear) {
      // With more words, a fixed command can be something else: 「停止播放音樂」.
      const fixed = last.fixed && this.events.isFixed(more);
      this.last = { id: last.id, text: more.text, fromMs: more.startMs, untilMs: more.endMs, fixed, stop: null };
      if (last.fixed && !fixed) this.events.onOther(last.id);
    }
    for (const one of [...this.waiting]) this.check(one);
  }

  /** The 通話 is over. */
  close(): void {
    for (const { timer } of this.waiting) this.clock.clearTimeout(timer);
    this.waiting = [];
  }

  /** The sentences before this 派工 that have no 派工 yet. */
  private newSentences({ atMs }: Waiting) {
    return this.transcript.between(atMs - LATE_MS - BEFORE_MS, atMs).filter((s) => s.startMs > this.last.untilMs);
  }
  /** The sentence of the last 派工, when it has more words now. An echo that joined it adds none. */
  private lastWithMore(): TeacherSentence | undefined {
    const { id, text, fromMs, untilMs } = this.last;
    const now = id ? this.transcript.between(fromMs, untilMs + 1).find((s) => s.text) : undefined;
    return now && !text.includes(now.rest) ? now : undefined;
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
      if (words.complete) this.take(one, words);
      return;
    }
    if (!one.late) return;
    this.done(one);
    // The 前台 can give two 派工 for one sentence.
    const { stop } = this.last;
    if (stop && !sentences.length && one.atMs - stop.endMs <= LATE_MS) return this.events.onVideoStop(one.id, stop);
    const more = this.lastWithMore();
    if (more) this.last = { ...this.last, text: more.text, untilMs: more.endMs };
    this.events.onOther(one.id);
  }

  private take(one: Waiting, words: TeacherSentence) {
    this.done(one);
    const to = pageTurnOf(words);
    // The echo rule can leave only a part of the command, but the whole command is known.
    const text = to && words.unclear ? { next: "下一頁", previous: "上一頁" }[to] : words.text;
    this.last = { id: one.id, text, fromMs: words.startMs, untilMs: words.endMs, fixed: this.events.isFixed(words), stop: this.events.stoppedVideo(words) ? words : null };
    if (this.last.fixed) this.events.onOther(one.id);
    else if (words.says(NEW_CONVERSATION)) this.events.onNewConversation();
    else if (to) this.events.onPageTurn(one.id, to, words);
    else if (this.last.stop) this.events.onVideoStop(one.id, words);
    else this.events.onOther(one.id);
  }

  private done(one: Waiting) {
    this.clock.clearTimeout(one.timer);
    this.waiting = this.waiting.filter((w) => w !== one);
  }
}

const pageTurnOf = (sentence: TeacherSentence): PageTurn | null =>
  sentence.says(NEXT_PAGE) ? "next" : sentence.says(PREVIOUS_PAGE) ? "previous" : null;
