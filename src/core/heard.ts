// 結尾口令: what the teacher said in a 聽寫, sorted by fixed rules.
// Pure functions, no state: the 夥伴核心 gives the words of this 聽寫 and the current setting.

/** What the 夥伴 does after the paste of a 聽寫 (結尾口令): press Enter or press Shift+Enter. */
export type PasteEnd = "enter" | "shift+enter";

/** The 結尾口令, one list of words for each end action. */
export interface EndPhrases {
  /** Paste, then press Enter. */
  send: readonly string[];
  /** Paste, then press Shift+Enter. */
  newLine: readonly string[];
  /** Paste nothing and press nothing: the teacher discards this 聽寫. */
  clear: readonly string[];
}

/** The three end actions of a 結尾口令, one for each list in `EndPhrases`. */
export const END_ACTIONS = ["send", "newLine", "clear"] as const satisfies readonly (keyof EndPhrases)[];
export type EndAction = (typeof END_ACTIONS)[number];

/** A full `EndPhrases`: `list` gives the words of each end action. */
export function endPhrasesOf(list: (action: EndAction) => readonly string[]): EndPhrases {
  return Object.fromEntries(END_ACTIONS.map((action) => [action, list(action)])) as Record<EndAction, readonly string[]>;
}

/** What each end action does after the 聽寫: press a key, or discard the 聽寫. */
const END_KEYS: Record<EndAction, PasteEnd | "clear"> = { send: "enter", newLine: "shift+enter", clear: "clear" };

/** The default 結尾口令. */
export const DEFAULT_END_PHRASES: EndPhrases = { send: ["送出"], newLine: ["換行"], clear: ["清掉"] };

/** The words that sort what the teacher said. An old settings.json also has 呼叫詞 here; nothing reads them. */
export interface HeardWords {
  /** The 結尾口令: a 聽寫 that ends with one of them after a pause gets its end action. */
  endPhrases: EndPhrases;
}

export const DEFAULT_HEARD_WORDS: HeardWords = { endPhrases: DEFAULT_END_PHRASES };

/**
 * What the teacher said:
 * - `dictation`: 聽寫. `text` is what to paste, as the transcription wrote it, without the 結尾口令 and the
 *   pause before it. A 結尾口令 with no pause before it stays in the text. `end` is the key to press after the paste. `text` is "" when the teacher said only
 *   「送出」 or 「換行」: then the 夥伴 only presses the key.
 * - `discard`: the 聽寫 ended with 「清掉」: paste nothing, press nothing.
 * - `nothing`: no words.
 */
export type Heard =
  | { kind: "dictation"; text: string; end?: PasteEnd }
  | { kind: "discard" }
  | { kind: "nothing" };

/** Spaces, punctuation and symbols at the end of the text. */
const TRAILING = /[\s\p{P}\p{S}]+$/u;

/** Sort the words of a 聽寫. */
export function sortDictation(text: string, phrases: EndPhrases): Heard {
  const dictation = text.trim();
  if (!dictation.replace(TRAILING, "")) return { kind: "nothing" };
  return withEndPhrase(dictation, phrases);
}

/**
 * The marks of a pause before a 結尾口令: spaces and punctuation such as 「，」「。」「、」「！」 or a dash.
 * Brackets and quotes are not a pause: in 「他說「好」送出」, 「送出」 is text.
 */
const PAUSE = /[\s\p{Pd}\p{Po}]+$/u;

/**
 * A 聽寫 sorted by its 結尾口令. Only the end counts, after the punctuation at the end is gone.
 * A 結尾口令 counts only after a pause or with no text before it: in 「作業已經送出」, 「送出」 is text.
 * Only one 結尾口令 counts; when two match, the longer one wins.
 */
function withEndPhrase(dictation: string, phrases: EndPhrases): Heard {
  const body = dictation.replace(TRAILING, "");
  const all = END_ACTIONS.flatMap((action) => phrases[action].map((w): [string, PasteEnd | "clear"] => [w, END_KEYS[action]]));
  const afterPause = (w: string) => {
    const before = body.slice(0, -w.length);
    return before === "" || PAUSE.test(before);
  };
  const match = all.filter(([w]) => w && body.endsWith(w) && afterPause(w)).sort((a, b) => b[0].length - a[0].length)[0];
  if (!match) return { kind: "dictation", text: dictation };
  const [word, action] = match;
  if (action === "clear") return { kind: "discard" };
  // Remove only the pause: a closing quote before it stays in the text.
  return { kind: "dictation", text: body.slice(0, -word.length).replace(PAUSE, ""), end: action };
}
