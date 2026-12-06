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
