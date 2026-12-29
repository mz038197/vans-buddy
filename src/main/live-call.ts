// The `call` port of the 新版 (ADR 0011): the router starts and ends a 通話, and the 通話頁 carries the sound and the
// events between the 夥伴 and OpenAI. One rule is above the others: a 通話 that started must end, because it costs money.
import { type Call, type CallEvent, type CallPort, CallRefused, type CallSetup, type Clock, type VideoSource } from "../core/ports";
import type { CallVoice } from "../core/call-voice";
import { SILENCE_MS } from "../core/call-guard";
import { TEXT } from "../core/text";
import { LiveRouter } from "./live-router";
import type { Log } from "./log";
import type { RouterOptions } from "./router";

/** From the press to `connected`. */
const CONNECT_LIMIT_MS = 10_000;
const CLOSE_TRIES = 3;
/** The time for a session.close to leave the computer, before the page closes. */
const DIRECT_CLOSE_MS = 1500;
/** OpenAI takes 500 tokens in one event (VC-337). A Chinese character is about one token. */
const SAY_LETTERS = 400;

/** An event of OpenAI, or one for OpenAI. */
export interface LiveEvent { type: string; [field: string]: unknown }
/** `at`: the moment of the event, as a time of Date.now(). */
export type PageEvent =
  /** The connection to OpenAI is open. */
  | { type: "connected" }
  /** Nothing goes through now. `connected` comes again when it recovers, and `lost` when it does not. */
  | { type: "interrupted" }
  /** The connection broke. */
  | { type: "lost" }
  | { type: "data"; event: LiveEvent; at: number }
  /** The 視訊 of this source stopped by itself. */
  | { type: "videoLost"; source: string; problem: string }
  | { type: "sound"; who: "front"; on: boolean; at: number };

/** The 通話頁: a window that nobody sees, with the microphone and the WebRTC connection of one 通話. */
export interface CallPage {
  /** Open the microphone and make the connection request (SDP). Rejects with a reason for the teacher. */
  open(onEvent: (event: PageEvent) => void): Promise<string>;
  /** Connect with the answer of OpenAI. Rejects with a reason for the teacher. */
  answer(sdp: string): Promise<void>;
  send(event: LiveEvent): void;
  /** false: no sound goes out. */
  hear(on: boolean): void;
  cameras?(): Promise<VideoSource[]>;
  /**
   * Send images by source id. Resolves when they go out, or when a newer sendVideo() or stopVideo() came.
   * Rejects with a reason for the teacher.
   */
  sendVideo(source: string): Promise<void>;
  /** Close the source, so that no image goes out. */
  stopVideo(): void;
  /** Close the microphone, the speaker and the video for good. The connection stays, so send() still works. */
  silence(): void;
  close(): void;
}

export interface LiveCallOptions extends RouterOptions {
  clock: Clock;
  log: Log;
  newPage: () => CallPage;
  /** 夥伴的聲音. Each 通話 reads it one time, when it starts. */
  voice: () => CallVoice;
}

export class LiveCalls implements CallPort {
  /** Every 通話 that can still cost money, also one that ends in the background. */
  private readonly open = new Set<LiveCall>();
  private quitting = false;

  constructor(private readonly options: LiveCallOptions) {}

  start(onEvent: (event: CallEvent) => void, setup?: CallSetup): Call {
    const call = new LiveCall(this.options, setup, onEvent, () => this.open.delete(call));
    this.open.add(call);
    if (this.quitting) queueMicrotask(() => call.stop());
    else call.connect();
    return call;
  }

  get active(): boolean {
    return this.open.size > 0;
  }

  /** The 夥伴 ends: end every 通話 and start no new one. Resolves when nothing can cost money any more. */
  async endAll(): Promise<void> {
    this.quitting = true;
    while (this.active)
      await Promise.all([...this.open].map((call) => {
        call.stop();
        return call.end();
      }));
  }
}

