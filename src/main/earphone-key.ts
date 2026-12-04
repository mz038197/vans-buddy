// 耳機鍵來源: a long-lived PowerShell + C# helper (helpers/earphone-key.ps1).
// The helper registers a "now playing" SMTC session (夥伴 / 耳機鍵已開啟), so Windows sends the
// play key of a Bluetooth earphone (for example one press on an AirPods stem) to it.
//
// Line protocol (one line each, UTF-8), from the helper only:
//   "READY"            the SMTC session is registered
//   "BUTTON <name>"    an SMTC button: PLAY, PAUSE, NEXT, PREVIOUS, ...
// The 夥伴 sends nothing. The helper exits when its stdin closes, and Windows then removes the session,
// so the earphone controls other players (YouTube) again.
import { createInterface } from "node:readline";
import type { HookProcess } from "./wake-key";

export interface EarphoneKeyHandlers {
  /** One press of the 耳機鍵 (PLAY or PAUSE). */
  pressed(): void;
  /** The helper stopped without stop(). */
  exited?(code: number | null): void;
}

export class EarphoneKeySource {
  private proc: HookProcess | null = null;
  private isReady = false;

  constructor(private readonly launch: () => HookProcess, private readonly handlers: EarphoneKeyHandlers) {}

  /** True after the helper said READY, until it stops. */
  get ready(): boolean {
    return this.isReady;
  }

  /** Start the helper. Does nothing while a helper already runs, so only one SMTC session exists. */
  start(): void {
    if (this.proc) return;
    const proc = this.launch();
    this.proc = proc;
    proc.on("exit", (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.isReady = false;
      this.handlers.exited?.(code);
    });
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (this.proc === proc) this.onLine(line.trim());
    });
  }

  /** Stop the helper. Windows removes the SMTC session when the helper process ends. */
  stop(): void {
    const proc = this.proc;
    this.proc = null;
    this.isReady = false;
    proc?.kill();
  }

  private onLine(line: string) {
    if (line === "READY") {
      this.isReady = true;
      return;
    }
    // One press sends PAUSE while the session plays, and can send PLAY when it does not: both are one press.
    if (line === "BUTTON PLAY" || line === "BUTTON PAUSE") this.handlers.pressed();
  }
}
