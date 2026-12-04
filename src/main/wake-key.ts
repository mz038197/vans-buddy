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
  private key = 0;
  private dictationKey = 0;
  private detecting = false;
  /** The swallowed keys that are down now. */
  private readonly held = new Set<number>();

  constructor(launch: () => HelperProcess, private readonly handlers: WakeKeyHandlers) {
    this.helper = new Helper(launch, {
      line: (line) => this.onLine(line),
      exited: (code, error) => {
        this.ready = false;
        this.handlers.exited?.(code, error);
      },
    });
  }

  start(wakeKey: number | null, dictationKey: number | null = null): void {
    this.key = wakeKey ?? 0;
    this.dictationKey = dictationKey ?? 0;
    this.helper.start();
  }

  /** Set the 喚醒鍵. This also ends detect mode. A held old key counts as released: its UP no longer arrives. */
  setKey(vk: number | null): void {
    if ((vk ?? 0) !== this.key && this.held.delete(this.key)) this.handlers.up();
    this.key = vk ?? 0;
    this.sendKeys();
  }

  /** Set the 聽寫鍵. This also ends detect mode. A held old key counts as released: its UP no longer arrives. */
  setDictationKey(vk: number | null): void {
    if ((vk ?? 0) !== this.dictationKey && this.held.delete(this.dictationKey)) this.handlers.dictationUp();
    this.dictationKey = vk ?? 0;
    this.sendKeys();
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

  private sendKeys() {
    if (this.detecting) this.detect(false);
    this.send(this.keysCommand());
  }

  private keysCommand() {
    return `keys ${this.key} ${this.dictationKey}`;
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
    if (vk !== 0 && vk === this.key) down ? this.handlers.down() : this.handlers.up();
    else if (vk !== 0 && vk === this.dictationKey) down ? this.handlers.dictationDown() : this.handlers.dictationUp();
  }

  private send(command: string) {
    if (this.ready) this.helper.send(command);
  }
}
