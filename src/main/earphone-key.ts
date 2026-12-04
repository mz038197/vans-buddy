// 耳機鍵來源: a long-lived PowerShell + C# helper (helpers/earphone-key.ps1).
// The helper registers a "now playing" SMTC session (夥伴 / 耳機鍵已開啟), so Windows sends the
// play key of a Bluetooth earphone (for example one press on an AirPods stem) to it.
//
// Line protocol (one line each, UTF-8), from the helper only:
//   "READY"            the SMTC session is registered
//   "BUTTON <name>"    an SMTC button: PLAY, PAUSE, NEXT, PREVIOUS, ...
// The 夥伴 sends nothing. The helper exits when its stdin closes, and Windows then removes the session,
// so the earphone controls other players (YouTube) again.
import { Helper, type HelperProcess } from "./helper-process";

export interface EarphoneKeyHandlers {
  /** One press of the 耳機鍵 (PLAY or PAUSE). */
  pressed(): void;
  /** The helper stopped without stop(). */
  exited?(code: number | null, error?: Error): void;
}

export class EarphoneKeySource {
  private readonly helper: Helper;
  private isReady = false;

  constructor(launch: () => HelperProcess, private readonly handlers: EarphoneKeyHandlers) {
    this.helper = new Helper(launch, {
      line: (line) => this.onLine(line),
      exited: (code, error) => {
        this.isReady = false;
        this.handlers.exited?.(code, error);
      },
    });
  }

  /** True after the helper said READY, until it stops. */
  get ready(): boolean {
    return this.isReady;
  }

  /** Start the helper. Does nothing while a helper already runs, so only one SMTC session exists. */
  start(): void {
    this.helper.start();
  }

  /** Stop the helper. Windows removes the SMTC session when the helper process ends. */
  stop(): void {
    this.isReady = false;
    this.helper.stop();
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
