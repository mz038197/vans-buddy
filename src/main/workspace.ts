// The 工作資料夾 of the 夥伴: the cwd of Claude Code. The 夥伴 writes its CLAUDE.md at every start.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The CLAUDE.md of the 工作資料夾. The 組長 and its 組員 both read it, and each has its own rules in the session (team-rules.ts), so it must have none.
 */
export const TEAM_WORKSPACE_RULES = `# 夥伴

這是夥伴的工作資料夾。你是「組長」或「組員」，你的規則已經在前面的說明裡。照那份規則做。
`;

/**
 * Make the 工作資料夾 and write its CLAUDE.md. Returns the folder.
 * It also makes .claude/skills, the folder for the teacher's 技能, when it is missing. It never touches the files in it.
 */
export function ensureWorkspace(dir: string): string {
  mkdirSync(path.join(dir, ".claude", "skills"), { recursive: true });
  writeFileSync(path.join(dir, "CLAUDE.md"), TEAM_WORKSPACE_RULES);
  return dir;
}
