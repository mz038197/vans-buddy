import type { OpenWindow } from "./ports";

/** "教學儀表板 - 智慧題庫 - Google Chrome" -> "教學儀表板" */
export function shortTitle(title: string): string {
  return title.split(/ [-–—|·] /)[0]!.trim();
}

/** The transcription prompt of 聽寫: ordinary sentences, so no command examples and no window names. */
export const DICTATION_PROMPT = "以下是老師上課時說的繁體中文";

/** The transcription prompt of a 指令: a hint that lists the names of the open windows (helps English names such as LINE). */
export function transcriptionPrompt(windows: OpenWindow[]): string {
  const names = [...new Set(windows.flatMap((w) => [w.process, shortTitle(w.title)]).filter(Boolean))];
  return `以下是老師上課時對電腦說的繁體中文操作指令，例如：關掉 Chrome、切到 PowerPoint、下一頁、切到右邊的 AI 窗。目前開著的視窗：${names.join("、")}。`;
}
