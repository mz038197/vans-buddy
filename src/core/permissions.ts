// 權限開關: which kinds of work the 夥伴 may do without asking the teacher.

import { TEXT } from "./text";

/** One 權限開關 for each kind of work. `true` = on (no limit). */
export interface PermissionSwitches {
  /** 執行指令: Bash, PowerShell. */
  commands: boolean;
  /** 修改檔案. */
  files: boolean;
  /** 操作畫面: agent-desktop. */
  desktop: boolean;
  /** 瀏覽器: the pages in the 專用 Chrome (Agent Browser), and Claude in Chrome in the tabs of the teacher. */
  browser: boolean;
  /** 上網: web search and read web pages, without a browser. */
  web: boolean;
}

export type PermissionSwitch = keyof PermissionSwitches;

/** The switches in the order of the settings window. */
const SWITCH_ORDER: PermissionSwitch[] = ["commands", "files", "desktop", "browser", "web"];

/** The switches in the order of the settings window, with the teacher's names. */
export const PERMISSION_SWITCHES: { name: PermissionSwitch; label: string }[] = SWITCH_ORDER.map((name) => ({
  name,
  label: TEXT.permissionLabels[name],
}));

/** All switches on: no limit. */
export const DEFAULT_PERMISSION_SWITCHES: PermissionSwitches = {
  commands: true,
  files: true,
  desktop: true,
  browser: true,
  web: true,
};

/**
 * The Claude Code permission rules for each switch.
 * They are `ask` rules, not `deny` rules: an `ask` rule still sends a permission request in
 * bypassPermissions mode, so the 夥伴 can ask the teacher and allow the tool one time.
 * A `deny` rule blocks the tool silently.
 */
export const SWITCH_RULES: Record<PermissionSwitch, string[]> = {
  commands: ["Bash", "PowerShell"],
  files: ["Edit", "Write", "NotebookEdit"],
  // go_to_ai_window of the 夥伴 MCP moves the real cursor and clicks (VC-55), so it counts as 操作畫面 too.
  desktop: ["mcp__agent-desktop", "mcp__vans__go_to_ai_window"],
  // The page tools of the 夥伴 MCP drive Chrome too (ADR-0004, ADR-0013), so they count as 瀏覽器, not as 操作畫面.
  browser: ["mcp__agent-browser", "mcp__claude-in-chrome", ...["open_page", "show_page", "list_pages", "adopt_tab"].map((tool) => `mcp__vans__${tool}`)],
  // open_file and find_files stay outside every switch:
  // they only open or find a file on this computer, and none of the five switches in spec #9 covers that.
  web: ["WebSearch", "WebFetch"],
};

/** The rules for the switches that are off. All on gives no rules. */
export function permissionRules(switches: PermissionSwitches): string[] {
  return PERMISSION_SWITCHES.filter((s) => !switches[s.name]).flatMap((s) => SWITCH_RULES[s.name]);
}

/** The switch whose rule matches a tool name, for example `mcp__agent-desktop__desktop_click` → `desktop`. */
export function switchForTool(tool: string): PermissionSwitch | null {
  for (const { name } of PERMISSION_SWITCHES) {
    if (SWITCH_RULES[name].some((rule) => tool === rule || tool.startsWith(`${rule}__`))) return name;
  }
  return null;
}

/** The kind of an answer option in an ACP permission request. */
export type PermissionOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

/** A permission request from Claude Code: a tool that a switched-off 權限開關 covers. */
export interface PermissionAsk {
  /** The tool name, for example `PowerShell` or `mcp__agent-desktop__desktop_click`. */
  tool?: string;
  /** The title that Claude Code shows for the tool call. */
  title?: string;
  options: { optionId: string; kind: PermissionOptionKind }[];
  /** Aborts when Claude Code cancels the request. */
  signal?: AbortSignal;
}

/** The 確認點 question for a permission request. It names the switch the teacher knows. */
export function permissionQuestion(ask: PermissionAsk): string {
  const name = ask.tool ? switchForTool(ask.tool) : null;
  const label = name ? shortLabel(TEXT.permissionLabels[name]) : ask.title || ask.tool || TEXT.unknownTool;
  return TEXT.permissionQuestion(label);
}

/** The label without the part in brackets: 「執行指令（Bash、PowerShell）」 → 「執行指令」. */
function shortLabel(label: string): string {
  return label.replace(/（.*）$/, "");
}

/** Saved switches from JSON: a missing or bad value is on. */
export function cleanSwitches(value: unknown): PermissionSwitches {
  const saved = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_PERMISSION_SWITCHES };
  for (const { name } of PERMISSION_SWITCHES) if (saved[name] === false) out[name] = false;
  return out;
}
