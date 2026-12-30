// Which steps plainly pay, send, delete or close (ADR 0012). The 工具關卡 lets all other steps run: Claude Code decides if it asks the teacher first.
import { PAGE } from "./page-steps";
import type { ConfirmedAction } from "./teacher-question";

export type StepInput = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Where a command starts: at the start of a line, after a separator, or after a word that runs the next one. A path can come before the name. */
const START = String.raw`(?:^|[;&|({\n\x60]|\b(?:sudo|xargs|exec|env|then|do|else)\s|\bcmd(?:\.exe)?(?:\s+\/\S+)*?\s+\/{1,2}c\s|\s-c(?:ommand)?\s)\s*["'&]?\s*["']?(?:[^\s"';&|]*[\\/])?`;
const END = String.raw`(?=\.exe|\s|["';&|)]|$)`;
const DELETES = new RegExp(
  `${START}(?:rm|rmdir|rd|del|erase|ri|unlink|shred|clc)${END}|` +
    String.raw`Remove-Item|Clear-Content|Clear-RecycleBin|\bgit\s+clean\b|\s-delete\b|\brmtree\b|\brm(?:dir)?Sync\b|\bunlink(?:Sync)?\s*\(|\bos\.(?:remove|unlink|rmdir)\b|::Delete\b|\.Delete\s*\(|\bDeleteFile`,
  "im",
);
const CLOSES = new RegExp(`${START}(?:kill|pkill|killall|taskkill|spps|shutdown|logoff)${END}|Stop-Process|Stop-Computer|Restart-Computer|CloseMainWindow`, "im");
const SENDS = /Send-MailMessage/i;
const CLOSE_KEYS = new Set(["alt+f4", "ctrl+w", "ctrl+f4", "ctrl+shift+w", "ctrl+q", "cmd+w", "cmd+q"]);

/** A button with exactly this name. A longer name, such as 「傳送紀錄」, does not count. */
const BUTTONS: [ConfirmedAction, Set<string>][] = [
  ["send", new Set(["傳送", "送出", "寄出", "寄送", "發送", "發布", "發佈", "張貼", "send", "submit", "post", "publish", "send now"])],
  ["delete", new Set(["刪除", "永久刪除", "清空資源回收筒", "delete", "delete forever", "delete permanently", "empty recycle bin"])],
  ["pay", new Set(["付款", "結帳", "立即購買", "立即付款", "下單", "確認付款", "pay", "pay now", "buy now", "place order", "checkout"])],
  ["close", new Set(["不儲存", "不要儲存", "捨棄", "don't save", "don’t save", "discard"])],
];
/** What a web page asks in a dialog is a whole sentence, for example 「確定刪除？」. So one word of these is enough. */
const DIALOG_WORDS: [ConfirmedAction, RegExp][] = [
  ["send", /傳送|送出|寄出|寄送|發送|發布|發佈|張貼|\b(?:send|submit|post|publish)\b/i],
  ["delete", /刪除|移除|清空|\b(?:delete|remove|erase)\b/i],
  ["pay", /付款|結帳|購買|下單|\b(?:pay|buy|order|checkout|purchase)\b/i],
  ["close", /離開|關閉|捨棄|不儲存|未儲存|\b(?:leave|close|discard|unsaved)\b/i],
];
/** 「刪除(D)」 and 「Send…」 are 「刪除」 and 「Send」. */
const buttonName = (name: string) => name.trim().toLowerCase().replace(/\s*[（(]&?\w[)）]$/, "").replace(/[.…]+$/, "");

/** The Gmail tools of any MCP server that send a mail, or that delete one. A draft is not a mail. */
const GMAIL_SENDS = /^mcp__.*gmail_+(?:send_message|send_email|reply|forward)$/i;
const GMAIL_DELETES = /^mcp__.*gmail_+(?:trash|delete)_(?:message|thread)$/i;

const SHELLS = new Set(["Bash", "PowerShell", "Monitor"]);
const CLICKS = new Set(["left_click", "double_click", "triple_click"]);
const isClick = (tool: string, { action }: StepInput) =>
  /^mcp__agent-desktop__desktop_(?:click|double_click|triple_click)$/.test(tool) || tool === `${PAGE}click` || (tool === "mcp__claude-in-chrome__computer" && CLICKS.has(text(action)));

/** The keys that the step presses. Agent Browser names them 「Control+w」. */
function keysOf(tool: string, input: StepInput): string {
  if (tool === "mcp__agent-desktop__desktop_press") return text(input.combo);
  if (tool === `${PAGE}press`) return text(input.key).replace(/control/gi, "ctrl").replace(/meta|command/gi, "cmd");
  return tool === "mcp__claude-in-chrome__computer" && input.action === "key" ? text(input.text) : "";
}

/** All the kinds that the step shows. `name`: the name of the element that it points at, or the words of the dialog that it accepts, when they are known. */
export function seenActions(tool: string, input: StepInput, name?: string): ConfirmedAction[] {
  if (SHELLS.has(tool)) {
    const command = text(input.command);
    return ([["delete", DELETES], ["close", CLOSES], ["send", SENDS]] as const).flatMap(([action, seen]) => (seen.test(command) ? [action] : []));
  }
  if (GMAIL_SENDS.test(tool)) return ["send"];
  if (GMAIL_DELETES.test(tool)) return ["delete"];
  if (tool === "mcp__agent-desktop__desktop_close_app") return ["close"];
  // It throws away what the teacher wrote in the page, without a question of Chrome.
  if (tool === `${PAGE}tab_close`) return ["close"];
  if (tool === `${PAGE}dialog_accept`) return DIALOG_WORDS.flatMap(([action, words]) => (words.test(name ?? "") ? [action] : []));
  if (keysOf(tool, input).toLowerCase().split(/\s+/).some((key) => CLOSE_KEYS.has(key))) return ["close"];
  // It throws away what the teacher wrote in the page.
  if (tool === "mcp__claude-in-chrome__navigate" && input.force === true) return ["close"];
  if (name === undefined || !isClick(tool, input)) return [];
  return BUTTONS.flatMap(([action, names]) => (names.has(buttonName(name)) ? [action] : []));
}
