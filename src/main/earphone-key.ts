// 耳機鍵來源: a long-lived PowerShell + C# helper (helpers/earphone-key.ps1).
// The helper registers a "now playing" SMTC session (夥伴 / 耳機鍵已開啟), so Windows sends the
// play key of a Bluetooth earphone (for example one press on an AirPods stem) to it.
//
// Line protocol (one line each, UTF-8), from the helper only:
//   "READY"            the SMTC session is registered (the 夥伴 does not need it; it helps a manual check)
//   "BUTTON <name>"    an SMTC button: PLAY, PAUSE, NEXT, PREVIOUS, ...
// A real AirPods test (2026-12-04): one press sends PAUSE, a double press sends NEXT, and a triple press
// sends NEXT and then PAUSE. So NEXT is a double press of the 耳機鍵, and the 夥伴 takes the earphone's
// next-track button while the 耳機鍵 is on.
// The 夥伴 sends nothing. The helper exits when its stdin closes, and Windows then removes the session,
// so the earphone controls other players (YouTube) again.
import { Helper, type HelperProcess } from "./helper-process";

export interface EarphoneKeyHandlers {
  /** One press of the 耳機鍵 (PLAY or PAUSE). */
  pressed(): void;
  /** A double press of the 耳機鍵 (NEXT). */
  doublePressed(): void;
  /** The helper stopped without stop(). */
  exited?(code: number | null, error?: Error): void;
}

export class EarphoneKeySource {
  private readonly helper: Helper;

  constructor(launch: () => HelperProcess, handlers: EarphoneKeyHandlers) {
    this.helper = new Helper(launch, {
      // One press sends PAUSE while the session plays, and can send PLAY when it does not: both are one press.
      line: (line) => {
        if (line === "BUTTON PLAY" || line === "BUTTON PAUSE") handlers.pressed();
        else if (line === "BUTTON NEXT") handlers.doublePressed();
      },
      exited: (code, error) => handlers.exited?.(code, error),
    });
  }

  /**
   * Start the helper. Does nothing while a helper already runs. While a stopped helper has not exited yet,
   * the new helper starts when it exits. So only one SMTC session exists.
   */
  start(): void {
    this.helper.start();
  }

  /** Stop the helper. Windows removes the SMTC session when the helper process ends. */
  stop(): void {
    this.helper.stop();
  }
}
