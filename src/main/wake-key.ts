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
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

/** The part of a child process that the source uses. */
export interface HookProcess {
  stdin: Writable;
  stdout: Readable;
  kill(): boolean;
  on(event: "exit", fn: (code: number | null) => void): unknown;
}

export interface WakeKeyHandlers {
  down(): void;
  up(): void;
  /** A key went down while detect mode is on. */
  seen(vk: number): void;
  /** The helper stopped without stop(). */
  exited?(code: number | null): void;
}

export class WakeKeySource {
  private proc: HookProcess | null = null;
  private ready = false;
  private key = 0;
  private detecting = false;

  constructor(private readonly launch: () => HookProcess, private readonly handlers: WakeKeyHandlers) {}

  start(wakeKey: number | null): void {
    this.key = wakeKey ?? 0;
    const proc = this.launch();
    this.proc = proc;
    proc.on("exit", (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.ready = false;
      this.handlers.exited?.(code);
    });
    createInterface({ input: proc.stdout }).on("line", (line) => this.onLine(line.trim()));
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
    const proc = this.proc;
    this.proc = null;
    this.ready = false;
    proc?.kill();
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
    if (this.ready && this.proc) this.proc.stdin.write(command + "\n");
  }
}

/** Start the real helper script with Windows PowerShell. */
export function launchHookHelper(script: string): () => HookProcess {
  return () =>
    spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
}
