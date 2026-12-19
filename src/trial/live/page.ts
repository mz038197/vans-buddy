// The real CallPage: one hidden window for each 通話 (renderer/live-call.js). It is never shown.
import { BrowserWindow, ipcMain, type IpcMainEvent } from "electron";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CallPage, Clip, PageEvent, PageOptions, ServerEvent } from "./call";
import type { Picture } from "./words";

const RENDERER = path.join(__dirname, "..", "..", "..", "renderer");
const ANSWER_MS = 20_000;

/** A hidden window, and commands for its page. */
export class HiddenPage<E> {
  readonly win: BrowserWindow;
  private next = 0;
  private readonly waiting = new Map<number, (problem: string | null, value?: unknown) => void>();
  private readonly loaded: Promise<void>;
  private listener: (e: E) => void = () => {};

  constructor(file: string, silent: boolean) {
    this.win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(RENDERER, "live-preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" } });
    this.win.webContents.setAudioMuted(silent);
    this.win.webContents.on("render-process-gone", () => this.fail("這個視窗的程式停了"));
    ipcMain.on("live:done", this.done);
    ipcMain.on("live:event", this.event);
    this.loaded = this.win.loadFile(path.join(RENDERER, file));
    this.loaded.catch(() => {});
  }
  private mine = (e: IpcMainEvent) => !this.win.isDestroyed() && e.sender === this.win.webContents;
  private done = (e: IpcMainEvent, n: number, problem: string | null, value: unknown) => {
    if (this.mine(e)) this.waiting.get(n)?.(problem, value);
  };
  private event = (e: IpcMainEvent, event: E) => {
    if (this.mine(e)) this.listener(event);
  };
  private fail(why: string): void {
    for (const end of [...this.waiting.values()]) end(why);
  }
  ready = () => this.loaded;
  on(listener: (e: E) => void): void {
    this.listener = listener;
  }

  async do<T = void>(name: string, arg?: unknown): Promise<T> {
    await this.loaded;
    if (this.win.isDestroyed() || this.win.webContents.isCrashed()) throw new Error("這個視窗已經關掉");
    const n = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.waiting.get(n)?.(`${name} 沒有回答`), ANSWER_MS);
      this.waiting.set(n, (problem, value) => {
        clearTimeout(timer);
        this.waiting.delete(n);
        if (problem) reject(new Error(problem));
        else resolve(value as T);
      });
      this.win.webContents.send("live:do", n, name, arg);
    });
  }

  close(): void {
    this.listener = () => {};
    ipcMain.off("live:done", this.done);
    ipcMain.off("live:event", this.event);
    this.fail("這個視窗關掉了");
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

/** Bytes of a sound file that can move to the page. */
export function bytesOf(file: string): ArrayBuffer {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

export class WindowCallPage implements CallPage {
  protected page: HiddenPage<PageEvent> | null = null;

  /** `real`: false in a rehearsal. Then the microphone stays closed and nothing comes out of the speaker. */
  constructor(private readonly real: boolean) {}

  async open(o: PageOptions, on: (e: PageEvent) => void): Promise<string> {
    const loud = this.real && o.microphone;
    this.page = new HiddenPage<PageEvent>("live-call.html", !loud);
    this.page.on(on);
    if (o.network) {
      // Chromium can drop the packets of a connection only when its network tools were on before the connection began.
      await this.page.ready();
      const { debugger: tools } = this.page.win.webContents;
      tools.attach("1.3");
      await tools.sendCommand("Network.enable");
      await this.offline(false);
    }
    return this.page.do<string>("open", { microphone: loud, video: o.video, loud });
  }
  answer = (sdp: string) => this.page!.do("answer", sdp);
  /** These need no answer. A window that is gone is seen by the 通話 itself. */
  private tell(name: string, arg?: unknown): void {
    void this.page?.do(name, arg).catch(() => {});
  }
  send = (event: ServerEvent) => this.tell("send", event);
  play(clip: Clip): void {
    this.tell("play", { bytes: bytesOf(clip.file) });
  }
  hear = (on: boolean) => this.tell("hear", on);
  show(picture: Picture | null): void {
    this.tell("show", picture);
  }

  /** The network tools of Chromium drop every packet of this window. The network of the computer stays. It needs `network`. */
  async offline(on: boolean): Promise<void> {
    const wc = this.page?.win.webContents;
    if (!wc || wc.isDestroyed() || wc.isCrashed()) return;
    // With no latency and no loss, Chromium takes the tools away from the connection. So 1 ms stays.
    await wc.debugger.sendCommand("Network.emulateNetworkConditions", { offline: false, latency: 1, downloadThroughput: -1, uploadThroughput: -1, packetLoss: on ? 100 : 0 });
  }
  crash = () => void this.page?.win.webContents.forcefullyCrashRenderer();
  close(): void {
    this.page?.close();
  }
}
