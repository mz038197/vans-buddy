// The real 通話頁: one hidden window for each 通話 (renderer/call.js). It is never shown.
import { app, BrowserWindow, desktopCapturer, screen } from "electron";
import path from "node:path";
import { TEXT } from "../core/text";
import { type CallPage, endCallsBeforeQuit, type LiveCallOptions, LiveCalls, type LiveEvent, type PageEvent } from "./live-call";

const PAGE = path.join(__dirname, "..", "..", "renderer", "call.html");

export class WindowCallPage implements CallPage {
  private readonly win: BrowserWindow;
  private readonly loaded: Promise<void>;
  private onEvent: (event: PageEvent) => void = () => {};
  /** The screen of the last sendVideo(), or null after a stop. */
  private video: { readonly screen: string } | null = null;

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
    page.ipc.on("call:screen-ended", () => this.videoLost());
    page.on("render-process-gone", () => this.onEvent({ type: "lost" }));
    screen.on("display-added", this.screensChanged);
    screen.on("display-removed", this.screensChanged);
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
  async sendVideo(id: string): Promise<void> {
    const video = (this.video = { screen: id });
    // A size of 0: no pictures of the screens, only their ids.
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
    if (this.video !== video) return;
    const source = sources.find((one) => one.display_id === id);
    const { problem } = source ? await this.run<{ problem?: "refused" | "screen" }>("sendScreen", source.id).catch(() => ({ problem: "screen" as const })) : { problem: "screen" as const };
    if (this.video !== video || !problem) return;
    this.video = null;
    throw new Error(problem === "refused" ? TEXT.videoNotAccepted : TEXT.videoNotOpened);
  }
  stopVideo(): void {
    this.video = null;
    this.tell("stopScreen");
  }
  /** Windows can give the number of the captured screen to another one, and then the wrong screen goes out. So stop, also when it is still there. */
  private readonly screensChanged = () => this.videoLost();
  private videoLost() {
    const { video } = this;
    if (!video) return;
    this.stopVideo();
    this.onEvent({ type: "videoLost", screen: video.screen });
  }
  silence(): void {
    this.video = null;
    this.tell("silence");
  }
  close(): void {
    this.onEvent = () => {};
    screen.off("display-added", this.screensChanged);
    screen.off("display-removed", this.screensChanged);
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
