// The 逐字稿 of one 通話. It makes sentences of the teacher from the pieces that come, and leaves out the echo of the speaker.
// All times inside it are the times of the events, because the pieces can arrive late and in any order.
import { plain, type FixedPhrases } from "./fixed-phrases";
import type { CallEvent, Clock, DialogueLine } from "./ports";

type Words = Extract<CallEvent, { type: "words" }>;

/** One sentence of the teacher. */
export interface TeacherSentence {
  /** What the teacher said, without the echo of the 前台. "" when all of it was echo. */
  text: string;
  /** The same, without the few words at its ends that can be an echo or not. */
  rest: string;
  startMs: number;
  endMs: number;
  /** No more words of it arrived for some time. */
  complete: boolean;
  /**
   * The echo rule left out more than a short 「好」, so `text` can be only the rest of what the teacher said: 「把音量調小」
   * during 「把音量調大」 of the 前台 leaves 「小」. Never do such a rest as a 指令.
   */
  unclear: boolean;
  /**
   * Is the whole sentence this command? When the 前台 did not say the command itself, the echo rule cannot hide it:
   * the teacher can always interrupt the 前台.
   */
  says(command: FixedPhrases): boolean;
}

/** A longer break between two pieces starts a new sentence. Punctuation does not count: it can be missing. */
export const NEW_SENTENCE_MS = 700;
/** A sentence is complete when no more words of it arrive for this time. */
const SETTLE_MS = 700;
/** Until this long after the 前台 spoke, the same words are its echo. */
const ECHO_MS = 1000;
/** The times of a word and of its echo differ at most this much (200 to 400 in VC-329). */
const ECHO_DELAY_MS = 500;
/** A match of this many words (Chinese: characters) is an echo, also in a long sentence. Shorter ones are common: 「把」, 「打開」. */
const ECHO_WORDS = 3;
/** The short answers of the 前台. A 指令 without one of them is still the full 指令. */
const SHORT_ANSWER = /^(好的?|收到|沒問題|嗯|ok|okay|sure)+$/;

/** Is this only a short answer, such as 「好。」? */
export const isShortAnswer = (text: string) => SHORT_ANSWER.test(plain(text));
/** A sentence, or a part of one, with its times. */
export interface Line extends DialogueLine { startMs: number; endMs: number }

/** `order`: 1 for the first piece that arrived, 2 for the next one. */
interface Piece { text: string; startMs: number; endMs: number; order: number; settled?: true }
/** One word of English, or one Chinese character. `at`: its time. `from` and `to`: its place in the text. */
interface Unit { key: string; at: number; from: number; to: number }

export class Transcript {
  /** In the order of their times. Never a piece with only spaces. */
  private readonly pieces = { teacher: [] as Piece[], front: [] as Piece[] };
  private readonly timers = new Set<unknown>();
  private arrived = 0;

  /**
   * `onSentence` gets each sentence of the teacher when it is complete. When more words of it come after that, it gets
   * the longer sentence again.
   */
  constructor(private readonly clock: Clock, private readonly onSentence: (sentence: TeacherSentence) => void) {}

  hear({ who, text, startMs, endMs }: Words): void {
    if (!text.trim()) return;
    const list = this.pieces[who];
    const piece: Piece = { text, startMs, endMs, order: ++this.arrived };
    let place = list.length;
    while (place > 0 && list[place - 1].startMs > startMs) place--;
    list.splice(place, 0, piece);
    if (who === "front") return;
    const timer = this.clock.setTimeout(() => {
      this.timers.delete(timer);
      piece.settled = true;
      const words = sentenceAround(list, piece);
      // A later piece of the same sentence has its own timer.
      if (words.every((p) => p.order <= piece.order)) this.onSentence(this.sentence(words));
    }, SETTLE_MS);
    this.timers.add(timer);
  }

  /** The sentences of the teacher that started before `toMs` and ended at `fromMs` or later, oldest first. The last ones can be incomplete. `limit`: only this many of the newest. */
  between(fromMs: number, toMs: number, limit = Infinity): TeacherSentence[] {
    const list = this.pieces.teacher;
    const out: TeacherSentence[] = [];
    for (let i = list.length - 1; i >= 0 && out.length < limit; ) {
      const words = sentenceAround(list, list[i]);
      i -= words.length;
      if (endOf(words) < fromMs) break;
      if (words[0].startMs < toMs) out.unshift(this.sentence(words));
    }
    return out;
  }

