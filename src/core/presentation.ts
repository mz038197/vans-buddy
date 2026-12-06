import { buddyText, type BuddyText } from "./text";

/** What the teacher chose for the 夥伴's bubble and voice. Comes from the settings JSON. */
export interface OutputOptions {
  /** 隱私模式: the bubble and the normal voice reply say only 完成 or 失敗. */
  privacyMode: boolean;
  /** Speak the normal replies. A 確認點 question is always spoken. */
  voiceReplies: boolean;
}

export const DEFAULT_OUTPUT: OutputOptions = { privacyMode: false, voiceReplies: true };


/**
 * The kind of a sentence that the 夥伴 shows:
 * - `transcript`: what the teacher said (the 指令 text).
 * - `result`: the reply of Claude Code at the end of a 指令.
 * - `error`: why something failed.
 * - `notice`: a fixed sentence of the 夥伴 itself, with no 指令 content (for example 「我還在準備」).
 * - `question`: the question of a 確認點. 隱私模式 and the voice setting do not change it.
 * - `narration`: a 旁白, what the 夥伴 is about to do in a 指令. 隱私模式 hides it and does not speak it.
 */
export type MessageKind = "transcript" | "result" | "error" | "notice" | "question" | "narration";

/** What the bubble shows and what the voice says. `null` means nothing. */
export interface Presentation {
  bubble: string | null;
  speak: string | null;
}

/** The one place that decides how 隱私模式 and the voice setting change an output. `words` gives the words of 隱私模式. */
export function present(kind: MessageKind, text: string, options: OutputOptions, words: BuddyText = buddyText()): Presentation {
  const voice = (s: string) => (options.voiceReplies ? s : null);
  switch (kind) {
    case "question":
      return { bubble: text, speak: text };
    case "notice":
      return { bubble: text, speak: voice(text) };
    case "transcript":
      return { bubble: options.privacyMode ? null : text, speak: null };
    case "narration":
      return options.privacyMode ? { bubble: null, speak: null } : { bubble: text, speak: voice(text) };
    case "result": {
      const shown = options.privacyMode ? words.privateDone : text;
      return { bubble: shown, speak: voice(shown) };
    }
    case "error":
      return { bubble: options.privacyMode ? words.privateFailed : text, speak: null };
  }
}
