// Which steps the 工具關卡 lets run without a 同意 (ADR 0012). `checkStep` sorts a step into three kinds:
// - safe: it is on the fixed list below. A tool that is not on it is never safe, also a new one or one that an account brings.
// - dangerous: everybody can see that it pays, sends, deletes or closes.
// - unclear: everything else. The small model reads it.
import type { DoneStep, StepFacts } from "./ports";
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

/** Such a word in an address can mean that the page does it at once. The small model looks at it, so a word too many costs only a short wait. */
const ACTING_ADDRESS = new RegExp(
  "delete|remove|destroy|trash|erase|purge|clear|empty|drop|discard|archive|subscribe|confirm|check-?out|purchase|pay|buy|order|cart|\\bbook(?:ing)?s?\\b|reserv|donat|" +
    "send|submit|post|publish|share|tweet|reply|invite|approve|accept|reject|agree|vote|sign-?out|log-?o(?:ut|ff)|cancel|close|deactivate|disable|reset|revoke|transfer|refund|" +
    "withdraw|deposit|redeem|renew|upgrade|activate|enable|install|follow|\\badd|\\bapply|\\blike\\b|\\bbid\\b|create|update|save|upload|enroll|register|join|leave|execute|刪|移除|清空|付款|結帳|購買|訂購|下單|送出|發布|發佈|確認|取消|登出",
  "i",
);
const SEARCH_PAGES: [host: RegExp, path: string][] = [
  [/^(?:www\.)?google\.com(?:\.tw)?$/, "/search"],
  [/^(?:www\.)?bing\.com$/, "/search"],
  [/^(?:www\.)?youtube\.com$/, "/results"],
];
/** What to search and how to show it. Another field can do more, for example open the first result. */
const SEARCH_FIELDS = new Set(["q", "search_query", "hl", "gl", "lr", "tbm", "udm", "num", "start", "first", "ie", "oe", "safe"]);
const isSearch = ({ hostname, port, username, pathname, searchParams }: URL) =>
  !port && !username && SEARCH_PAGES.some(([host, path]) => host.test(hostname) && path === pathname) && [...searchParams.keys()].every((field) => SEARCH_FIELDS.has(field));

/** An address without its % codes, also when they are there two times. null: it is not a correct address. */
function decoded(url: string): string | null {
  try {
    for (let i = 0; i < 5; i++) {
      const next = decodeURIComponent(url);
      if (next === url) return url;
      url = next;
    }
  } catch {}
  return null;
}
/** Only a web page that the address does nothing more than open. `javascript:`, `file:` and the like are not on the list. */
const opensPage = (address: string) => {
  const url = address.trim();
  if (url === "") return false;
  const web = /^https?:\/\//i.test(url);
  if (/^[a-z][a-z\d+.-]*:/i.test(url) && !web && !/^(?:localhost|[\w-]+(?:\.[\w-]+)+):\d+(?:\/|$)/i.test(url)) return false;
  const page = URL.parse(web ? url : `https://${url}`);
  if (!page) return false;
  if (isSearch(page)) return true;
  const plain = decoded(page.href);
  return plain !== null && !/[?&=]/.test(plain) && !ACTING_ADDRESS.test(plain);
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

// ---- what a 同意 stays open for ----

/** These only read, or move the view. */
const LOOKS = new Set([
  ...["Read", "Glob", "Grep", "ToolSearch", "TodoWrite", "WebSearch", "WebFetch", "TaskOutput", "BashOutput"],
  ...["ask_teacher", "list_shortcuts", "find_files"].map((tool) => `mcp__vans__${tool}`),
  ...["snapshot", "find", "get", "is", "list_windows", "list_displays", "list_apps", "list_surfaces", "wait", "screenshot", "clipboard_get"].map((tool) => `mcp__agent-desktop__desktop_${tool}`),
  ...["scroll", "scroll_to", "hover", "mouse_move", "mouse_wheel", "resize_window", "move_window"].map((tool) => `mcp__agent-desktop__desktop_${tool}`),
  ...["read_page", "find", "get_page_text", "read_console_messages", "read_network_requests", "resize_window"].map((tool) => `mcp__claude-in-chrome__${tool}`),
]);
/** Another window or tab can be in front after these. */
const FRONTS = new Set([
  ...["tabs_context_mcp", "tabs_create_mcp"].map((tool) => `mcp__claude-in-chrome__${tool}`),
  ...["show_buddy_tab", "adopt_tab"].map((tool) => `mcp__vans__${tool}`),
  ...["focus_window", "minimize", "maximize", "restore"].map((tool) => `mcp__agent-desktop__desktop_${tool}`),
]);

/**
 * What a step can do to the thing that the teacher agreed to. "changes": it can change the recipient, the choice or the content.
 * A step that is on no list here changes something, also a safe one: an arrow key can choose another line.
 */
export function effectOf(tool: string, input: StepInput): "looks" | "front" | "changes" {
  // It gets the page outside the browser, so also an address that the small model had to read changes nothing in a window.
  if (tool === "WebFetch") return "looks";
  if (checkStep(tool, input).kind !== "safe") return "changes";
  if (LOOKS.has(tool) || (tool === "mcp__claude-in-chrome__computer" && CHROME_LOOKS.has(text(input.action)))) return "looks";
  return FRONTS.has(tool) ? "front" : "changes";
}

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

/** A long email with its whole thread fits. */
const MAX_INPUT = 30_000;
const HEAD = 1500;
const TAIL = 300;
/** Nothing runs such a file, so the start and the end of a long text are enough. All other files can run later, and the small model must see all of it. */
const TEXT_FILE = /^(?:[a-z]:)?[^:]*\.(?:md|markdown|txt|csv|tsv|srt|vtt|log)$/i;
const writesText = (tool: string, input: StepInput) => (tool === "Write" || tool === "Edit") && TEXT_FILE.test(text(input.file_path));
const cut = (value: unknown, head: number, tail: number) =>
  typeof value === "string" && value.length > head + tail + 100 ? `${value.slice(0, head)}…（省略 ${value.length - head - tail} 個字）…${value.slice(-tail)}` : value;
const cutAll = (input: StepInput, head: number, tail: number) => Object.fromEntries(Object.entries(input).map(([key, value]) => [key, cut(value, head, tail)]));

/** null: the small model could not see all of it, so it must not judge it. */
export function stepFacts(tool: string, input: StepInput, more: Omit<StepFacts, "tool" | "input">): StepFacts | null {
  const shown = writesText(tool, input) ? cutAll(input, HEAD, TAIL) : input;
  return JSON.stringify(shown).length > MAX_INPUT ? null : { tool, input: shown, ...more };
}

/** The same step in short, for the comparison of a later one. */
export function doneStep(tool: string, input: StepInput, more: Omit<DoneStep, "tool" | "input">): DoneStep {
  return { tool, input: cutAll(input, 300, 100), ...more };
}
/** The small model must see all of these steps too. */
export const fitsComparison = (steps: DoneStep[]) => JSON.stringify(steps).length <= MAX_INPUT;
