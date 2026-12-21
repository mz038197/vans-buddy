// Did the 前台 read a text aloud? No event tells this, so the 夥伴 compares the words of the 逐字稿 (VC-337).
import { wordsOf } from "./transcript";

/** It needs almost all words of the text with the name of its 指令, and most words of the `core` without the name. */
const TEXT_SHARE = 0.8;
const CORE_SHARE = 0.7;
/** A reading came to the end only when it has one of the last words. */
const LAST_WORDS = 3;
/** So many words of a text one after the other are no chance. 「三角形」 can also be in other words of the 前台. */
const WORDS_IN_A_ROW = 4;

/** Is `said` the text? */
export const isReading = (core: string, text: string, said: string): boolean => shareIn(text, said) >= TEXT_SHARE && shareIn(core, said) >= CORE_SHARE;
/** The same, and it came to the end of the text. */
export const isWholeReading = (core: string, text: string, said: string): boolean => isReading(core, text, said) && readingEnd(core, text, wordsOf(said)) !== null;
/** The same as isReading for other words or another language: English needs fewer words than Chinese has characters. */
export const isLongEnough = (core: string, _text: string, said: string): boolean => wordsOf(said).length * 2 >= wordsOf(core).length;

/** The place in `said` (from wordsOf) of the first word where the text is read to its end, or null. */
export function readingEnd(core: string, text: string, said: string[]): number | null {
  const all = wordsOf(text);
  const main = wordsOf(core);
  if (!all.length) return null;
  // Each look takes only a part of `said`: in a long talk, the words of a short text are always somewhere.
  const part = all.length * 2 + 10;
  for (let from = 0; from < said.length; from += Math.max(1, all.length >> 2)) {
    const now = said.slice(from, from + part);
    const inMain = inOrder(main, now);
    const withoutEnd = inOrder(all.slice(0, -LAST_WORDS), now);
    const end = inOrder(all, now).findIndex((n, i) => n >= all.length * TEXT_SHARE && inMain[i] >= main.length * CORE_SHARE && n > withoutEnd[i]);
    if (end >= 0) return from + end;
  }
  return null;
}

/** Did the 前台 say some words of the text, one after the other? */
export function hasWordsOf(text: string, said: string[]): boolean {
  const all = wordsOf(text);
  const n = Math.min(WORDS_IN_A_ROW, all.length);
  const row = (list: string[], i: number) => list.slice(i, i + n).join("|");
  const rows = new Set(all.slice(0, all.length - n + 1).map((_, i) => row(all, i)));
  return n > 0 && said.some((_, i) => i + n <= said.length && rows.has(row(said, i)));
}

/** How much of `text` is in `said`, in the same order: 0 to 1. */
function shareIn(text: string, said: string): number {
  const words = wordsOf(text);
  return words.length ? (inOrder(words, wordsOf(said)).at(-1) ?? 0) / words.length : 0;
}

/** After each word of `said`: how many of `words` came until then, in the same order (the longest common subsequence). */
function inOrder(words: string[], said: string[]): number[] {
  let row = new Array<number>(words.length + 1).fill(0);
  return said.map((word) => {
    const above = row;
    row = [0];
    for (let i = 0; i < words.length; i++) row.push(words[i] === word ? above[i] + 1 : Math.max(above[i + 1], row[i]));
    return row[words.length];
  });
}