class LiveCall implements Call {
  private readonly page: CallPage;
  private readonly router: LiveRouter;
  private readonly voice: CallVoice;
  private readonly pressedAt: number;
  private readonly limit: unknown;
  /** Settles when the router answered the request that starts the 通話. It never rejects. */
  private starting: Promise<unknown> = Promise.resolve();
  private callId: string | null = null;
  private ending: Promise<void> | null = null;
  /** `connected` needs both: the open connection and the session of OpenAI. */
  private open = false;
  /** The connection does not work now, but it can recover. */
  private interrupted = false;
  private session: { at: number; expiresAt?: number } | null = null;
  private connected = false;
  /** When a monthly limit is reached, as the router said last. The router looks more often than the 夥伴 reports, so it ends the 通話 first. */
  private minutesEndAt = Infinity;
  /** When the request went out that gave minutesEndAt. */
  private minutesAskedAt = 0;
  private said = 0;

  constructor(
    private readonly options: LiveCallOptions,
    private readonly setup: CallSetup | undefined,
    private readonly onEvent: (event: CallEvent) => void,
    private readonly over: () => void,
  ) {
    const { clock, log, newPage } = options;
    // The 通話 belongs to the key that started it. So it also ends with that key, when the teacher changes the key in between.
    const key = options.apiKey();
    this.router = new LiveRouter({ ...options, apiKey: () => key }, log);
    this.voice = options.voice();
    this.page = newPage();
    this.pressedAt = clock.now();
    this.limit = clock.setTimeout(() => this.stop(TEXT.callTooSlow), CONNECT_LIMIT_MS);
  }

  connect(): void {
    this.run().catch((err: Error) => this.stop(err.message));
  }

  private async run() {
    // The model comes first: a wrong key or no network must not open the microphone.
    const model = await this.router.firstModel();
    if (this.ending) return;
    const offer = await this.page.open((event) => this.pageEvent(event));
    if (this.ending) return;
    // Nothing stops this request, and close() waits for it: the router starts the 通話 also when the 夥伴 hangs up the request.
    // When no answer comes at all, nobody has the id, and the router ends the 通話 after 45 seconds without a report.
    const sentAt = this.options.clock.now();
    const start = this.router.start(model, offer, this.voice, this.setup);
    this.starting = start.then(({ callId, secondsLeft }) => {
      this.callId = callId;
      this.minutesLeft(sentAt, secondsLeft);
    }, () => {});
    const { sdp } = await start;
    if (!this.ending) await this.page.answer(sdp);
  }

  private pageEvent(event: PageEvent) {
    if (event.type === "data") this.data(event.event, event.at);
    else if (event.type === "lost") this.stop(this.lostProblem());
    else if (event.type === "interrupted") this.interrupted = true;
    else if (event.type === "connected") {
      this.open = true;
      this.interrupted = false;
      this.maybeConnected();
    } else if (event.type === "videoLost") this.emit(event);
    else this.emit({ type: "sound", who: event.who, on: event.on, ...(this.session && { atMs: event.at - this.session.at }) });
  }

  /** An event of OpenAI. Its times count from the start of the session. */
  private data(event: LiveEvent, at: number) {
    const { type, delta: text, start_ms: startMs, end_ms: endMs, offset_ms: atMs } = event;
    if (type === "session.input_transcript.delta" || type === "session.output_transcript.delta") {
      if (typeof text !== "string" || typeof startMs !== "number" || typeof endMs !== "number") return;
      this.emit({ type: "words", who: type === "session.input_transcript.delta" ? "teacher" : "front", text, startMs, endMs });
    } else if (type === "session.delegation.created") {
      const id = (event.delegation as { id?: unknown } | undefined)?.id;
      if (typeof id === "string" && typeof atMs === "number") this.emit({ type: "delegation", id, atMs });
    } else if (type === "session.started") {
      const seconds = (event.session as { expires_at?: unknown } | undefined)?.expires_at;
      this.session ??= { at, ...(typeof seconds === "number" && { expiresAt: seconds * 1000 }) };
      this.maybeConnected();
    } else if (type === "session.closed") this.stop(this.lostProblem());
    else if (type === "error") this.options.log("live: OpenAI sent an error"); // Not its text: it can repeat what the 夥伴 sent.
  }

  private maybeConnected() {
    if (!this.open || !this.session || this.connected || this.ending) return;
    this.connected = true;
    const { clock, log } = this.options;
    clock.clearTimeout(this.limit);
    log(`live connected ${clock.now() - this.pressedAt}ms`);
    const { expiresAt } = this.session;
    this.emit({ type: "connected", ...(expiresAt !== undefined && { expiresAt }) });
  }

  private emit(event: CallEvent) {
    if (!this.ending) this.onEvent(event);
  }

