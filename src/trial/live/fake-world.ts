// All phase 2 parts as fakes in one place, with a clock that jumps. A lecture of 10 minutes takes less than a second.
import type { Clock } from "../../core/ports";
import type { CallPage, Clip, PageEvent } from "./call";
import { FakeFront, type FrontFaults } from "./fake-front";
import { FakeRouter } from "./fake-router";
import type { StartRequest } from "./router";

/** When nothing else runs, it goes to the next timer. */
export class SimClock implements Clock {
  private time = Date.UTC(2026, 11, 19, 12);
  private timers: { at: number; fn: () => void }[] = [];
  private running = false;
  now = () => this.time;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const t = { at: this.time + Math.max(0, ms), fn };
    this.timers.push(t);
    this.run();
    return t;
  };
  clearTimeout = (t: unknown): void => {
    this.timers = this.timers.filter((x) => x !== t);
  };
  private run(): void {
    if (this.running) return;
    this.running = true;
    const step = () => {
      const next = this.timers.reduce<{ at: number; fn: () => void } | null>((a, b) => (!a || b.at < a.at ? b : a), null);
      if (!next) return void (this.running = false);
      this.clearTimeout(next);
      this.time = Math.max(this.time, next.at);
      next.fn();
      setImmediate(step);
    };
    setImmediate(step);
  }
}

export interface FakeLecture { seconds: number; cues: { text: string; end: number }[] }
/** A sound file of the rehearsal: the words, or a lecture. */
export interface WorldFaults extends FrontFaults {
  /** The call page never connects. */
  noConnection?: boolean;
  /** The connection breaks after this time. */
  breakAfterMs?: number;
}

export class FakeWorld {
  readonly clock = new SimClock();
  readonly router: FakeRouter;
  readonly lectures = new Map<string, FakeLecture>();
  readonly pages: FakePage[] = [];
  private readonly byOffer = new Map<string, FakePage>();
  faults: WorldFaults = {};
  constructor() {
    this.router = new FakeRouter(this.clock, {
      answer: async (sdp, call) => {
        const page = this.byOffer.get(sdp)!;
        page.callId = call;
        return "answer";
      },
      ended: (call) => this.pages.find((p) => p.callId === call)?.ended(),
    });
  }
  newPage = (): FakePage => {
    const page = new FakePage(this);
    this.pages.push(page);
    return page;
  };
  offer(page: FakePage, video: boolean): string {
    const sdp = `m=audio ${this.pages.length}${video ? " m=video" : ""}`;
    this.byOffer.set(sdp, page);
    return sdp;
  }
  /** What the request of this call had in `input`. The scripts give it to the router, so the test must look there. */
  history: StartRequest["input"] = [];
}

export class FakePage implements CallPage {
  callId = "";
  closed = false;
  private on: (e: PageEvent) => void = () => {};
  private front: FakeFront;
  private deaf = false;
  private gone = false;
  private video = false;
  private source: string | null = null;
  private sounds = 0;
  constructor(private readonly world: FakeWorld) {
    this.front = new FakeFront(world.clock, { event: (event) => this.emit({ type: "data", event, at: this.now }), sound: (ms) => this.sound("front", ms) }, world.faults);
  }
  private get now(): number {
    return this.world.clock.now();
  }
  private emit(e: PageEvent): void {
    if (!this.closed && !this.gone) this.on(e);
  }
  private sound(who: "teacher" | "front", ms: number): void {
    const n = ++this.sounds;
    this.emit({ type: "sound", who, on: true, at: this.now });
    this.world.clock.setTimeout(() => n <= this.sounds && this.emit({ type: "sound", who, on: false, at: this.now }), ms);
  }

  async open(o: { microphone: boolean; video: boolean }, on: (e: PageEvent) => void): Promise<string> {
    this.on = on;
    this.video = o.video;
    return this.world.offer(this, o.video);
  }
  async answer(): Promise<void> {
    if (this.world.faults.noConnection) return;
    this.world.clock.setTimeout(() => {
      this.emit({ type: "connected", at: this.now });
      this.front.start(this.world.history);
    }, 900);
    if (this.world.faults.breakAfterMs) this.world.clock.setTimeout(() => this.emit({ type: "lost", why: "failed", at: this.now }), this.world.faults.breakAfterMs);
  }
  send(event: Parameters<CallPage["send"]>[0]): void {
    if (!this.gone) this.front.got(event);
  }
  play(clip: Clip): void {
    const lecture = this.world.lectures.get(clip.file);
    const ms = lecture ? lecture.seconds * 1000 : 400 + clip.text.length * 180;
    this.emit({ type: "clip", on: true, at: this.now });
    this.sound("teacher", ms);
    if (lecture) this.front.lecture(lecture.cues);
    this.world.clock.setTimeout(() => {
      this.emit({ type: "clip", on: false, at: this.now });
      if (!lecture && !this.deaf) this.front.hear(clip.text);
    }, ms);
  }
  /** Vans reads a sentence into the microphone. */
  speak(text: string): void {
    this.world.clock.setTimeout(() => {
      const ms = 500 + text.length * 150;
      this.sound("teacher", ms);
      this.world.clock.setTimeout(() => this.front.hear(text), ms);
    }, 600);
  }
  hear(on: boolean): void {
    this.deaf = !on;
  }
  show(picture: Parameters<CallPage["show"]>[0]): void {
    if (!this.video) return;
    this.front.see(picture);
    const source = picture?.source ?? null;
    if (source === this.source) return;
    this.source = source;
    this.world.clock.setTimeout(() => this.emit({ type: "video", source, at: this.now }), 100);
  }
  async offline(on: boolean): Promise<void> {
    this.gone = on;
  }
  crash(): void {
    this.gone = true;
  }
  ended(): void {
    this.emit({ type: "data", event: { type: "session.closed", reason: "client_requested" }, at: this.now });
  }
  close(): void {
    this.closed = true;
  }
}
