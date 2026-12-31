// 權限開關 (#9): the Claude Code permission file in the 夥伴 工作資料夾.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Write the `ask` rules to `<work>/.claude/settings.local.json`. Claude Code reads them at the next prompt.
 * Other content of the file stays. Write only inside the 夥伴 工作資料夾, never in the teacher's `~/.claude`.
 */
export function writeAskRules(workDir: string, rules: string[]): void {
  const dir = path.join(workDir, ".claude");
  const file = path.join(dir, "settings.local.json");
  let saved: Record<string, any> = {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed;
  } catch {
    // no file or a bad file: start again
  }
  const permissions = saved.permissions && typeof saved.permissions === "object" ? saved.permissions : {};
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...saved, permissions: { ...permissions, ask: [...rules] } }, null, 2));
}
