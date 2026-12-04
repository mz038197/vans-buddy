import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Shortcut } from "../core/shortcuts";
import { cleanSwitches, DEFAULT_PERMISSION_SWITCHES, type PermissionSwitch, type PermissionSwitches } from "../core/permissions";

/** General settings, saved as JSON in the user data folder. Never put a key here. */
export interface Settings {
  /** Top-left corner of the 夥伴 window, or null for the default place. */
  position: { x: number; y: number } | null;
  /** Windows virtual-key code of the 喚醒鍵, or null when the teacher has not set one. */
  wakeKey: number | null;
  /** Windows virtual-key code of the 聽寫鍵, or null: 聽寫 by key is off. Never the same key as the 喚醒鍵. */
  dictationKey: number | null;
  /** 耳機鍵: one press of the play key of a Bluetooth earphone acts like a click on the 夥伴圖案; a double press starts 聽寫. Off by default. */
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
}

/** The states that can have their own picture: 待命、聽取中、處理中、確認中、出錯. */
export const PICTURE_STATES = ["idle", "listening", "processing", "confirming", "error"] as const;
export type PictureState = (typeof PICTURE_STATES)[number];
export type StatePictures = Partial<Record<PictureState, string>>;

export type { Shortcut };

export const DEFAULT_SETTINGS: Settings = {
  position: null,
  wakeKey: null,
  dictationKey: null,
  earphoneKey: false,
  picture: null,
  statePictures: {},
  privacyMode: false,
  voiceReplies: true,
  cursorOverlay: true,
  shortcuts: [],
  permissions: { ...DEFAULT_PERMISSION_SWITCHES },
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

/** The two keys that the keyboard-hook helper swallows. */
export type KeySetting = "wakeKey" | "dictationKey";
export type KeyResult = { ok: true; key: number | null } | { ok: false; error: string };

const KEY_NAME: Record<KeySetting, string> = { wakeKey: "喚醒鍵", dictationKey: "聽寫鍵" };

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
      const saved = { ...DEFAULT_SETTINGS, ...(JSON.parse(readFileSync(this.file, "utf8")) as Partial<Settings>) };
      return { ...saved, shortcuts: cleanShortcuts(saved.shortcuts), permissions: cleanSwitches(saved.permissions) };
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

  /** Set the 喚醒鍵 or the 聽寫鍵. The same key cannot be both: that is refused, and nothing changes. */
  setKey(which: KeySetting, vk: unknown): KeyResult {
    const key = cleanKey(vk);
    const other: KeySetting = which === "wakeKey" ? "dictationKey" : "wakeKey";
    if (key !== null && this.load()[other] === key) {
      return { ok: false, error: `這個鍵已經是${KEY_NAME[other]}，請換一個鍵。` };
    }
    this.update({ [which]: key });
    return { ok: true, key };
  }

  update(patch: Partial<Settings>): Settings {
    const next = { ...this.load(), ...patch };
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(next, null, 2));
    return next;
  }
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

  constructor(dir: string, private readonly cipher: Cipher, private readonly env: NodeJS.ProcessEnv = process.env) {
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
    if (!this.cipher.isEncryptionAvailable()) throw new Error("這台電腦不能加密儲存金鑰，請改用環境變數 VCR_API_KEY。");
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
