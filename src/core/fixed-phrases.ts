// 固定規則 (ADR 0011): a sentence is a command only when the whole sentence is the command.
// Chinese and English always both count, whatever the 夥伴語言.
import { stripSpoken } from "./spoken";

/** The 逐字稿 can have simplified characters. Here are only the ones in the words of the rules. */
const SIMPLIFIED: Record<string, string> = { 挂: "掛", 断: "斷", 这: "這", 样: "樣", 请: "請", 伙: "夥", 页: "頁", 张: "張" };

/** Make words ready to compare: no punctuation, no spaces, lower case, and one way to write each character. */
export const plain = (text: string): string => stripSpoken(text.normalize("NFKC")).replace(/[挂断这样请伙页张]/g, (c) => SIMPLIFIED[c]);

/** The ways to say one command. */
export interface FixedPhrases {
  /** The way that this whole sentence says the command, or null. 「夥伴，掛斷吧。」 gives 「掛斷」. */
  find(sentence: string): string | null;
}

export function fixedPhrases(ways: string[]): FixedPhrases {
  // plain() leaves only letters and numbers, so nothing here needs an escape.
  const whole = new RegExp(`^(?:夥伴|請|先|好)*(${ways.map(plain).join("|")})[吧了]*$`);
  return { find: (sentence) => whole.exec(plain(sentence))?.[1] ?? null };
}

/** 「先這樣」 and hang up need no 派工: the 夥伴 ends the 通話 when it sees the words. */
export const HANG_UP = fixedPhrases(["掛斷", "先這樣", "hang up"]);
/** The steps of a slide show. They need a 派工, because the teacher also says them in a lecture. */
export const NEXT_PAGE = fixedPhrases(["下一頁", "下一張", "next page"]);
export const PREVIOUS_PAGE = fixedPhrases(["上一頁", "上一張", "previous page"]);
