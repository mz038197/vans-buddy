// 喚醒鍵來源: a long-lived PowerShell + C# helper (helpers/wake-key.ps1) with a low-level keyboard hook.
// The helper swallows two keys, the 喚醒鍵 and the 聽寫鍵, so other programs (PowerPoint) never see them.
//
// Line protocol (one line each, UTF-8):
//   to the helper:   "keys <wake> <dictation>"  set the 喚醒鍵 and the 聽寫鍵 (0 = none: swallow nothing for it)
//                    "detect 1|0"               detect mode on/off (one mode for both settings)
//   from the helper: "READY"         the hook is installed
//                    "DOWN <vk>"     a swallowed key went down (Windows repeats this while the key is held)
//                    "UP <vk>"       a swallowed key went up
//                    "SEEN <vk>"     another key went down (only in detect mode)
// The 夥伴 tells the two keys apart by <vk>.
//
// The helper exits when its stdin closes, so the hook goes away even if the 夥伴 crashes.
import { Helper, type HelperProcess } from "./helper-process";
import type { KeySetting } from "./settings";

export interface WakeKeyHandlers {
  /** The 喚醒鍵 went down. */
  down(): void;
  /** The 喚醒鍵 went up. */
  up(): void;
  /** The 聽寫鍵 went down. */
  dictationDown(): void;
  /** The 聽寫鍵 went up. */
  dictationUp(): void;
  /** A key went down while detect mode is on. */
  seen(vk: number): void;
  /** The helper stopped without stop(). */
  exited?(code: number | null, error?: Error): void;
}

export class WakeKeySource {
  private readonly helper: Helper;
  private ready = false;
  /** The virtual-key code of each key setting; 0 = none. */
  private readonly keys: Record<KeySetting, number> = { wakeKey: 0, dictationKey: 0 };
  /** The handler of each key setting, for DOWN (true) and UP (false). */
  private readonly press: Record<KeySetting, (down: boolean) => void>;
  private detecting = false;
  /** The swallowed keys that are down now. */
  private readonly held = new Set<number>();

  constructor(launch: () => HelperProcess, private readonly handlers: WakeKeyHandlers) {
    this.press = {
      wakeKey: (down) => (down ? handlers.down() : handlers.up()),
      dictationKey: (down) => (down ? handlers.dictationDown() : handlers.dictationUp()),
    };
    this.helper = new Helper(launch, {
      line: (line) => this.onLine(line),
      exited: (code, error) => {
        this.ready = false;
        this.handlers.exited?.(code, error);
      },
    });
  }

  start(wakeKey: number | null, dictationKey: number | null = null): void {
    this.keys.wakeKey = wakeKey ?? 0;
    this.keys.dictationKey = dictationKey ?? 0;
    this.helper.start();
  }

  /**
   * Set the 喚醒鍵 or the 聽寫鍵. This also ends detect mode.
   * A held old key counts as released: its UP no longer arrives.
   */
  setKey(which: KeySetting, vk: number | null): void {
    const old = this.keys[which];
    if ((vk ?? 0) !== old && this.held.delete(old)) this.press[which](false);
    this.keys[which] = vk ?? 0;
    if (this.detecting) this.detect(false);
    this.send(this.keysCommand());
  }

  detect(on: boolean): void {
    this.detecting = on;
    this.send(`detect ${on ? 1 : 0}`);
  }

  /** Stop the helper. Windows removes the hook when the helper process ends. */
  stop(): void {
    this.ready = false;
    this.helper.stop();
  }

  private keysCommand() {
    return `keys ${this.keys.wakeKey} ${this.keys.dictationKey}`;
  }

  private onLine(line: string) {
    if (line === "READY") {
      this.ready = true;
      this.send(this.keysCommand());
      if (this.detecting) this.send("detect 1");
      return;
    }
    const m = /^(DOWN|UP|SEEN) (\d+)$/.exec(line);
    if (!m) return;
    const vk = Number(m[2]);
    if (m[1] === "SEEN") return this.handlers.seen(vk);
    const down = m[1] === "DOWN";
    if (down) this.held.add(vk);
    else this.held.delete(vk);
    const which = vk === 0 ? undefined : (Object.keys(this.keys) as KeySetting[]).find((k) => this.keys[k] === vk);
    if (which) this.press[which](down);
  }

  private send(command: string) {
    if (this.ready) this.helper.send(command);
  }
}
