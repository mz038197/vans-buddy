import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** General settings, saved as JSON in the user data folder. Never put a key here. */
export interface Settings {
  /** Top-left corner of the 夥伴 window, or null for the default place. */
  position: { x: number; y: number } | null;
  /** Windows virtual-key code of the 喚醒鍵, or null when the teacher has not set one. */
  wakeKey: number | null;
  /** The 捷徑清單. Only the teacher edits it (settings window). No tool changes it. */
  shortcuts: Shortcut[];
}

/** One entry of the 捷徑清單: a name the teacher says, and a URL or a file path. */
export interface Shortcut {
  name: string;
  target: string;
}

export const DEFAULT_SETTINGS: Settings = { position: null, wakeKey: null, shortcuts: [] };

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

export class SettingsStore {
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, "settings.json");
  }

  load(): Settings {
    try {
      const saved = { ...DEFAULT_SETTINGS, ...(JSON.parse(readFileSync(this.file, "utf8")) as Partial<Settings>) };
      return { ...saved, shortcuts: cleanShortcuts(saved.shortcuts) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  /** Save the whole 捷徑清單 from the settings window. Returns the list as saved. */
  setShortcuts(list: unknown): Shortcut[] {
    return this.update({ shortcuts: cleanShortcuts(list) }).shortcuts;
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
