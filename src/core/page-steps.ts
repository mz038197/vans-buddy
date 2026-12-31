// What a step in the 專用 Chrome may do (ADR 0013). The 工具關卡 lets only the tools and the parameters here run.
import type { StepInput } from "./step-check";
import { TEXT } from "./text";

export const PAGE = "mcp__agent-browser__agent_browser_";
/** The 夥伴 tools that bring a page to the front. */
const SHOWS = new Set(["open_page", "show_page"].map((tool) => `mcp__vans__${tool}`));
export const showsPage = (tool: string) => SHOWS.has(tool);
export const inPage = (tool: string) => tool.startsWith(PAGE);

/** By tool: its parameters. All of them work in the tab that show_page or open_page brought to the front. */
const ALLOWED: Record<string, string[]> = {
  snapshot: ["interactive", "compact", "depth", "selector", "includeUrls"],
  click: ["selector", "observe"],
  fill: ["selector", "text", "observe"],
  type: ["selector", "text", "clear", "observe"],
  press: ["key", "observe"],
  check: ["selector", "observe"],
  uncheck: ["selector", "observe"],
  select: ["selector", "values", "by", "observe"],
  scroll: ["direction", "amount", "selector", "observe"],
  wait_ms: ["ms", "observe"],
  wait_for_selector: ["selector", "state", "waitTimeoutMs", "timeoutMs", "observe"],
  wait_for_text: ["text", "waitTimeoutMs", "timeoutMs", "observe"],
  wait_for_load: ["state", "waitTimeoutMs", "timeoutMs", "observe"],
  screenshot: ["selector", "fullPage", "annotate", "format", "quality"],
  get_text: ["selector"],
  get_url: [],
  get_title: [],
  back: ["observe", "timeoutMs"],
  forward: ["observe", "timeoutMs"],
  reload: ["observe", "timeoutMs"],
  tab_close: [],
  dialog_status: [],
  dialog_accept: ["text"],
  dialog_dismiss: [],
};

/** `@e5` and `e5` are the element e5 of a snapshot. null: a CSS selector. */
export const pageRef = (selector: unknown): string | null => (typeof selector === "string" ? (/^@?(e\d+)$/.exec(selector.trim())?.[1] ?? null) : null);

/** Why this step must not run in the 專用 Chrome, or null. `name`: what it points at, or the words of the open dialog. undefined: nobody read it. */
export function pageStepRefused(tool: string, input: StepInput, name: string | undefined): string | null {
  if (!inPage(tool)) return null;
  const short = tool.slice(PAGE.length);
  const allowed = Object.hasOwn(ALLOWED, short) ? ALLOWED[short]! : null;
  if (!allowed) return TEXT.pageToolNotUsed;
  const more = Object.keys(input).filter((field) => !allowed.includes(field));
  if (more.length) return TEXT.pageFieldNotUsed(more, allowed);
  if (short === "click" && name === undefined) return TEXT.readPageElement;
  if (short === "dialog_accept" && name === undefined) return TEXT.readPageDialog;
  return null;
}
