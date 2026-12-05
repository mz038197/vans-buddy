// 一種聽取 (ADR 0006): what the teacher said after a listening from rest, sorted by fixed rules.
// Pure functions, no state: the 夥伴核心 gives the words of this listening and the current setting.

/** The default 呼叫詞. 「伙伴」 is how the transcription sometimes writes 「夥伴」. */
export const DEFAULT_CALL_WORDS: readonly string[] = ["夥伴", "伙伴"];

/** The words that sort what the teacher said. */
export interface HeardWords {
  /** The 呼叫詞: a sentence that starts with one of them is a 指令. Never empty. */
  callWords: readonly string[];
}

export const DEFAULT_HEARD_WORDS: HeardWords = { callWords: DEFAULT_CALL_WORDS };

/**
 * What the teacher said:
 * - `command`: a 指令. `text` is the sentence without the 呼叫詞 and the punctuation and spaces after it.
 * - `dictation`: 聽寫. `text` is what to paste, as the transcription wrote it.
 * - `nothing`: no words, or only the 呼叫詞.
 */
export type Heard =
  | { kind: "command"; text: string }
  | { kind: "dictation"; text: string }
  | { kind: "nothing" };

/** Spaces, punctuation and symbols at the start of the text. */
const LEADING = /^[\s\p{P}\p{S}]+/u;
/** Spaces, punctuation and symbols at the end of the text. */
const TRAILING = /[\s\p{P}\p{S}]+$/u;

/** Sort the words of one listening from rest. */
export function sortHeard(text: string, words: HeardWords = DEFAULT_HEARD_WORDS): Heard {
  const command = withoutCallWord(text, words);
  if (command !== null) return command ? { kind: "command", text: command } : { kind: "nothing" };
  const dictation = text.trim();
  return dictation.replace(TRAILING, "") ? { kind: "dictation", text: dictation } : { kind: "nothing" };
}

/**
 * The text after the 呼叫詞 when the text starts with one, without the spaces and punctuation around it;
 * "" when only the 呼叫詞 is there; null when the text does not start with a 呼叫詞.
 * Spaces and punctuation before the 呼叫詞 do not count.
 */
export function withoutCallWord(text: string, words: HeardWords = DEFAULT_HEARD_WORDS): string | null {
  const start = text.replace(LEADING, "");
  const word = longestFirst(words.callWords).find((w) => w && start.startsWith(w));
  if (word === undefined) return null;
  const rest = start.slice(word.length).replace(LEADING, "").trimEnd();
  return rest.replace(TRAILING, "") ? rest : "";
}

/** A longer word first, so 「夥伴們」 wins over 「夥伴」 when both are set. */
const longestFirst = (list: readonly string[]) => [...list].sort((a, b) => b.length - a.length);
