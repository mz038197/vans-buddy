// 喚醒鍵來源: a long-lived PowerShell + C# helper (helpers/wake-key.ps1) with a low-level keyboard hook.
// The helper swallows the 喚醒鍵, so other programs (PowerPoint) never see it.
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
  down(): void;
  up(): void;
  /** A key went down while detect mode is on. */
  seen(vk: number): void;
  /** The helper stopped without stop(). */
  exited?(code: number | null, error?: Error): void;
}

export class WakeKeySource {
  private readonly helper: Helper;
  private ready = false;
  private key = 0;
  private detecting = false;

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

  /** Set the 喚醒鍵. This also ends detect mode. */
  setKey(vk: number | null): void {
    if (this.detecting) this.detect(false);
    this.key = vk ?? 0;
    this.send(`key ${this.key}`);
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

  private onLine(line: string) {
    if (line === "READY") {
      this.ready = true;
      this.send(`key ${this.key}`);
      if (this.detecting) this.send("detect 1");
      return;
    }
    const m = /^(DOWN|UP|SEEN) (\d+)$/.exec(line);
    if (!m) return;
    const vk = Number(m[2]);
    if (m[1] === "DOWN") this.handlers.down();
    else if (m[1] === "UP") this.handlers.up();
    else this.handlers.seen(vk);
  }

  private send(command: string) {
    if (this.ready) this.helper.send(command);
  }
}
