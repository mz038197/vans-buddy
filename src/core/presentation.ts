import type { Sentence } from "./ports";
import { ownSentence, TEXT } from "./text";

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

/** What the bubble shows and what the voice says, sentence by sentence. `null` and `[]` mean nothing. */
export interface Presentation {
  bubble: string | null;
  speak: Sentence[];
}

/**
 * The one place that decides how 隱私模式 and the voice setting change an output.
 * `said`: one sentence, or sentences that show as one bubble, each in its own language
 * (for example 「我沒聽清楚。」 before a question in English). The voice speaks each language as one sentence.
 * The words of 隱私模式 are the 夥伴's own text, so they are 繁體中文.
 */
export function present(kind: MessageKind, said: Sentence | Sentence[], options: OutputOptions): Presentation {
  const parts = Array.isArray(said) ? said : [said];
  const text = parts.map((p) => p.text).join("");
  const spoken = joinSameLanguage(parts);
  const voice = (s: Sentence[]) => (options.voiceReplies ? s : []);
  switch (kind) {
    case "question":
      return { bubble: text, speak: spoken };
    case "notice":
      return { bubble: text, speak: voice(spoken) };
    case "transcript":
      return { bubble: options.privacyMode ? null : text, speak: [] };
    case "narration":
      return options.privacyMode ? { bubble: null, speak: [] } : { bubble: text, speak: voice(spoken) };
    case "result":
      return options.privacyMode
        ? { bubble: TEXT.privateDone, speak: voice([ownSentence(TEXT.privateDone)]) }
        : { bubble: text, speak: voice(spoken) };
    case "error":
      return { bubble: options.privacyMode ? TEXT.privateFailed : text, speak: [] };
  }
}

/** Neighbour sentences in the same language become one sentence. */
function joinSameLanguage(parts: Sentence[]): Sentence[] {
  const joined: Sentence[] = [];
  for (const part of parts) {
    const last = joined[joined.length - 1];
    if (last && last.language === part.language) joined[joined.length - 1] = { text: last.text + part.text, language: last.language };
    else joined.push(part);
  }
  return joined;
}
