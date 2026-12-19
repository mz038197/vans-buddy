// One 通話: start it through the router, report every 15 seconds, and end it in every case. No words and no screens here.
import type { Clock } from "../../core/ports";
import type { Money } from "./money";
import type { ItemId } from "./plan";
import { VIDEO_RATE } from "./plan";
import { LIVE_MODEL, LiveError, type LiveRouter, type StartRequest } from "./router";
import { Talk } from "./talk";
import type { Picture } from "./words";

/** A sound file that goes straight into the call. It does not come out of the speaker. */
export interface Clip { /** What it says. The fake 前台 of the rehearsal needs it. */ text: string; file: string }

export type PageEvent =
  | { type: "connected"; at: number }
  | { type: "lost"; why: string; at: number }
  | { type: "data"; event: ServerEvent; at: number }
  | { type: "sound"; who: "teacher" | "front"; on: boolean; at: number }
  | { type: "clip"; on: boolean; at: number }
  /** The first picture of this source left the computer, or the pictures stopped. */
  | { type: "video"; source: Picture["source"] | null; at: number };
export interface ServerEvent { type: string; [field: string]: unknown }

export interface PageOptions { microphone: boolean; video: boolean; /** offline() can be used. */ network?: boolean }
/** The hidden window with the WebRTC connection. One for each call. */
export interface CallPage {
  /** Free: it makes the offer. `microphone`: the microphone of Vans, and the 前台 comes out of the speaker. */
  open(o: PageOptions, on: (e: PageEvent) => void): Promise<string>;
  answer(sdp: string): Promise<void>;
  send(event: ServerEvent): void;
  play(clip: Clip): void;
  /** false: the 前台 does not hear the teacher (聽寫). */
  hear(on: boolean): void;
  show(picture: Picture | null): void;
  /** Drop every packet, as when the network is gone. */
  offline(on: boolean): Promise<void>;
  /** End the process of the window, as when the 夥伴 crashes. */
  crash(): void;
  close(): void;
}

/** Ends a call when this program is gone. See guard.ts. */
export interface Guard { arm(callId: string): void; disarm(callId: string): void }

export interface CallParts { page: CallPage; router: LiveRouter; money: Money; clock: Clock; guard: Guard; model: string }
export interface CallOptions {
  item: ItemId;
  /** The call ends then, whatever happens. */
  seconds: number;
  video: boolean;
  microphone?: boolean;
  voice: string;
  instructions: string;
  input?: StartRequest["input"];
  /** 連續 20 秒沒有說話就自動掛斷 (ADR 0009). */
  idle?: boolean;
  /** Trial L cuts the connection. */
  network?: boolean;
}

/** `asked`: the program or Vans ended it. `time`: the limit of this call. `money`: the limit of all trials. */
export type EndReason = "asked" | "time" | "money" | "idle" | "lost" | "no-router" | "router-ended" | "router-refused" | "no-connection" | `openai-${string}`;

const HEARTBEAT_MS = 15_000;
/** The same as in the router: after this time without a report, the 夥伴 ends the call itself. */
const NO_ROUTER_MS = 45_000;
const CONNECT_LIMIT_MS = 10_000;
const IDLE_MS = 20_000;
const TICK_MS = 500;
const CLOSE_TRIES = 3;

export class LiveCall {
  readonly talk = new Talk();
  /** Words for the result: what went wrong on the way. */
  readonly notes: string[] = [];
  callId = "";
  startedAt = 0;
  /** From the request to the first moment when both sides can talk. null: it never connected. */
  connectSeconds: number | null = null;
  /** `expires_at` of OpenAI minus the start, in seconds. */
  lifeSeconds: number | null = null;
  endedAt: number | null = null;
  reason: EndReason | null = null;
  /** What the router counted for this call, in 換算分鐘. */
  minutes = 0;
  /** The first picture of each source, and the stops. */
  readonly video: { source: Picture["source"] | null; at: number }[] = [];
  clipOn = false;
  private lastReport = 0;
  private lastActivity = 0;
  private timers = new Set<unknown>();
  private ending: Promise<void> | null = null;
  private connected = false;
  private started = false;
  private alone = false;
  private estimated = false;
  private readonly endListeners: (() => void)[] = [];

