import type { OpenWindow } from "./ports";

/** "教學儀表板 - 智慧題庫 - Google Chrome" -> "教學儀表板" */
export function shortTitle(title: string): string {
  return title.split(/ [-–—|·] /)[0]!.trim();
}

/**
 * The one transcription prompt of every listening: before the teacher ends, the 夥伴 does not know if it is
 * a 指令 or 聽寫. It names the first 呼叫詞, so the transcription writes it right, and the open windows
 * (helps English names such as LINE).
 */
export function transcriptionPrompt(callWords: readonly string[], windows: OpenWindow[]): string {
  const names = [...new Set(windows.flatMap((w) => [w.process, shortTitle(w.title)]).filter(Boolean))];
  const call = callWords[0] ? `老師要電腦做事時，會先說「${callWords[0]}」。` : "";
  const open = names.length ? `目前開著的視窗：${names.join("、")}。` : "";
  return `以下是老師上課時說的繁體中文。${call}${open}`;
}
