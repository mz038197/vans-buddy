// The 夥伴語言: it changes 聽寫 and what Claude Code says in a 指令. The 夥伴's own text stays 繁體中文 (text.ts).

/** The 夥伴語言: 繁體中文 or English. */
export const BUDDY_LANGUAGES = ["zh-TW", "en"] as const;
export type BuddyLanguage = (typeof BUDDY_LANGUAGES)[number];

export const DEFAULT_LANGUAGE: BuddyLanguage = "zh-TW";

/** A saved or sent value as a 夥伴語言, or undefined when it is not one. */
export function knownLanguage(value: unknown): BuddyLanguage | undefined {
  return BUDDY_LANGUAGES.find((language) => language === value);
}

/** A saved or sent value as a 夥伴語言. Anything else (an old settings file, a bad value) is 繁體中文. */
export function cleanLanguage(value: unknown): BuddyLanguage {
  return knownLanguage(value) ?? DEFAULT_LANGUAGE;
}

const HAN = /\p{Script=Han}/u;
const LATIN_LETTER = /[A-Za-z]/;

/** The words of `text` with an English letter. A URL is one word. */
function latinWords(text: string): number {
  return text.split(/\s+/).filter((word) => LATIN_LETTER.test(word)).length;
}

/**
 * True when the text of a 聽寫 is not in `language` yet, so the 夥伴 translates it.
 * English: the text has a Chinese character.
 * 繁體中文: the text has no Chinese character and has at least two English words.
 * A mixed sentence such as 「打開 LINE」 is 繁體中文 already.
 * One word such as 「LINE」, 「npm」 or a URL is a name, so the 夥伴 pastes it as heard.
 */
export function needsTranslation(text: string, language: BuddyLanguage): boolean {
  if (language === "en") return HAN.test(text);
  return !HAN.test(text) && latinWords(text) >= 2;
}
