import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Shortcut } from "../core/shortcuts";
import { TEXT } from "../core/text";
import { type CallVoice, DEFAULT_CALL_VOICE, knownCallVoice } from "../core/call-voice";
import { cleanLanguage, DEFAULT_LANGUAGE, knownLanguage, type BuddyLanguage } from "../core/language";
import { cleanSwitches, DEFAULT_PERMISSION_SWITCHES, type PermissionSwitch, type PermissionSwitches } from "../core/permissions";
import { DEFAULT_HEARD_WORDS, END_ACTIONS, endPhrasesOf, type EndAction, type EndPhrases, type HeardWords } from "../core/heard";

/** General settings, saved as JSON in the user data folder. Never put a key here. */
export interface Settings {
  /** Top-left corner of the 夥伴 window, or null for the default place. */
  position: { x: number; y: number } | null;
  /** Windows virtual-key code of the 喚醒鍵, or null when the teacher has not set one. */
  wakeKey: number | null;
  /** 耳機鍵: one press of the play key of a Bluetooth earphone acts like a click on the 夥伴圖案; a double press does nothing. Off by default. */
  earphoneKey: boolean;
  /** Path of the main picture (PNG), or null for the default picture. */
  picture: string | null;
  /** A picture for each state. A state without one uses the main picture. */
  statePictures: StatePictures;
  /** 隱私模式: the bubble and the normal voice reply say only 完成 or 失敗. */
  privacyMode: boolean;
  /** Speak the normal replies. A 確認點 is always spoken. */
  voiceReplies: boolean;
  /** Show the agent-desktop cursor overlay while the 夥伴 operates the screen. */
  cursorOverlay: boolean;
  /** The 捷徑清單. Only the teacher edits it (settings window). No tool changes it. */
  shortcuts: Shortcut[];
  /** The 權限開關. All on by default: no limit. */
  permissions: PermissionSwitches;
  /** The 呼叫詞 (never empty) and the 結尾口令 (an empty list turns that end action off). */
  heardWords: HeardWords;
  /** The 夥伴語言. An old file without it is 繁體中文. */
  language: BuddyLanguage;
  /** 新版（通話）. Off by default. The 夥伴 reads it only when it starts. */
  newVersion: boolean;
  /** 夥伴的聲音 in a 通話. The 舊版 does not use it. */
  callVoice: CallVoice;
}

/** The states that can have their own picture: 待命、聽取中、處理中、確認中、出錯. */
export const PICTURE_STATES = ["idle", "listening", "processing", "confirming", "error"] as const;
export type PictureState = (typeof PICTURE_STATES)[number];
export type StatePictures = Partial<Record<PictureState, string>>;

export type { Shortcut };

export const DEFAULT_SETTINGS: Settings = {
  position: null,
  wakeKey: null,
  earphoneKey: false,
  picture: null,
  statePictures: {},
  privacyMode: false,
  voiceReplies: true,
  cursorOverlay: true,
  shortcuts: [],
  permissions: { ...DEFAULT_PERMISSION_SWITCHES },
  heardWords: DEFAULT_HEARD_WORDS,
  language: DEFAULT_LANGUAGE,
  newVersion: false,
  callVoice: DEFAULT_CALL_VOICE,
};

/** Trimmed rows with a name and a target. A repeated name keeps only the first row. */
function cleanShortcuts(list: unknown): Shortcut[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Shortcut[] = [];
  for (const row of list) {
    const name = typeof row?.name === "string" ? row.name.trim() : "";
    const target = typeof row?.target === "string" ? row.target.trim() : "";
    if (!name || !target || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, target });
  }
  return out;
}

/** A Windows virtual-key code (1 to 255), or null. */
function cleanKey(vk: unknown): number | null {
  return typeof vk === "number" && Number.isInteger(vk) && vk > 0 && vk < 256 ? vk : null;
}

