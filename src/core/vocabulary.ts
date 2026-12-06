import type { OpenWindow } from "./ports";
import type { BuddyLanguage } from "./language";

/** "教學儀表板 - 智慧題庫 - Google Chrome" -> "教學儀表板" */
export function shortTitle(title: string): string {
  return title.split(/ [-–—|·] /)[0]!.trim();
}

/** The sentences of the transcription prompt in each 夥伴語言. The 呼叫詞 and the window names go in as they are. */
const PROMPT: Record<BuddyLanguage, { intro: string; call: (word: string) => string; open: (names: string[]) => string }> = {
  "zh-TW": {
    intro: "以下是老師上課時說的繁體中文。",
    call: (word) => `老師要電腦做事時，會先說「${word}」。`,
    open: (names) => `目前開著的視窗：${names.join("、")}。`,
  },
  en: {
    intro: "This is a teacher speaking English in class. ",
    call: (word) => `When the teacher wants the computer to do something, the teacher first says "${word}". `,
    open: (names) => `Open windows: ${names.join(", ")}.`,
  },
};

/**
 * The one transcription prompt of every listening, in the 夥伴語言 of the listening: before the teacher ends,
 * the 夥伴 does not know if it is a 指令 or 聽寫. It names the first 呼叫詞, so the transcription writes it right,
 * and the open windows (helps English names such as LINE).
 */
export function transcriptionPrompt(language: BuddyLanguage, callWords: readonly string[], windows: OpenWindow[]): string {
  const text = PROMPT[language];
  const names = [...new Set(windows.flatMap((w) => [w.process, shortTitle(w.title)]).filter(Boolean))];
  const call = callWords[0] ? text.call(callWords[0]) : "";
  const open = names.length ? text.open(names) : "";
  return `${text.intro}${call}${open}`.trim();
}
