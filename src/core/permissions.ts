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
  /** 瀏覽器: the pages in the 專用 Chrome (Agent Browser). */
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

/** The tools of each switch: a tool, or all tools of an MCP server. */
export const SWITCH_RULES: Record<PermissionSwitch, string[]> = {
  commands: ["Bash", "PowerShell"],
  files: ["Edit", "Write", "NotebookEdit"],
  // go_to_ai_window of the 夥伴 MCP moves the real cursor and clicks (VC-55), so it counts as 操作畫面 too.
  desktop: ["mcp__agent-desktop", "mcp__vans__go_to_ai_window"],
  // The page tools of the 夥伴 MCP drive Chrome too (ADR-0013), so they count as 瀏覽器, not as 操作畫面.
  browser: ["mcp__agent-browser", ...["open_page", "show_page", "list_pages"].map((tool) => `mcp__vans__${tool}`)],
  // open_file and find_files stay outside every switch:
  // they only open or find a file on this computer, and none of the five switches in spec #9 covers that.
  web: ["WebSearch", "WebFetch"],
};

/** The switch whose rule matches a tool name, for example `mcp__agent-desktop__desktop_click` → `desktop`. */
export function switchForTool(tool: string): PermissionSwitch | null {
  for (const { name } of PERMISSION_SWITCHES) {
    if (SWITCH_RULES[name].some((rule) => tool === rule || tool.startsWith(`${rule}__`))) return name;
  }
  return null;
}

/** Saved switches from JSON: a missing or bad value is on. */
export function cleanSwitches(value: unknown): PermissionSwitches {
  const saved = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_PERMISSION_SWITCHES };
  for (const { name } of PERMISSION_SWITCHES) if (saved[name] === false) out[name] = false;
  return out;
}