export class SettingsStore {
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, "settings.json");
  }

  load(): Settings {
    try {
      // An old file can have a 聽寫鍵 (dictationKey). The 聽寫鍵 is gone: drop it, so no key is swallowed for it.
      const { dictationKey: _dropped, ...file } = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Settings> & { dictationKey?: unknown };
      const saved = { ...DEFAULT_SETTINGS, ...file };
      return {
        ...saved,
        shortcuts: cleanShortcuts(saved.shortcuts),
        permissions: cleanSwitches(saved.permissions),
        heardWords: cleanSavedHeardWords(saved.heardWords),
        language: cleanLanguage(saved.language),
        newVersion: saved.newVersion === true,
        callVoice: knownCallVoice(saved.callVoice) ?? DEFAULT_CALL_VOICE,
      };
    } catch {
      return { ...DEFAULT_SETTINGS, permissions: { ...DEFAULT_PERMISSION_SWITCHES } };
    }
  }

  /** Turn one 權限開關 on or off. Returns all switches as saved. An unknown name changes nothing. */
  setPermission(name: PermissionSwitch, on: boolean): PermissionSwitches {
    const current = this.load().permissions;
    if (!(name in current)) return current;
    return this.update({ permissions: { ...current, [name]: on === true } }).permissions;
  }

  /** Save the whole 捷徑清單 from the settings window. Returns the list as saved. */
  setShortcuts(list: unknown): Shortcut[] {
    return this.update({ shortcuts: cleanShortcuts(list) }).shortcuts;
  }

  /** Set the 喚醒鍵, the one key that the keyboard-hook helper swallows. Returns the key as saved: a bad code is null. */
  setWakeKey(vk: unknown): number | null {
    return this.update({ wakeKey: cleanKey(vk) }).wakeKey;
  }

  /** Set the 夥伴語言 from the settings window. Returns the 夥伴語言 as saved: an unknown value changes nothing. */
  setLanguage(language: unknown): BuddyLanguage {
    const known = knownLanguage(language);
    return known ? this.update({ language: known }).language : this.language();
  }

  /** The saved 夥伴語言. An arrow property, not a method, so that it can be passed as a function and `this` stays bound. */
  language = (): BuddyLanguage => this.load().language;

  /** Set 夥伴的聲音 from the settings window. Returns the voice as saved: an unknown value changes nothing. */
  setCallVoice(voice: unknown): CallVoice {
    const known = knownCallVoice(voice);
    return known ? this.update({ callVoice: known }).callVoice : this.callVoice();
  }

  /** The saved voice. An arrow property for the same reason as `language`. */
  callVoice = (): CallVoice => this.load().callVoice;

  update(patch: Partial<Settings>): Settings {
    const next = { ...this.load(), ...patch };
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(next, null, 2));
    return next;
  }

  /**
   * Save the 呼叫詞 and the 結尾口令 from the settings window. Each field holds words split by commas.
   * No 呼叫詞, or one word in two 結尾口令 lists, is refused: the old setting stays.
   */
  setHeardWords(fields: HeardWordsFields): HeardWordsResult {
    const callWords = splitWords(fields.callWords);
    if (callWords.length === 0) return { ok: false, error: TEXT.emptyCallWords };
    const endPhrases = endPhrasesOf((action) => splitWords(fields[action]));
    const twice = wordInTwoLists(endPhrases);
    if (twice) return { ok: false, error: TEXT.endPhraseTwice(twice) };
    const words = { callWords, endPhrases };
    this.update({ heardWords: words });
    return { ok: true, words };
  }
}

/** The 呼叫詞 and the 結尾口令 as the settings window sends them: each field is words split by commas. */
export type HeardWordsFields = { callWords?: unknown } & Partial<Record<EndAction, unknown>>;
export type HeardWordsResult = { ok: true; words: HeardWords } | { ok: false; error: string };

/** Trimmed words from a comma-separated text (「,」, 「，」 or 「、」) or a list. No empty word, no repeated word. */
function splitWords(field: unknown): string[] {
  const parts: unknown[] = typeof field === "string" ? field.split(/[,，、]/) : Array.isArray(field) ? field : [];
  const words = parts.filter((w): w is string => typeof w === "string").map((w) => w.trim()).filter(Boolean);
  return [...new Set(words)];
}

/** The first word that is in two 結尾口令 lists, or null. */
function wordInTwoLists(endPhrases: EndPhrases): string | null {
  const seen = new Set<string>();
  for (const list of END_ACTIONS.map((action) => endPhrases[action])) {
    const twice = list.find((word) => seen.has(word));
    if (twice) return twice;
    for (const word of list) seen.add(word);
  }
  return null;
}

/** The saved 呼叫詞 and 結尾口令. A broken part uses its default. */
function cleanSavedHeardWords(saved: unknown): HeardWords {
  const raw = (typeof saved === "object" && saved !== null ? saved : {}) as Partial<Record<keyof HeardWords, unknown>>;
  const callWords = splitWords(raw.callWords);
  const ends = (typeof raw.endPhrases === "object" && raw.endPhrases !== null ? raw.endPhrases : {}) as Partial<Record<keyof EndPhrases, unknown>>;
  const list = (name: EndAction) => (Array.isArray(ends[name]) ? splitWords(ends[name]) : [...DEFAULT_HEARD_WORDS.endPhrases[name]]);
  return {
    callWords: callWords.length > 0 ? callWords : [...DEFAULT_HEARD_WORDS.callWords],
    endPhrases: endPhrasesOf(list),
  };
}

/** The part of Electron `safeStorage` that the key store uses. */
export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export type ApiKeySource = "env" | "stored" | "none";

/** The Classroom API Key: `VCR_API_KEY` first, otherwise the key typed in the settings window (encrypted). */
export class ApiKeyStore {
  private readonly file: string;

  constructor(
    dir: string,
    private readonly cipher: Cipher,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.file = path.join(dir, "api-key.bin");
  }

  get(): string | null {
    const fromEnv = this.env.VCR_API_KEY?.trim();
    if (fromEnv) return fromEnv;
    return this.readStored();
  }

  source(): ApiKeySource {
    if (this.env.VCR_API_KEY?.trim()) return "env";
    return this.readStored() ? "stored" : "none";
  }

  save(key: string): void {
    if (!this.cipher.isEncryptionAvailable()) throw new Error(TEXT.noEncryption);
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, this.cipher.encryptString(key.trim()));
  }

  private readStored(): string | null {
    if (!existsSync(this.file)) return null;
    try {
      return this.cipher.decryptString(readFileSync(this.file)).trim() || null;
    } catch {
      return null;
    }
  }
}