  constructor(private readonly parts: CallParts, private readonly o: CallOptions) {}

  private get now(): number {
    return this.parts.clock.now();
  }
  private every(ms: number, fn: () => void): void {
    const again = () => {
      const t = this.parts.clock.setTimeout(() => {
        this.timers.delete(t);
        if (this.reason) return;
        fn();
        again();
      }, ms);
      this.timers.add(t);
    };
    again();
  }
  sleep = (ms: number) => new Promise<void>((r) => this.parts.clock.setTimeout(r, ms));
  get over(): boolean {
    return this.reason !== null;
  }

  /** Waits until `test` gives something, or the time is over, or the call is over (null). */
  async until<T>(test: () => T | null | undefined | false, ms: number): Promise<T | null> {
    const limit = this.now + ms;
    for (;;) {
      const got = test();
      if (got) return got;
      if (this.over || this.now >= limit) return null;
      await this.sleep(50);
    }
  }

  /** Resolves when both sides can talk, or when the call is over. It fails with a LiveError when nothing started. */
  async start(): Promise<void> {
    const { page, router, money, clock, guard } = this.parts;
    let sdp;
    try {
      sdp = await page.open({ microphone: this.o.microphone ?? false, video: this.o.video, network: this.o.network }, (e) => this.took(e));
    } catch (err) {
      page.close();
      this.finish("no-connection");
      throw err;
    }
    if (this.ending) {
      // Stopped before the request: nothing started, so nothing costs money.
      page.close();
      return this.finish("asked");
    }
    const asked = (this.startedAt = this.now);
    const rate = this.o.video ? VIDEO_RATE : 1;
    let reply;
    try {
      reply = await router.start(this.parts.model, { sdp, instructions: this.o.instructions, voice: this.o.voice, input: this.o.input ?? [] });
    } catch (err) {
      page.close();
      // Nobody knows if the router started a call before the network broke. Without reports it ends after 45 seconds.
      if (err instanceof LiveError && err.problem === "network") {
        money.opened({ callId: `unknown-${asked}`, item: this.o.item, rate, startedAt: asked, limit: this.o.seconds });
        money.closed(`unknown-${asked}`, null, this.now);
      }
      this.finish("no-connection");
      throw err;
    }
    this.callId = reply.call_id;
    money.opened({ callId: this.callId, item: this.o.item, rate, startedAt: asked, limit: this.o.seconds });
    guard.arm(this.callId);
    this.lastReport = this.lastActivity = this.now;
    // The limit is from the request, because OpenAI counts from the start of the session.
    const limit = clock.setTimeout(() => void this.end("time"), Math.max(0, this.o.seconds * 1000 - (this.now - asked)));
    this.timers.add(limit);
    this.every(TICK_MS, () => this.tick());
    this.every(HEARTBEAT_MS, () => void this.report());
    if (this.ending) return this.ending;
    if (!reply.model.endsWith(LIVE_MODEL.split("@")[1])) {
      await this.end("asked");
      throw new LiveError("model", reply.model);
    }
    try {
      await page.answer(reply.sdp);
    } catch (err) {
      this.notes.push(`接不上 OpenAI：${(err as Error).message}`);
      return this.end("no-connection");
    }
    await this.until(() => this.connected && this.started, CONNECT_LIMIT_MS);
    if (this.over) return this.ending ?? undefined;
    if (!this.connected || !this.started) return this.end("no-connection");
    this.connectSeconds = (this.now - asked) / 1000;
  }

  private took(e: PageEvent): void {
    if (e.type === "sound") {
      this.talk.sound(e.who, e.on, e.at);
      if (e.who === "front") this.lastActivity = e.at;
    } else if (e.type === "connected") this.connected = true;
    else if (e.type === "clip") this.clipOn = e.on;
    else if (e.type === "video") this.video.push({ source: e.source, at: e.at });
    else if (e.type === "lost") {
      if (this.alone || this.over) return;
      this.notes.push(`連線中斷：${e.why}`);
      void this.end("lost");
    } else this.data(e.event, e.at);
  }

