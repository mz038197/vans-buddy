// 權限開關 (#9): the Claude Code permission file in the 夥伴 work folder, and the ACP permission request.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PERMISSION_SWITCHES, type PermissionAsk, type PermissionSwitches } from "../core/permissions";
import type { PermissionRequest } from "./acp";

/**
 * Claude in Chrome works over ACP (checked live on 2026-12-01 with claude-agent-acp 0.113.0):
 * the CLI flag `--chrome` gives the `mcp__claude-in-chrome__*` tools, and an `ask` rule sends a permission request.
 * Set this to false to hide the 瀏覽器 switch when it stops working.
 */
export const BROWSER_AVAILABLE = true;

/** The claude-agent-sdk option that turns on Claude in Chrome. */
export const CHROME_OPTIONS = { extraArgs: { chrome: null } };

/** The switches that the settings window shows. 瀏覽器 is hidden when Claude in Chrome does not work. */
export function visibleSwitches(browserAvailable = BROWSER_AVAILABLE) {
  return PERMISSION_SWITCHES.filter((s) => browserAvailable || s.name !== "browser");
}

/** The switches that make rules. A hidden 瀏覽器 switch counts as on. */
export function activeSwitches(saved: PermissionSwitches, browserAvailable = BROWSER_AVAILABLE): PermissionSwitches {
  return browserAvailable ? { ...saved } : { ...saved, browser: true };
}

/**
 * Write the `ask` rules to `<work>/.claude/settings.local.json`. Claude Code reads them at the next prompt.
 * Other content of the file stays. Write only inside the 夥伴 work folder, never in the teacher's `~/.claude`.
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
