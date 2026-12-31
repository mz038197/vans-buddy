// Did the 前台 read a text aloud? No event tells this, so the 夥伴 compares the words of the 逐字稿 (VC-337).
import { wordsOf } from "./transcript";

/** It needs almost all words of the text. When the text has the name of its 指令, also most words of the `core` without the name. */
const TEXT_SHARE = 0.8;
const CORE_SHARE = 0.7;
/** A reading came to the end only when it has one of the last words. */
const LAST_WORDS = 3;
/** So many words of a text one after the other are no chance. 「三角形」 can also be in other words of the 前台. */
const WORDS_IN_A_ROW = 4;

/** So much of what the 前台 said, for a text of `n` words. In more words, those of a short question are also in another one: 「要先存檔再關掉嗎」 is not 「要關掉嗎」. */
export const closeTo = (n: number): number => Math.ceil(n * 1.5) + stepOf(n);
/** From one look to the next one. */
const stepOf = (n: number): number => Math.max(1, n >> 2);

/** Is the text in `said`, with only a few other words in it? */
export function isReading(text: string, said: string): boolean {
  const words = wordsOf(text);
  const all = wordsOf(said);
  const n = words.length;
  for (let from = 0; n && from < all.length; from += stepOf(n)) if ((inOrder(words, all.slice(from, from + closeTo(n))).at(-1) ?? 0) >= n * TEXT_SHARE) return true;
  return false;
}
/** The same as isReading for other words or another language: English needs fewer words than Chinese has characters. */
export const isLongEnough = (text: string, said: string): boolean => wordsOf(said).length * 2 >= wordsOf(text).length;

/** The place in `said` (from wordsOf) of the first word where the text is read to its end, or null. `part`: each look takes so many words. */
export function readingEnd(core: string, text: string, said: string[], part = wordsOf(text).length * 2 + 10): number | null {
  const all = wordsOf(text);
  const main = wordsOf(core);
  if (!all.length) return null;
  // Each look takes only a part of `said`: in a long talk, the words of a short text are always somewhere.
  for (let from = 0; from < said.length; from += stepOf(all.length)) {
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
