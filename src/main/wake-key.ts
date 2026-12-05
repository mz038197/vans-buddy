// 喚醒鍵來源: a long-lived PowerShell + C# helper (helpers/wake-key.ps1) with a low-level keyboard hook.
// The helper swallows one key, the 喚醒鍵, so other programs (PowerPoint) never see it.
//
// Line protocol (one line each, UTF-8):
//   to the helper:   "key <vk>"      set the 喚醒鍵 (0 = none: swallow nothing)
//                    "detect 1|0"    detect mode on/off
//   from the helper: "READY"         the hook is installed
//                    "DOWN <vk>"     the 喚醒鍵 went down (Windows repeats this while the key is held)
//                    "UP <vk>"       the 喚醒鍵 went up
//                    "SEEN <vk>"     another key went down (only in detect mode)
//
// The helper exits when its stdin closes, so the hook goes away even if the 夥伴 crashes.
import { Helper, type HelperProcess } from "./helper-process";

export interface WakeKeyHandlers {
  /** The 喚醒鍵 went down. */
  down(): void;
  /** The 喚醒鍵 went up. */
  up(): void;
  /** A key went down while detect mode is on. */
  seen(vk: number): void;
  /** The helper stopped without stop(). */
  exited?(code: number | null, error?: Error): void;
}

export class WakeKeySource {
  private readonly helper: Helper;
  private ready = false;
  /** The virtual-key code of the 喚醒鍵; 0 = none. */
  private key = 0;
  private detecting = false;
  /** The 喚醒鍵 is down now. */
  private held = false;

  constructor(launch: () => HelperProcess, private readonly handlers: WakeKeyHandlers) {
    this.helper = new Helper(launch, {
      line: (line) => this.onLine(line),
      exited: (code, error) => {
        this.ready = false;
        this.handlers.exited?.(code, error);
      },
    });
  }

  start(wakeKey: number | null): void {
    this.key = wakeKey ?? 0;
    this.helper.start();
  }

  /**
   * Set the 喚醒鍵. This also ends detect mode.
   * A held old key counts as released: its UP no longer arrives.
   */
  setKey(vk: number | null): void {
    if ((vk ?? 0) !== this.key && this.held) {
      this.held = false;
      this.handlers.up();
    }
    this.key = vk ?? 0;
    if (this.detecting) this.detect(false);
    this.send(this.keyCommand());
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

  private keyCommand() {
    return `key ${this.key}`;
  }

  private onLine(line: string) {
    if (line === "READY") {
      this.ready = true;
      this.send(this.keyCommand());
      if (this.detecting) this.send("detect 1");
      return;
    }
    const m = /^(DOWN|UP|SEEN) (\d+)$/.exec(line);
    if (!m) return;
    const vk = Number(m[2]);
    if (m[1] === "SEEN") return this.handlers.seen(vk);
    if (vk === 0 || vk !== this.key) return;
    this.held = m[1] === "DOWN";
    if (this.held) this.handlers.down();
    else this.handlers.up();
  }

  private send(command: string) {
    if (this.ready) this.helper.send(command);
  }
}
