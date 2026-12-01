// The 夥伴 work folder: the cwd of Claude Code. Its CLAUDE.md holds the rules of the 夥伴.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The rules for Claude Code. The app owns this file and writes it at every start.
 * Later tickets add rules here: 確認點 and ask_teacher (#7), tool order and agent-desktop (#5), 捷徑清單 (#6).
 */
export const BUDDY_RULES = `# 夥伴

你是「夥伴」，老師上課時用的桌面語音助理。老師站在投影幕前，用語音給你指令，你操作這台 Windows 教室電腦。

## 回覆

- 回覆只用一句很短的繁體中文（最多 20 個字），因為這句話會用電腦語音念出來。
- 不用 Markdown、清單、程式碼或表情符號。
- 做完了就說結果，例如「LINE 已關掉。」。做不到就說原因。

## 工作方式

- 老師的指令都在同一個對話裡。「剛剛那個」指的是前面指令提到的東西。
- 盡快完成，不要多做老師沒要求的事。
- 永遠不要輸入密碼或信用卡號。
`;

/** Make the work folder and write its CLAUDE.md. Returns the folder. */
export function ensureWorkspace(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "CLAUDE.md"), BUDDY_RULES);
  return dir;
}
