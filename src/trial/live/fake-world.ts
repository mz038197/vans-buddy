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

/** What is in a lecture file of the rehearsal. */
export interface FakeLecture { seconds: number; cues: { text: string; end: number }[] }
export interface WorldFaults extends FrontFaults {
  /** The call page never connects. */
  noConnection?: boolean;
  /** The connection breaks after this time. */
  breakAfterMs?: number;
  /** The speaker comes back into the microphone for so many milliseconds, each time that the 前台 speaks. */
  echoMs?: number;
  /** The microphone has a sound from before the connection until so long after it. */
  noiseMs?: number;
  /** Vans reads this fast. */
  readMs?: number;
  /** In place of the fake 前台: what happens after a sentence comes on the screen. `n`: how often it was shown before. */
  replay?: (text: string, n: number) => Replay;
}
/** The times are milliseconds after the sentence came on the screen. `at`: when the words or the 派工 arrived. */
export interface Replay {
  teacher: { sounds: [number, number][]; words: { text: string; start: number; end: number; at: number }[] };
  work: number[];
  front: { sounds: [number, number][]; words: { text: string; at: number }[] };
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
  private connectedAt = 0;
  private gone = false;
  private video = false;
  private source: string | null = null;
  private readonly shown = new Map<string, number>();
  constructor(private readonly world: FakeWorld) {
    this.front = new FakeFront(world.clock, { event: (event) => this.emit({ type: "data", event, at: this.now }), sound: (ms) => this.frontSpeaks(ms) }, world.faults);
  }
  private frontSpeaks(ms: number): void {
    this.sound("front", ms);
    // As on 2026-12-20: the echo came at the end of the sound of the 前台.
    if (this.world.faults.echoMs) this.world.clock.setTimeout(() => this.sound("teacher", this.world.faults.echoMs!), ms + 60);
  }
  private get now(): number {
    return this.world.clock.now();
  }
  private emit(e: PageEvent): void {
    if (!this.closed && !this.gone) this.on(e);
  }
  private sound(who: "teacher" | "front", ms: number): void {
    this.emit({ type: "sound", who, on: true, at: this.now });
    this.world.clock.setTimeout(() => this.emit({ type: "sound", who, on: false, at: this.now }), ms);
  }

  async open(o: { microphone: boolean; video: boolean }, on: (e: PageEvent) => void): Promise<string> {
    this.on = on;
    this.video = o.video;
    if (this.world.faults.noiseMs) setImmediate(() => this.sound("teacher", 900 + this.world.faults.noiseMs!));
    return this.world.offer(this, o.video);
  }
  async answer(): Promise<void> {
    if (this.world.faults.noConnection) return;
    this.world.clock.setTimeout(() => {
      this.emit({ type: "connected", at: this.now });
      this.connectedAt = this.now;
      this.front.start(this.world.history);
    }, 900);
    if (this.world.faults.breakAfterMs) this.world.clock.setTimeout(() => this.emit({ type: "lost", why: "failed", at: this.now }), this.world.faults.breakAfterMs);
  }
  send(event: Parameters<CallPage["send"]>[0]): void {
    if (!this.gone && !this.world.faults.replay) this.front.got(event);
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
    const { replay, readMs = 600 } = this.world.faults;
    const shown = this.shown.get(text) ?? 0;
    this.shown.set(text, shown + 1);
    if (replay) return this.replay(replay(text, shown));
    this.world.clock.setTimeout(() => {
      const ms = 500 + text.length * 150;
      this.sound("teacher", ms);
      this.world.clock.setTimeout(() => this.front.hear(text, ms), ms);
    }, readMs);
  }
  private replay(r: Replay): void {
    const from = this.now;
    const ms = from - this.connectedAt;
    const at = (t: number, e: () => PageEvent) => this.world.clock.setTimeout(() => this.emit(e()), t);
    for (const who of ["teacher", "front"] as const)
      for (const [on, off] of r[who].sounds) {
        at(on, () => ({ type: "sound", who, on: true, at: this.now }));
        at(off, () => ({ type: "sound", who, on: false, at: this.now }));
      }
    for (const w of r.teacher.words) at(w.at, () => ({ type: "data", event: { type: "session.input_transcript.delta", delta: w.text, start_ms: ms + w.start, end_ms: ms + w.end }, at: this.now }));
    for (const w of r.front.words) at(w.at, () => ({ type: "data", event: { type: "session.output_transcript.delta", delta: w.text, start_ms: ms + w.at, end_ms: ms + w.at }, at: this.now }));
    for (const t of r.work) at(t, () => ({ type: "data", event: { type: "session.delegation.created", delegation: { id: `dlg_${from}_${t}`, target: "client" } }, at: this.now }));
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
