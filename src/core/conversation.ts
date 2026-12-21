// The 對話: what the teacher and the 前台 said, and the 指令, over all 通話 until 開新對話 or the end of the 夥伴.
// Memory only: nothing here goes to a file or to buddy.log (ADR 0008).
import type { CommandEnd, OpenCommand } from "./call-commands";
import { endForFront } from "./front";
import type { DialogueLine } from "./ports";
import { fixed, type Output } from "./privacy";

/** A line of the 對話, with the time when somebody said it or when the 指令 ended. `hidden`: the text of a 指令 in 隱私模式. */
interface Line extends DialogueLine { at: number; hidden?: string }
interface Limits { lines: number; tokens: number }

/**
 * What a new 通話 can take. OpenAI: 128 messages and 8,192 tokens together (VC-337). The router: 128 messages and 32,000
 * characters. The tokens are always the first to reach: 8,192 of them are at most 16,384 characters here.
 */
export const CALL_LIMITS: Limits = { lines: 128, tokens: 8192 };
/** What the small model gets. 「剛剛那個」 is in the last lines, and a short text gives a fast answer. */
export const READER_LIMITS: Limits = { lines: 20, tokens: 1500 };
/** Nobody counts the tokens on this computer, so these are more than the real ones of common text. */
const LINE_TOKENS = 10;
const tokensOf = (character: string) => (character < "\u0080" ? 0.5 : 1.5 * character.length);

export class Conversation {
  /** In the order of their times. */
  private lines: Line[] = [];

  /** A 通話 is over: keep what both sides said. */
  add(said: (DialogueLine & { at: number })[]): void {
    this.keep(said);
  }

  /** A 指令 ended, also one that ended without a 通話. `goal`: what the teacher wanted, in clear words. */
  ended(goal: string, end: CommandEnd, at: number): void {
    this.keep([{ ...commandLine(goal, endForFront(end)), at }]);
  }

  /** The newest lines that a new 通話 can take, oldest first. `open`: the 指令 that did not end yet. `opening`: what the 通話 gets after them. In `privacyMode`, the lines of the 指令 tell only how they ended. */
  forCall(open: OpenCommand[], opening: string | undefined, privacyMode: boolean): DialogueLine[] {
    const last = open.map(({ goal, running }) => commandLine(goal, fixed(running ? "還在做。" : "還在排隊。")));
    const { lines, tokens } = CALL_LIMITS;
    const left = opening === undefined ? CALL_LIMITS : { lines: lines - 1, tokens: tokens - count(opening) - LINE_TOKENS };
    return newest([...this.lines, ...last].map(({ who, text, hidden }) => ({ who, text: privacyMode ? (hidden ?? text) : text })), left);
  }

  /** The newest lines for the small model. `now`: what both sides said in this 通話. It gets the 指令 in DispatchWords.commands. */
  forReader(now: DialogueLine[]): DialogueLine[] {
    return newest([...this.lines.filter((line) => line.hidden === undefined), ...now], READER_LIMITS);
  }

  private keep(lines: Line[]) {
    // No 通話 can take more lines than this, so an older one is of no use.
    this.lines = [...this.lines, ...lines].sort((a, b) => a.at - b.at).slice(-CALL_LIMITS.lines);
  }
}

const commandLine = (goal: string, how: Output) => ({ who: "front" as const, text: `指令紀錄：「${goal}」。${how.full}`, hidden: `指令紀錄：${how.hidden ?? ""}` });

/** The newest lines within the limits. One line takes at most a quarter of the tokens, so a long one does not push out all the others. */
function newest(lines: DialogueLine[], limits: Limits): DialogueLine[] {
  const out: DialogueLine[] = [];
  let left = limits.tokens;
  for (const { who, text } of lines.slice(-limits.lines).reverse()) {
    const short = shortened(text, limits.tokens / 4 - LINE_TOKENS);
    left -= count(short) + LINE_TOKENS;
    if (left < 0) break;
    out.unshift({ who, text: short });
  }
  return out;
}

const count = (text: string) => [...text].reduce((sum, character) => sum + tokensOf(character), 0);

function shortened(text: string, tokens: number): string {
  if (count(text) <= tokens) return text;
  let left = tokens - tokensOf("…");
  let out = "";
  for (const character of text) {
    left -= tokensOf(character);
    if (left < 0) break;
    out += character;
  }
  return `${out}…`;
}
