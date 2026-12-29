// The real 通話頁: one hidden window for each 通話 (renderer/call.js). It is never shown.
import { app, BrowserWindow, desktopCapturer, screen } from "electron";
import path from "node:path";
import type { VideoSource } from "../core/ports";
import { cameraProblem, cameraReason, TEXT } from "../core/text";
import { type CallPage, endCallsBeforeQuit, type LiveCallOptions, LiveCalls, type LiveEvent, type PageEvent } from "./live-call";

const cameraDevice = (id: string) => id.startsWith("camera:") ? id.slice("camera:".length) : undefined;

const PAGE = path.join(__dirname, "..", "..", "renderer", "call.html");

export class WindowCallPage implements CallPage {
  private readonly win: BrowserWindow;
  private readonly loaded: Promise<void>;
  private onEvent: (event: PageEvent) => void = () => {};
  private sequence = 0;
  private video: { id: string; request: number; camera?: string } | null = null;

  /** `silent`: no microphone and no speaker, for a check on this computer. */
  constructor(private readonly silent = false, preview?: (frame: string) => void) {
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
    page.ipc.on("call:video-ended", (_e, request: number) => this.videoLost(request));
    page.ipc.on("call:preview", (_e, request: number, frame: string) => {
      if (this.video?.camera && this.video.request === request) preview?.(frame);
    });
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
  cameraList = () => this.run<VideoSource[]>("cameras");
  cameras = () => this.cameraList().catch(() => []);

  /** Only for a silent trial page before the call. The trial closes this page before it dials. */
  async previewCamera(id: string, interrupted?: () => void): Promise<void> {
    const camera = cameraDevice(id);
    if (!this.silent || !camera) throw new Error("請用獨立的本機預覽頁選擇鏡頭。");
    this.onEvent = (event) => {
      if (event.type === "videoLost" || event.type === "lost") interrupted?.();
    };
    const request = ++this.sequence;
    this.video = { id, request, camera };
    const { problem } = await this.run<{ problem?: string }>("previewCamera", { request, camera }).catch(() => ({ problem: "page" }));
    if (this.video?.request !== request || !problem) return;
    this.stopVideo();
    if (problem === "playback") throw new Error("已取得鏡頭影像，但預覽無法播放。");
    if (problem === "page") throw new Error("通話頁無法執行預覽。");
    if (problem === "refused") throw new Error("通話頁已建立連線，不能當作本機預覽頁。");
    throw new Error(cameraReason(problem));
  }

  async sendVideo(id: string): Promise<void> {
    const request = ++this.sequence;
    const camera = cameraDevice(id);
    this.video = { id, request, camera };
    let display;
    if (!camera) {
      // No thumbnails. A camera request never touches desktopCapturer.
      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
      if (this.video?.request !== request) return;
      display = sources.find((one) => one.display_id === id)?.id;
    }
    const { problem } = camera || display
      ? await this.run<{ problem?: string }>("sendVideo", { request, camera, screen: display }).catch(() => ({ problem: "open" }))
      : { problem: "open" };
    if (this.video?.request !== request || !problem) return;
    this.stopVideo();
    if (problem === "refused") throw new Error(TEXT.videoNotAccepted);
    throw new Error(camera ? cameraProblem(problem) : TEXT.videoNotOpened);
  }
  stopVideo(): void {
    this.video = null;
    this.tell("stopVideo");
  }
  /** Windows can reuse a display id. A monitor change does not affect a camera. */
  private readonly screensChanged = () => {
    if (this.video && !this.video.camera) this.videoLost(this.video.request);
  };
  private videoLost(request: number) {
    const { video } = this;
    if (!video || video.request !== request) return;
    this.stopVideo();
    this.onEvent({ type: "videoLost", source: video.id, problem: video.camera ? TEXT.cameraLost : TEXT.videoLost });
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
export function wireCalls(options: Pick<LiveCallOptions, "apiKey" | "clock" | "log" | "voice">, preview: (frame: string) => void): LiveCalls {
  const calls = new LiveCalls({ ...options, newPage: () => new WindowCallPage(false, preview) });
  endCallsBeforeQuit(app, calls);
  return calls;
}