  /** The 通話 ends without the 夥伴核心, so the 夥伴核心 must hear it. */
  stop(problem?: string): void {
    if (this.ending) return;
    void this.end();
    this.onEvent({ type: "ended", ...(problem !== undefined && { problem }) });
  }

  say(text: string, delegation?: string): void {
    if (this.ending || (!text && delegation === undefined)) return;
    const letters = [...text];
    let content = letters.length > SAY_LETTERS ? `${letters.slice(0, SAY_LETTERS).join("")}…` : text;
    // With an empty thinking, the 前台 says nothing about the 派工 (VC-329 經驗 9).
    let type = text ? "session.commentary.append" : "session.thinking.append";
    if (delegation === undefined) {
      // The documents show an example without a 派工 only for instructions, not for a commentary (VC-337).
      type = "session.instructions.append";
      content = `Say this to the teacher now, in your own words: ${content}`;
    }
    this.append(type, content, delegation);
  }

  /** OpenAI needs `delegation_id` in each of them. null means the whole 通話. */
  private append(type: string, content: string, delegation?: string) {
    this.page.send({ type, event_id: `say-${++this.said}`, delegation_id: delegation ?? null, content });
  }

  tell(text: string): void {
    if (!this.ending) this.append("session.instructions.append", text);
  }

  cameras() { return this.page.cameras?.() ?? Promise.resolve([]); }

  sendVideo({ id }: VideoSource): Promise<void> {
    return this.page.sendVideo(id);
  }

  stopVideo(): void {
    this.page.stopVideo();
  }

  setHearing(on: boolean): void {
    this.page.hear(on);
  }

  async report(): Promise<void> {
    if (!this.callId) throw new Error(TEXT.callNotOpened);
    // Without this, the router keeps a 通話 that only costs money (ADR 0011).
    if (this.interrupted) throw new Error(TEXT.callLost);
    const sentAt = this.options.clock.now();
    try {
      this.minutesLeft(sentAt, await this.router.heartbeat(this.callId));
    } catch (err) {
      if (err instanceof CallRefused && err.message === TEXT.callLost) throw new CallRefused(this.lostProblem());
      throw err;
    }
  }

  private minutesLeft(sentAt: number, seconds: number | undefined) {
    this.minutesAskedAt = sentAt;
    this.minutesEndAt = seconds === undefined ? Infinity : sentAt + seconds * 1000;
  }

  /** Why the other side ended the 通話: OpenAI and the router do not say it. */
  private lostProblem(): string {
    const now = this.options.clock.now();
    // After SILENCE_MS without a report, for example in a sleep, the router ended the 通話 for that reason.
    const heard = now - this.minutesAskedAt < SILENCE_MS;
    return heard && now >= this.minutesEndAt ? TEXT.callMinutesUsed : TEXT.callLost;
  }

  end(): Promise<void> {
    return (this.ending ??= this.close());
  }

  private async close() {
    const { clock, log } = this.options;
    clock.clearTimeout(this.limit);
    this.page.silence();
    await this.starting;
    if (this.callId && !(await this.closeAtRouter(this.callId))) {
      log("live close: the router did not take it, so OpenAI gets a session.close");
      this.page.send({ type: "session.close" });
      await this.sleep(DIRECT_CLOSE_MS);
    }
    this.page.close();
    log("live ended");
    this.over();
  }

  private async closeAtRouter(callId: string): Promise<boolean> {
    for (let i = 1; ; i++) {
      try {
        await this.router.close(callId);
        return true;
      } catch {
        if (i === CLOSE_TRIES) return false;
        await this.sleep(i * 1000);
      }
    }
  }

  private sleep = (ms: number) => new Promise<void>((done) => void this.options.clock.setTimeout(done, ms));
}

/** What endCallsBeforeQuit needs of the Electron `app`. */
export interface QuitApp {
  on(event: "before-quit", listener: (e: { preventDefault(): void }) => void): unknown;
  quit(): void;
}

/** 結束夥伴: first end the 通話, then the program. At `before-quit` the 通話頁 is still open; at `will-quit` it is gone. */
export function endCallsBeforeQuit(app: QuitApp, calls: LiveCalls): void {
  app.on("before-quit", (e) => {
    if (!calls.active) return;
    e.preventDefault();
    void calls.endAll().then(() => app.quit());
  });
}
