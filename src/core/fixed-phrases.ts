// 固定規則 (ADR 0011): a sentence is a command only when the whole sentence is the command.
// Chinese and English always both count, whatever the 夥伴語言.
import { stripSpoken } from "./spoken";

/** The 逐字稿 can have simplified characters. Here are only the ones in the words of the rules. */
const SIMPLIFIED: Record<string, string> = { 挂: "掛", 断: "斷", 这: "這", 样: "樣", 请: "請", 伙: "夥", 来: "來", 别: "別", 页: "頁", 张: "張", 开: "開", 对: "對", 话: "話", 个: "個", 帮: "幫" };
const SIMPLIFIED_CHARACTERS = new RegExp(`[${Object.keys(SIMPLIFIED).join("")}]`, "g");

/** Make words ready to compare: no punctuation, no spaces, lower case, and one way to write each character. */
export const plain = (text: string): string => stripSpoken(text.normalize("NFKC")).replace(SIMPLIFIED_CHARACTERS, (c) => SIMPLIFIED[c]);

/** The ways to say one command. */
export interface FixedPhrases {
  /** The way that this whole sentence says the command, or null. 「夥伴，掛斷吧。」 gives 「掛斷」. */
  find(sentence: string): string | null;
}

/** `repeated`: the same command more than one time is still one command: 「停！停！」. Without it, 「下一頁，下一頁」 is not the command: it can mean two pages. */
export function fixedPhrases(ways: string[], { repeated = false } = {}): FixedPhrases {
  // plain() leaves only letters and numbers, so nothing here needs an escape.
  const way = ways.map(plain).join("|");
  const before = "(?:夥伴|請|先|好)*";
  const more = repeated ? `(?:${before}(?:${way})[吧了]*)*` : "";
  const whole = new RegExp(`^${before}(${way})[吧了]*${more}$`);
  return { find: (sentence) => whole.exec(plain(sentence))?.[1] ?? null };
}

/** 「先這樣」 and hang up need no 派工: the 夥伴 ends the 通話 when it sees the words. */
export const HANG_UP = fixedPhrases(["掛斷", "先這樣", "hang up"], { repeated: true });
/** The steps of a slide show. They need a 派工, because the teacher also says them in a lecture. */
export const NEXT_PAGE = fixedPhrases(["下一頁", "下一張", "next page"]);
export const PREVIOUS_PAGE = fixedPhrases(["上一頁", "上一張", "previous page"]);
/** 「開新對話」. It needs a 派工, because it ends the 通話 and stops every 指令. */
export const NEW_CONVERSATION = fixedPhrases([
  ...["開新對話", "開新的對話", "開個新對話", "開個新的對話", "開一個新對話", "開一個新的對話", "開始新對話", "開始新的對話", "清除對話", "清空對話", "清除這個對話"]
    .flatMap((way) => [way, `幫我${way}`]),
  "new conversation", "start a new conversation",
]);
/** 「停」: the 大腦 stops the 指令 that it does now. It needs no 派工 either. */
export const STOP = fixedPhrases([
  "停", "停止", "停下", "停下來", "停一下", "停掉", "中止", "取消", "算了", "不要做了", "別做了", "不用做了",
  "stop", "cancel", "never mind", "forget it",
], { repeated: true });
/** 「不要看了」: the 視訊 stops. It needs no 派工. It is a command only while the 視訊 is on, or just after it stopped. */
export const STOP_VIDEO = fixedPhrases(["不要看了", "不要再看了", "別看了", "不用看了", "stop looking", "stop watching"], { repeated: true });
/** 「全部停」: every 指令 stops, also the ones that wait. */
export const STOP_ALL = fixedPhrases(["全部停", "全部停止", "stop all"], { repeated: true });
