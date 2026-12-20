// What both sides said in one call, and when. It only keeps and answers; it decides nothing.
// The sounds come from the audio itself (renderer/live-call.js). The words come from the events of OpenAI.

export interface Heard { text: string; startMs: number; endMs: number; at: number }
/** A time with sound. `end` is null while it goes on. */
export interface Sound { start: number; end: number | null }
/** What the 前台 gave to the program. The event has no words: the program takes them from the transcript. */
export interface Delegation { id: string; at: number }

/** Sounds with a shorter break are one answer. */
const SAME_ANSWER_MS = 1500;
/** Words with a longer break are another sentence. The times are from the event, so a slow network does not matter. */
const NEW_SENTENCE_MS = 700;
/** Two edges that agree this much belong to the same clock. */
const SAME_CLOCK_MS = 150;
/** The words arrive at most this much after they were said. */
const SLOWEST_WORDS_MS = 2500;
/** The sound of a sentence can end this much before or after its last word. More than that is noise or the speaker. */
const SAME_END_MS = 300;
/** The shortest voice that can be a sentence. The speaker in the microphone was at most 140 ms. */
const VOICE_MS = 400;

const textOf = (words: Heard[]): string => words.map((h) => h.text).join("").trim();
/** The words after the last long break. */
export function lastSentenceOf(list: Heard[]): string {
  let from = list.length - 1;
  while (from > 0 && list[from].startMs - list[from - 1].endMs <= NEW_SENTENCE_MS) from--;
  return textOf(list.slice(Math.max(0, from)));
}

export class Talk {
  readonly teacher: Heard[] = [];
  readonly front: Heard[] = [];
  readonly sounds: { teacher: Sound[]; front: Sound[] } = { teacher: [], front: [] };
  readonly delegations: Delegation[] = [];
  /** When the screen showed each sentence of trial E. Empty in the other trials. */
  readonly turns: { at: number; say: string }[] = [];

  /** Take one event of the data channel. */
  data(event: { type?: string; delta?: string; start_ms?: number; end_ms?: number; delegation?: { id?: string; target?: string } }, at: number): void {
    if (event.type === "session.input_transcript.delta" || event.type === "session.output_transcript.delta") {
      const list = event.type === "session.input_transcript.delta" ? this.teacher : this.front;
      list.push({ text: event.delta ?? "", startMs: event.start_ms ?? 0, endMs: event.end_ms ?? 0, at });
    } else if (event.type === "session.delegation.created" && event.delegation?.id) this.delegations.push({ id: event.delegation.id, at });
  }

  sound(who: "teacher" | "front", on: boolean, at: number): void {
    const list = this.sounds[who];
    const last = list.at(-1);
    if (on) {
      if (last && last.end === null) return;
      list.push({ start: at, end: null });
    } else if (last && last.end === null) last.end = at;
  }

  wordsSince(who: "teacher" | "front", at: number): string {
    return this[who].filter((h) => h.at >= at).map((h) => h.text).join("").trim();
  }

  /**
   * The events count from the start of the session, and the sounds have the time of this computer. The words arrive late,
   * and a sound can be noise or the speaker. So look for the one difference on which most edges of words and sounds agree.
   */
  private clock(): number {
    const words = this.teacher;
    if (!words.length) return 0;
    const latest = Math.min(...words.map((h) => h.at - h.endMs));
    const starts = words.filter((h, i) => !i || h.startMs - words[i - 1].endMs > NEW_SENTENCE_MS).map((h) => h.startMs);
    const ends = words.filter((h, i) => h.text.trim() && !words.slice(i + 1, i + 2).some((x) => x.startMs - h.endMs <= NEW_SENTENCE_MS)).map((h) => h.endMs);
    const all = [...starts.flatMap((ms) => this.sounds.teacher.map((s) => s.start - ms)), ...ends.flatMap((ms) => this.sounds.teacher.flatMap((s) => (s.end === null ? [] : [s.end - ms])))]
      .filter((d) => d <= latest + SAME_CLOCK_MS && d >= latest - SLOWEST_WORDS_MS)
      .sort((a, b) => a - b);
    let best: number[] = [];
    for (const d of all) {
      const near = all.filter((x) => x >= d && x <= d + 2 * SAME_CLOCK_MS);
      if (near.length > best.length) best = near;
    }
    return best.length >= 3 ? best[best.length >> 1] : latest;
  }