  /** What the 前台 said in pieces that started at `fromMs` or later, oldest first. */
  front(fromMs: number): { text: string; startMs: number; endMs: number }[] {
    const list = this.pieces.front.filter((p) => p.startMs >= fromMs);
    const out: { text: string; startMs: number; endMs: number }[] = [];
    for (let i = 0; i < list.length; ) {
      const words = sentenceAround(list, list[i]);
      i += words.length;
      out.push({ text: textOf(words), startMs: words[0].startMs, endMs: endOf(words) });
    }
    return out;
  }

  /** The words of the 前台 (from wordsOf) from `fromMs` on, in the pieces that ended until `toMs`. `at`: the time of the word. */
  frontWords(fromMs: number, toMs: number): { word: string; at: number }[] {
    const pieces = this.pieces.front.filter((p) => p.endMs >= fromMs && p.endMs <= toMs);
    return unitsOf(pieces).flatMap(({ key, at }) => (at >= fromMs ? [{ word: key, at }] : []));
  }

  /**
   * The newest sentences of both sides that started before `toMs`, at most `limit`, in the order of the times. The echo
   * and an unclear rest of a sentence are not in it. A long 通話 has thousands of sentences, so it does not look at all of them.
   */
  dialogue(limit: number, toMs = Infinity): (DialogueLine & { startMs: number })[] {
    const front: (DialogueLine & { startMs: number })[] = [];
    const list = this.pieces.front;
    for (let i = list.length - 1; i >= 0 && front.length < limit; ) {
      const words = sentenceAround(list, list[i]);
      i -= words.length;
      if (words[0].startMs < toMs) front.push({ who: "front", text: textOf(words), startMs: words[0].startMs });
    }
    const teacher = this.between(-Infinity, toMs, limit).filter((s) => s.text && !s.unclear).map(({ text, startMs }) => ({ who: "teacher" as const, text, startMs }));
    return [...teacher, ...front].sort((a, b) => a.startMs - b.startMs).slice(-limit);
  }

  /** How many pieces arrived until now. */
  get pieceCount(): number {
    return this.arrived;
  }

  /**
   * What both sides said, only from the pieces that arrived after piece number `piece` and started at `fromMs` or later,
   * oldest first. The echo is not in it. `own`: sentences that the 夥伴 does itself. Late words can join one of them at its start,
   * and then only the late words are in it.
   */
  linesAfter(piece: number, fromMs: number, own: readonly TeacherSentence[] = []): Line[] {
    return this.allAfter(piece, fromMs, own).filter(({ text }) => text);
  }

  /** The whole sentences of the teacher that the echo rule left out in the same pieces. Each can be the echo, or a quick answer with the words of the 前台. */
  echoesAfter(piece: number, fromMs: number, own: readonly TeacherSentence[] = []): Line[] {
    return this.allAfter(piece, fromMs, own).filter(({ text }) => !text);
  }

  /** The text of an echo is "". */
  private allAfter(piece: number, fromMs: number, own: readonly TeacherSentence[]): Line[] {
    const out: Line[] = [];
    for (const who of ["teacher", "front"] as const) {
      const list = this.pieces[who].filter((p) => p.order > piece && p.startMs >= fromMs);
      for (let i = 0; i < list.length; ) {
        const all = sentenceAround(list, list[i]);
        i += all.length;
        // With words after it, it is another sentence.
        const done = who === "teacher" && own.find((one) => all[0].startMs < one.startMs && endOf(all) <= one.endMs);
        const words = done ? all.filter((p) => p.startMs < done.startMs) : all;
        const text = who === "teacher" ? this.sentence(words).text : textOf(words);
        out.push({ who, text, startMs: words[0].startMs, endMs: endOf(words) });
      }
    }
    return out.sort((a, b) => a.startMs - b.startMs);
  }

  /** No sentence comes after this. */
  close(): void {
    for (const timer of this.timers) this.clock.clearTimeout(timer);
    this.timers.clear();
  }

  private sentence(words: Piece[]): TeacherSentence {
    const { startMs } = words[0];
    const endMs = endOf(words);
    const front = this.frontNear(startMs, endMs);
    const { text, rest, unclear } = withoutEcho(words, front);
    return {
      text,
      rest,
      startMs,
      endMs,
      complete: words.every((p) => p.settled),
      unclear,
      says: (command) => {
        if (command.find(rest)) return true;
        const way = command.find(textOf(words));
        return way !== null && !front.some((f) => f.startMs <= startMs && plain(f.text).includes(way));
      },
    };
  }

  /** What the 前台 said just before these times, or at the same time. */
  private frontNear(startMs: number, endMs: number): FrontSentence[] {
    const list = this.pieces.front;
    const out: FrontSentence[] = [];
    for (let i = list.length - 1; i >= 0; ) {
      const words = sentenceAround(list, list[i]);
      i -= words.length;
      const front = { text: textOf(words), startMs: words[0].startMs, endMs: endOf(words), units: unitsOf(words) };
      if (front.startMs <= endMs && startMs <= front.endMs + ECHO_MS) out.push(front);
      else if (front.endMs + ECHO_MS < startMs) break;
    }
    return out;
  }
}

