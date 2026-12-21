// The real 通話頁: one hidden window for each 通話 (renderer/call.js). It is never shown.
import { app, BrowserWindow } from "electron";
import path from "node:path";
import { TEXT } from "../core/text";
import { type CallPage, endCallsBeforeQuit, type LiveCallOptions, LiveCalls, type LiveEvent, type PageEvent } from "./live-call";

const PAGE = path.join(__dirname, "..", "..", "renderer", "call.html");

export class WindowCallPage implements CallPage {
  private readonly win: BrowserWindow;
  private readonly loaded: Promise<void>;
  private onEvent: (event: PageEvent) => void = () => {};

  /** `silent`: no microphone and no speaker, for a check on this computer. */
  constructor(private readonly silent = false) {
    this.win = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "call-preload.js"),
        contextIsolation: true,
        sandbox: true,
        // Chromium slows the timers of a hidden window, and it wants a click before it plays a sound.
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    const page = this.win.webContents;
    page.setAudioMuted(silent);
    page.ipc.on("call:event", (_e, event: PageEvent) => this.onEvent(event));
    page.on("render-process-gone", () => this.onEvent({ type: "lost" }));
    this.loaded = this.win.loadFile(PAGE);
    this.loaded.catch(() => {}); // run() gives the error to its caller
  }

  async open(onEvent: (event: PageEvent) => void): Promise<string> {
    this.onEvent = onEvent;
    const { sdp, problem } = await this.run<{ sdp?: string; problem?: "microphone" }>("open", !this.silent);
    if (problem) throw new Error(TEXT.callNoMicrophone);
    if (!sdp) throw new Error(TEXT.callNotOpened);
    return sdp;
  }
  answer = (sdp: string) => this.run<void>("answer", sdp);
  send = (event: LiveEvent) => this.tell("send", event);
  hear = (on: boolean) => this.tell("hear", on);
  silence = () => this.tell("silence");
  close(): void {
    this.onEvent = () => {};
    if (!this.win.isDestroyed()) this.win.destroy();
  }

  /** Runs a function of the page. The error text of the page can quote the SDP, so it stops here. */
  private async run<T>(name: string, arg?: unknown): Promise<T> {
    try {
      await this.loaded;
      return (await this.win.webContents.executeJavaScript(`call.${name}(${arg === undefined ? "" : JSON.stringify(arg)})`)) as T;
    } catch {
      throw new Error(TEXT.callNotOpened);
    }
  }
  /** For a command without an answer. When the window is gone, the 通話 is over anyway. */
  private tell(name: string, arg?: unknown): void {
    void this.run(name, arg).catch(() => {});
  }
}

/** The real `call` port. 結束夥伴 waits until its 通話 ended. */
export function wireCalls(options: Pick<LiveCallOptions, "apiKey" | "clock" | "log" | "voice">): LiveCalls {
  const calls = new LiveCalls({ ...options, newPage: () => new WindowCallPage() });
  endCallsBeforeQuit(app, calls);
  return calls;
}
