// 權限開關 (#9): the Claude Code permission file in the 夥伴 工作資料夾, and the ACP permission request.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { PermissionAsk } from "../core/permissions";
import type { PermissionRequest } from "./acp";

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

/** The 夥伴核心 form of an ACP session/request_permission. */
export function permissionAsk(req: PermissionRequest): PermissionAsk {
  const tool = req.toolCall._meta?.claudeCode?.toolName;
  return {
    ...(tool ? { tool } : {}),
    ...(req.toolCall.title ? { title: req.toolCall.title } : {}),
    options: req.options,
  };
}