interface FrontSentence { text: string; startMs: number; endMs: number; units: Unit[] }

const textOf = (words: Piece[]) => words.map((p) => p.text).join("").trim();
const endOf = (words: Piece[]) => Math.max(...words.map((p) => p.endMs));

/** The pieces of the sentence that `piece` is in. */
function sentenceAround(list: Piece[], piece: Piece): Piece[] {
  const together = (i: number) => list[i].startMs - list[i - 1].endMs < NEW_SENTENCE_MS;
  let from = list.indexOf(piece);
  let to = from + 1;
  while (from > 0 && together(from)) from--;
  while (to < list.length && together(to)) to++;
  return list.slice(from, to);
}

/** The words of a text (Chinese: the characters), ready to compare. */
export const wordsOf = (text: string): string[] => [...text.matchAll(WORD)].map((m) => plain(m[0]));
const WORD = /[\p{Script=Latin}\p{N}]+|\p{L}/gu;

function unitsOf(words: Piece[]): Unit[] {
  const text = words.map((p) => p.text).join("");
  const times = words.flatMap((p) => Array.from({ length: p.text.length }, (_, i) => p.startMs + ((p.endMs - p.startMs) * i) / p.text.length));
  return [...text.matchAll(WORD)].map((m) => ({ key: plain(m[0]), at: times[m.index], from: m.index, to: m.index + m[0].length }));
}

/**
 * Leave out the words that the 前台 said itself. The echo is before or after the words of the teacher, not inside them,
 * so a word that both sides use stays in the middle of a sentence.
 * `rest`: all of the possible echo is out. `text`: a few words that both sides use stay in, because the teacher can have
 * said them. They are an echo only when nothing else is left, when they are a short answer, or when one match is
 * ECHO_WORDS long. When the 前台 said more than half of the words at almost the same time, also inside the sentence, it
 * can be an echo with a wrong word. Then it is unclear too. The short answers at the ends do not count for this.
 */
function withoutEcho(words: Piece[], front: FrontSentence[]): { text: string; rest: string; unclear: boolean } {
  const text = words.map((p) => p.text).join("");
  const units = unitsOf(words);
  const part = (from: number, to: number) => (from === 0 && to === units.length ? text.trim() : text.slice(units[from].from, units[to - 1].to));
  let from = 0;
  let to = units.length;
  // The same, but only the short answers at the two ends are out.
  let keepFrom = 0;
  let keepTo = to;
  let long = false;
  let cuts = 0;
  const cut = (start: number, end: number) => {
    if (!isShortUnits(units.slice(start, end))) {
      cuts++;
      long ||= end - start >= ECHO_WORDS;
    } else if (start === keepFrom) keepFrom = end;
    else if (end === keepTo) keepTo = start;
  };
  for (let left = -1; left !== to - from; ) {
    left = to - from;
    const now = units.slice(from, to);
    if (isAllEcho(now, front)) return { text: "", rest: "", unclear: cuts > 0 || !isShortUnits(now) };
    for (let n = left - 1; n > 0; n--) {
      if (saidTogether(now.slice(0, n), front)) {
        cut(from, from + n);
        from += n;
      } else if (saidTogether(now.slice(-n), front)) {
        cut(to - n, to);
        to -= n;
      } else continue;
      break;
    }
  }
  const rest = part(from, to);
  const same = units.slice(keepFrom, keepTo).filter((u) => saidTogether([u], front));
  const unclear = long || same.length * 2 > keepTo - keepFrom;
  return { text: unclear ? rest : part(keepFrom, keepTo), rest, unclear };
}

const joined = (units: Unit[]) => `|${units.map((u) => u.key).join("|")}|`;
const isShortUnits = (units: Unit[]) => SHORT_ANSWER.test(units.map((u) => u.key).join(""));

/** Did the 前台 say all of this? Then the time of each word does not matter. */
const isAllEcho = (units: Unit[], front: FrontSentence[]) =>
  units.length > 0 && front.some((f) => units[0].at >= f.startMs && units[0].at <= f.endMs + ECHO_MS && joined(f.units).includes(joined(units)));

/** Did the 前台 say these words at almost the same time? When the teacher uses them later, they are not an echo. */
const saidTogether = (units: Unit[], front: FrontSentence[]) =>
  front.some(
    (f) => units[0].at >= f.startMs && f.units.some((u, i) => Math.abs(units[0].at - u.at) <= ECHO_DELAY_MS && units.every((own, n) => own.key === f.units[i + n]?.key)),
  );