  private data(event: ServerEvent, at: number): void {
    this.talk.data(event, at);
    if (event.type === "session.started") {
      this.started = true;
      const expires = (event.session as { expires_at?: number } | undefined)?.expires_at;
      if (typeof expires === "number") this.lifeSeconds = Math.round(expires - this.startedAt / 1000);
    } else if (event.type === "session.closed") {
      if (this.over || this.alone) return;
      void this.end(`openai-${String(event.reason)}`);
    } else if (event.type === "error") {
      const e = event.error as { code?: string; type?: string } | undefined;
      this.notes.push(`OpenAI 回報錯誤：${e?.code ?? e?.type ?? "沒有說原因"}`);
    } else if (event.type === "session.delegation.created") this.lastActivity = at;
  }

  private tick(): void {
    if (this.parts.money.atLimit(this.now)) return void this.end("money");
    if (this.o.idle && !this.alone && this.now - this.lastActivity >= IDLE_MS && this.talk.quiet("front", this.now, 0)) void this.end("idle");
  }

  private async report(): Promise<void> {
    if (this.alone || this.over) return;
    const asked = this.now;
    try {
      await this.parts.router.heartbeat(this.callId);
      this.lastReport = asked;
    } catch (err) {
      const problem = err instanceof LiveError ? err.problem : "other";
      if (this.alone) return;
      if (problem === "ended") return void this.end("router-ended");
      // The router was reachable and said no, for example because the minutes of the month are used.
      if (problem !== "network" && problem !== "other") {
        this.notes.push(`router 結束通話：${(err as LiveError).detail}`);
        return void this.end("router-refused");
      }
      if (this.now - this.lastReport >= NO_ROUTER_MS) void this.end("no-router");
    }
  }

  /** Ask the router now, without a wait for the next 15 seconds. */
  reportNow = () => this.report();

  /** Trial L: from now on nobody looks after this call. Only its time limit stays. */
  leaveAlone(): void {
    this.alone = true;
  }
  comeBack(): void {
    this.alone = false;
  }

  get page(): CallPage {
    return this.parts.page;
  }
  send(event: ServerEvent): void {
    if (!this.over) this.parts.page.send(event);
  }

  /** Runs when the call ends, also when it ends by itself. */
  onEnd(fn: () => void): void {
    this.endListeners.push(fn);
  }

  private finish(reason: EndReason): void {
    this.reason = reason;
    this.endedAt = this.now;
    for (const t of this.timers) this.parts.clock.clearTimeout(t);
    this.timers.clear();
    for (const fn of this.endListeners) fn();
  }

  /** End the call. It is safe to call it two times, and before the call has started. */
  end(reason: EndReason): Promise<void> {
    return (this.ending ??= this.close(reason));
  }

  private async close(reason: EndReason): Promise<void> {
    if (this.over) return;
    if (!this.callId) {
      // The request is on its way. start() sees `ending` when the reply comes.
      await this.until(() => this.callId, 60_000);
      if (!this.callId) return;
    }
    this.finish(reason);
    const { page, router, money, clock, guard } = this.parts;
    // No sound and no picture goes out now, but the connection stays until OpenAI has ended the session.
    page.hear(false);
    page.show(null);
    let closed = false;
    for (let i = 1; i <= CLOSE_TRIES && !closed; i++) {
      try {
        await router.close(this.callId);
        closed = true;
      } catch {
        if (i < CLOSE_TRIES) await this.sleep(i * 1000);
      }
    }
    if (closed) guard.disarm(this.callId);
    else {
      this.notes.push("router 沒有回答結束的要求，所以直接請 OpenAI 結束。router 在 45 秒內也會自己結束它");
      page.send({ type: "session.close" });
      await this.sleep(1500);
    }
    page.close();
    const usage = closed ? await router.usage().catch(() => null) : null;
    this.minutes = money.closed(this.callId, usage, clock.now());
    this.estimated = !usage;
  }

  /** The router did not answer at the end of this call. Ask it again, and use its number in place of the estimate. */
  async settle(): Promise<void> {
    await this.ending;
    if (!this.estimated || !this.callId) return;
    const { router, money, guard } = this.parts;
    try {
      await router.close(this.callId);
      guard.disarm(this.callId);
      this.minutes = money.correct(this.o.item, this.minutes, await router.usage(), this.now);
      this.estimated = false;
    } catch {
      // The estimate stays. It is too high, not too low.
    }
  }
}