  /** The sentence on the screen at this time. -1: none. */
  turnAt(at: number): number {
    return this.turns.filter((t) => t.at <= at).length - 1;
  }
  /** Words belong to the sentence that was on the screen when the teacher said them, not when they arrived. */
  private turnsOfWords(): { word: Heard; turn: number }[] {
    const clock = this.turns.length ? this.clock() : 0;
    return this.teacher.map((word) => ({ word, turn: this.turns.length ? this.turnAt(word.startMs + clock + SAME_CLOCK_MS) : -1 }));
  }
  wordsOfTurn(turn: number): Heard[] {
    return this.turnsOfWords().filter((w) => w.turn === turn).map((w) => w.word);
  }
  textOfTurn(turn: number): string {
    return textOf(this.wordsOfTurn(turn));
  }

  /**
   * The words of a 派工 that came at `at`, and the sentence that it belongs to. A 派工 can come when the next sentence is
   * on the screen already. `takenUntil` and `takenTurn`: what the work before it used.
   */
  wordsOfWork(at: number, takenUntil: number, takenTurn: number): { words: Heard[]; turn: number } {
    const fresh = this.turnsOfWords().filter((w) => w.word.at >= takenUntil || w.turn > takenTurn);
    if (!this.turns.length) return { words: fresh.map((w) => w.word), turn: -1 };
    const clock = this.clock();
    const said = fresh.filter((w, i) => w.word.text.trim() && !fresh.slice(i + 1, i + 2).some((x) => x.word.startMs - w.word.endMs <= NEW_SENTENCE_MS));
    const last = said.filter((w) => w.word.endMs + clock <= at + SAME_CLOCK_MS).at(-1) ?? said.at(-1);
    // No words came. When nobody has read the sentence on the screen to its end, the work is a late one of the sentence before it.
    if (!last) {
      const turn = this.turnAt(at);
      const shown = this.turns[turn]?.at ?? 0;
      const read = this.wordsOfTurn(turn).length > 0 || this.sounds.teacher.some((s) => s.end !== null && s.end <= at && s.end - Math.max(s.start, shown) >= VOICE_MS);
      return { words: [], turn: !read && turn > 0 ? turn - 1 : turn };
    }
    return { words: fresh.filter((w) => w.turn === last.turn).map((w) => w.word), turn: last.turn };
  }

  /** Seconds from the end of these words to the first sound of the 前台. null: it made no sound
   * before `until`, when the next sentence came. Noise does not count. */
  waitAfter(words: Heard[], until: number): number | null {
    const real = words.filter((h) => h.text.trim());
    if (!real.length) return null;
    const clock = this.clock();
    const end = real.at(-1)!.endMs + clock;
    const sounds = this.sounds.teacher.flatMap((s) => (s.end !== null && Math.abs(s.end - end) <= SAME_END_MS ? [s.end] : []));
    const said = sounds.sort((a, b) => Math.abs(a - end) - Math.abs(b - end))[0] ?? end;
    const front = this.firstSound("front", real[0].startMs + clock);
    return front && front.start < until ? Math.max(0, front.start - said) / 1000 : null;
  }

  /** The answers of the 前台: its sounds, with short breaks closed. */
  answers(): Sound[] {
    const out: Sound[] = [];
    for (const s of this.sounds.front) {
      const last = out.at(-1);
      if (last && last.end !== null && s.start - last.end < SAME_ANSWER_MS) last.end = s.end;
      else out.push({ ...s });
    }
    return out;
  }

  firstSound(who: "teacher" | "front", since: number): Sound | null {
    return this.sounds[who].find((s) => s.start >= since) ?? null;
  }

  /** Nobody of this side spoke for `ms`. */
  quiet(who: "teacher" | "front", now: number, ms: number): boolean {
    const last = this.sounds[who].at(-1);
    return !last || (last.end !== null && now - last.end >= ms);
  }

  lastWordsAt(who: "teacher" | "front"): number {
    return this[who].at(-1)?.at ?? 0;
  }
}
