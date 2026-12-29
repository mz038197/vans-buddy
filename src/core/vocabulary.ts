import type { OpenWindow } from "./ports";
import type { BuddyLanguage } from "./language";

/** "教學儀表板 - 智慧題庫 - Google Chrome" -> "教學儀表板" */
export function shortTitle(title: string): string {
  return title.split(/ [-–—|·] /)[0]!.trim();
}

/** The sentences of the transcription prompt in each 夥伴語言. The window names go in as they are. */
const PROMPT: Record<BuddyLanguage, { intro: string; open: (names: string[]) => string }> = {
  "zh-TW": {
    intro: "以下是老師上課時說的繁體中文。",
    open: (names) => `目前開著的視窗：${names.join("、")}。`,
  },
  en: {
    intro: "This is a teacher speaking English in class. ",
    open: (names) => `Open windows: ${names.join(", ")}.`,
  },
};

/**
 * The one transcription prompt of every listening, in the 夥伴語言 of the listening. It names the open windows (helps English names such as LINE).
 */
export function transcriptionPrompt(language: BuddyLanguage, windows: OpenWindow[]): string {
  const text = PROMPT[language];
  const names = [...new Set(windows.flatMap((w) => [w.process, shortTitle(w.title)]).filter(Boolean))];
  const open = names.length ? text.open(names) : "";
  return `${text.intro}${open}`.trim();
}
