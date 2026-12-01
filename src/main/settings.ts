import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** General settings, saved as JSON in the user data folder. Never put a key here. */
export interface Settings {
  /** Top-left corner of the 夥伴 window, or null for the default place. */
  position: { x: number; y: number } | null;
  /** Windows virtual-key code of the 喚醒鍵, or null when the teacher has not set one. */
  wakeKey: number | null;
  /** Show the agent-desktop cursor overlay while the 夥伴 operates the screen. */
  cursorOverlay: boolean;
}

export const DEFAULT_SETTINGS: Settings = { position: null, wakeKey: null, cursorOverlay: true };

export class SettingsStore {
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, "settings.json");
  }

  load(): Settings {
    try {
      return { ...DEFAULT_SETTINGS, ...(JSON.parse(readFileSync(this.file, "utf8")) as Partial<Settings>) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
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
