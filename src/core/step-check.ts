// Which steps the 工具關卡 lets run without a 同意 (ADR 0012). `checkStep` sorts a step into three kinds:
// - safe: it is on the fixed list below. A tool that is not on it is never safe, also a new one or one that an account brings.
// - dangerous: everybody can see that it pays, sends, deletes or closes.
// - unclear: everything else. The small model reads it.
import type { StepFacts } from "./ports";
import type { ConfirmedAction } from "./teacher-question";

export type StepInput = Record<string, unknown>;
export type StepCheck =
  | { kind: "safe" }
  /** `action`: what it does, when that is sure. */
  | { kind: "dangerous"; action?: ConfirmedAction }
  | { kind: "unclear" };

const text = (value: unknown): string => (typeof value === "string" ? value : "");

// ---- the safe list ----

/** Keys that only move in a page, a list or a slide show. With a modifier they can do more, for example Alt+Left. */
const MOVE_KEY = /^(?:(?:arrow)?(?:left|right|up|down)|page_?(?:up|down)|home|end|tab)$/;
const onlyMoves = (keys: string) => {
  const all = keys.toLowerCase().split(/\s+/).filter(Boolean);
  return all.length > 0 && all.every((key) => MOVE_KEY.test(key));
};

/** Such a word in an address can mean that the page does it at once. The small model looks at it. */
const ACTING_ADDRESS = /delete|remove|unsubscribe|confirm|checkout|purchase|pay|send|submit|approve|logout|cancel/i;
/** Only a web page. `javascript:`, `file:` and the like are not on the list. */
const opensPage = (address: string) => {
  const url = address.trim();
  if (/^[a-z][a-z\d+.-]*:/i.test(url) && !/^https?:\/\//i.test(url) && !/^(?:localhost|[\w-]+(?:\.[\w-]+)+):\d+(?:\/|$)/i.test(url)) return false;
  return url !== "" && !ACTING_ADDRESS.test(url);
};

/** Opening one of these only shows it. A program or a script would run. */
const SHOWN_FILE = /\.(?:pdf|pptx?|ppsx?|docx?|xlsx?|od[tps]|txt|md|csv|png|jpe?g|gif|webp|bmp|mp[34]|m4a|wav|mov)$/i;

type Rule = true | ((input: StepInput) => boolean);
const withoutFile = (field: string): Rule => (input) => input[field] === undefined;
const rules = (prefix: string, list: Record<string, Rule>): [string, Rule][] => Object.entries(list).map(([name, rule]) => [prefix + name, rule]);
const all = (...names: string[]): Record<string, Rule> => Object.fromEntries(names.map((name) => [name, true]));

const CHROME_LOOKS = new Set(["screenshot", "zoom", "wait", "scroll", "scroll_to", "hover"]);

const SAFE = new Map<string, Rule>([
  ...rules("", {
    ...all("Read", "Glob", "Grep", "ToolSearch", "TodoWrite", "WebSearch", "TaskOutput", "BashOutput"),
    WebFetch: ({ url }) => opensPage(text(url)),
    // The steps of a subagent come to the gate too, but not those of an agent on another computer.
    Agent: ({ isolation }) => isolation === undefined,
    Task: ({ isolation }) => isolation === undefined,
  }),
  ...rules("mcp__vans__", {
    ...all("ask_teacher", "list_shortcuts", "find_files", "web_search", "show_buddy_tab", "adopt_tab", "go_to_ai_window"),
    open_url: ({ url }) => opensPage(text(url)),
    // Windows drops dots and spaces at the end of a name.
    open_file: ({ path }) => SHOWN_FILE.test(text(path).replace(/[. ]+$/, "")),
  }),
  ...rules("mcp__agent-desktop__desktop_", {
    ...all("snapshot", "find", "get", "is", "list_windows", "list_displays", "list_apps", "list_surfaces", "open_system_surface", "wait"),
    ...all("focus", "focus_window", "scroll", "scroll_to", "hover", "mouse_move", "mouse_wheel", "expand", "collapse"),
    ...all("minimize", "maximize", "restore", "resize_window", "move_window"),
    // With a path they write a file.
    screenshot: withoutFile("output_path"),
    clipboard_get: withoutFile("out"),
    press: ({ combo }) => onlyMoves(text(combo)),
  }),
  ...rules("mcp__claude-in-chrome__", {
    ...all("tabs_context_mcp", "tabs_create_mcp", "read_page", "find", "get_page_text", "read_console_messages", "read_network_requests", "resize_window"),
    navigate: ({ url }) => opensPage(text(url)),
    computer: ({ action, text: keys }) => CHROME_LOOKS.has(text(action)) || (action === "key" && onlyMoves(text(keys))),
  }),
]);

// ---- what everybody can see ----

/** Where a command starts: at the start of a line, after a separator, or after a word that runs the next one. A path can come before the name. */
const START = String.raw`(?:^|[;&|({\n\x60]|\b(?:sudo|xargs|exec|env|then|do|else|\/c)\s|\s-c(?:ommand)?\s)\s*["'&]?\s*["']?(?:[^\s"';&|]*[\\/])?`;
const END = String.raw`(?=\.exe|\s|["';&|)]|$)`;
const DELETES = new RegExp(
  `${START}(?:rm|rmdir|rd|del|erase|ri|unlink|shred|clc)${END}|` +
    String.raw`Remove-Item|Clear-Content|Clear-RecycleBin|\bgit\s+clean\b|\s-delete\b|\brmtree\b|\brm(?:dir)?Sync\b|\bunlink(?:Sync)?\s*\(|\bos\.(?:remove|unlink|rmdir)\b|::Delete\b|\.Delete\s*\(|\bDeleteFile`,
  "im",
);
const CLOSES = new RegExp(`${START}(?:kill|pkill|killall|taskkill|spps|shutdown|logoff)${END}|Stop-Process|Stop-Computer|Restart-Computer|CloseMainWindow`, "im");
const SENDS = /Send-MailMessage/i;
const CLOSE_KEYS = new Set(["alt+f4", "ctrl+w", "ctrl+f4", "ctrl+shift+w", "ctrl+q", "cmd+w", "cmd+q"]);

/** A button with exactly this name. A longer name, such as 「傳送紀錄」, is for the small model. */
const BUTTONS: [ConfirmedAction, Set<string>][] = [
  ["send", new Set(["傳送", "送出", "寄出", "寄送", "發送", "發布", "發佈", "張貼", "send", "submit", "post", "publish", "send now"])],
  ["delete", new Set(["刪除", "永久刪除", "清空資源回收筒", "delete", "delete forever", "delete permanently", "empty recycle bin"])],
  ["pay", new Set(["付款", "結帳", "立即購買", "立即付款", "下單", "確認付款", "pay", "pay now", "buy now", "place order", "checkout"])],
  ["close", new Set(["不儲存", "不要儲存", "捨棄", "don't save", "don’t save", "discard"])],
];
/** 「刪除(D)」 and 「Send…」 are 「刪除」 and 「Send」. */
const buttonName = (name: string) => name.trim().toLowerCase().replace(/\s*[（(]&?\w[)）]$/, "").replace(/[.…]+$/, "");

const SHELLS = new Set(["Bash", "PowerShell", "Monitor"]);
const CLICKS = new Set(["left_click", "double_click", "triple_click"]);
export const isClick = (tool: string, { action }: StepInput) =>
  /^mcp__agent-desktop__desktop_(?:click|double_click|triple_click)$/.test(tool) || (tool === "mcp__claude-in-chrome__computer" && CLICKS.has(text(action)));

function seenAction(tool: string, input: StepInput, name: string | undefined): { action?: ConfirmedAction } | null {
  if (SHELLS.has(tool)) {
    const command = text(input.command);
    const actions = ([["delete", DELETES], ["close", CLOSES], ["send", SENDS]] as const).flatMap(([action, seen]) => (seen.test(command) ? [action] : []));
    return actions.length === 0 ? null : actions.length === 1 ? { action: actions[0] } : {};
  }
  if (tool === "mcp__agent-desktop__desktop_close_app") return { action: "close" };
  const keys = tool === "mcp__agent-desktop__desktop_press" ? text(input.combo) : tool === "mcp__claude-in-chrome__computer" && input.action === "key" ? text(input.text) : "";
  if (keys.toLowerCase().split(/\s+/).some((key) => CLOSE_KEYS.has(key))) return { action: "close" };
  // It throws away what the teacher wrote in the page.
  if (tool === "mcp__claude-in-chrome__navigate" && input.force === true) return { action: "close" };
  if (name !== undefined && isClick(tool, input)) {
    const button = BUTTONS.find(([, names]) => names.has(buttonName(name)));
    if (button) return { action: button[0] };
  }
  return null;
}

/** `name`: the name of the element that the step points at, when it is known. */
export function checkStep(tool: string, input: StepInput, name?: string): StepCheck {
  const seen = seenAction(tool, input, name);
  if (seen) return { kind: "dangerous", ...seen };
  const rule = SAFE.get(tool);
  return { kind: rule === true || rule?.(input) ? "safe" : "unclear" };
}

// ---- what the small model gets ----

const MAX_INPUT = 8000;
const HEAD = 1500;
const TAIL = 300;
/** Their long texts are content, not something that runs. So the start and the end are enough. */
const CONTENT_TOOLS = new Set(["Write", "Edit", "NotebookEdit", "mcp__agent-desktop__desktop_type", "mcp__agent-desktop__desktop_set_value", "mcp__claude-in-chrome__form_input"]);
const shorten = (value: unknown) => (typeof value === "string" && value.length > HEAD + TAIL + 100 ? `${value.slice(0, HEAD)}…（省略 ${value.length - HEAD - TAIL} 個字）…${value.slice(-TAIL)}` : value);

/** null: the small model could not see all of it, so it must not judge it. */
export function stepFacts(tool: string, input: StepInput, more: Omit<StepFacts, "tool" | "input">): StepFacts | null {
  const shown = CONTENT_TOOLS.has(tool) ? Object.fromEntries(Object.entries(input).map(([key, value]) => [key, shorten(value)])) : input;
  return JSON.stringify(shown).length > MAX_INPUT ? null : { tool, input: shown, ...more };
}
