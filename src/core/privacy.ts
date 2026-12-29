// 隱私模式 (VC-348): only 完成 or 失敗 leaves the 夥伴, and no words of a 指令 or a result. A question and the fixed messages of the 夥伴 stay.
// All words that the 前台 gets to say, and all that the bubble shows, are an Output: whoever makes a text must say what 隱私模式 leaves of it.
// TeamBuddy chooses at the last moment: a text that waits follows the mode of the moment when it goes out.
import { TEXT } from "./text";

/** What the teacher chose for what the 夥伴 shows and says. Comes from the settings JSON. */
export interface OutputOptions {
  /** 隱私模式: only 完成 or 失敗. */
  privacyMode: boolean;
}

/** How a 指令 ended. `text`: the result, or the reason that it failed. `stopped`: the teacher stopped it. `interrupted`: Claude Code ended, so nobody knows how far it was. */
export interface CommandEnd { ok: boolean; text: string; stopped?: true; interrupted?: true }

/** A text for the 前台 or the bubble. `hidden`: what it is in 隱私模式, or null for nothing. */
export interface Output { readonly full: string; readonly hidden: string | null }

/** 隱私模式 does not change it: a question, or the 夥伴's own words without words from anywhere else. */
export const fixed = (text: string): Output => ({ full: text, hidden: text });
/** 隱私模式 leaves nothing of it. */
export const secret = (text: string): Output => ({ full: text, hidden: null });
/** Something did not work. The reason can have words of a 指令. */
export const failure = (text: string): Output => ({ full: text, hidden: TEXT.privateFailed });
export const ofEnd = (end: CommandEnd): Output =>
  end.ok ? { full: end.text, hidden: TEXT.privateDone } : end.stopped ? { full: end.text, hidden: TEXT.stopped } : end.interrupted ? { full: end.text, hidden: TEXT.interrupted } : failure(end.text);

/** Change the words around the text in the same way for both. */
export const around = ({ full, hidden }: Output, change: (text: string) => string): Output => ({ full: change(full), hidden: hidden === null ? null : change(hidden) });

export const shown = (output: Output, privacyMode: boolean): string | null => (privacyMode ? output.hidden : output.full);
