// The note that goes with every 指令 to Claude Code (AcpAgent promptContext):
// the 夥伴語言 rule, then the 捷徑清單 note when the 指令 names a shortcut.
// The CLAUDE.md rules stay in Chinese and tell Claude Code to follow this rule (VC-70).
import { shortcutHint, type Shortcut } from "./shortcuts";
import type { BuddyLanguage } from "./language";

const LANGUAGE_RULES: Record<BuddyLanguage, string> = {
  "zh-TW": "（夥伴語言：繁體中文。這個指令的回覆、旁白和問題都只用台灣的繁體中文，用台灣的說法，不要用簡體字。）",
  en:
    "(夥伴語言: English. For this 指令, write every reply, narration and question in English only. " +
    "A reply has a maximum of 12 words. A narration has a maximum of 8 words.)",
};

/** The 夥伴語言 rule of `language`, then the 捷徑清單 note for `text` when it names a shortcut. */
export function commandNote(text: string, language: BuddyLanguage, shortcuts: readonly Shortcut[]): string {
  const hint = shortcutHint(text, shortcuts);
  return hint ? `${LANGUAGE_RULES[language]}\n\n${hint}` : LANGUAGE_RULES[language];
}
