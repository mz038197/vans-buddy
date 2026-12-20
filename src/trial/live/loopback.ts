// A rehearsal with the real call page: two hidden windows on this computer talk to each other over WebRTC, through a
// local router. No microphone, no speaker, no camera, no picture of the screen, and no network outside this computer.
import { FakeFront, type FrontFaults } from "./fake-front";
import { FakeRouter } from "./fake-router";
import type { Clip, PageEvent, PageOptions, ServerEvent } from "./call";
import { HiddenPage, WindowCallPage } from "./page";
import { fakeVoice, writeWav } from "./lecture-mix";
import type { Picture } from "./words";
import { mkdirSync } from "node:fs";
import path from "node:path";

export const realClock = { now: () => Date.now(), setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms), clearTimeout: (t: unknown) => clearTimeout(t as NodeJS.Timeout) };
export interface Seen { frames: number; width: number; codec: string | null; middle: number[] | null }
type PartnerEvent = { type: "open"; at: number } | { type: "got"; event: ServerEvent; at: number } | { type: "heard"; on: boolean; at: number };

/** The noise goes on for some time after the connection. The echo is as short as the one of 2026-12-20. */
export function roomSounds(folder: string): { noise: string; echo: string } {
  mkdirSync(folder, { recursive: true });
  const file = (name: string, seconds: number) => {
    const to = path.join(folder, `${name}.wav`);
    writeWav(to, fakeVoice(seconds));
    return to;
  };
  return { noise: file("noise", 2), echo: file("echo", 0.12) };
}

export class LoopbackWorld {
  readonly router: FakeRouter;
  readonly pages: LoopbackPage[] = [];
  /** Files that are a lecture, with the sentences in it. */
  readonly lectures = new Map<string, { cues: { text: string; end: number }[] }>();
  faults: FrontFaults = {};
  /** Two sound files: what the microphone has before the call connects, and the speaker that comes back into it. */
  room: { noise: string; echo: string } | null = null;
  constructor() {
    this.router = new FakeRouter(realClock, {
      answer: (sdp, call) => this.pages.find((p) => p.offer === sdp)!.partnerAnswers(sdp, call),
      ended: (call) => this.pages.find((p) => p.callId === call)?.ended(),
    });
  }
  newPage = (): LoopbackPage => {
    const page = new LoopbackPage(this);
    this.pages.push(page);
    return page;
  };
}

export class LoopbackPage extends WindowCallPage {
  callId = "";
  offer = "";
  readonly partner = new HiddenPage<PartnerEvent>("live-partner.html", true);
  private readonly front: FakeFront;
  private clip: Clip | null = null;
  private heardAt = 0;
  private clipAt = 0;
  private picture: Picture | null = null;
  /** Who made each clip, in the order of play. A new clip cuts off the one before it, so the start of one can come before the end of the other. */
  private readonly starts: ("room" | "teacher")[] = [];
  private readonly ends: ("room" | "teacher")[] = [];
  constructor(private readonly world: LoopbackWorld) {
    super(false);
    this.front = new FakeFront(realClock, { event: (e) => this.tellPartner("send", e), sound: (ms) => this.tellPartner("sound", ms) }, world.faults);
    this.partner.on((e) => {
      if (e.type === "open") this.front.start([]);
      if (e.type === "got") this.front.got(e.event);
      if (e.type === "heard" && e.on) {
        this.heardAt = e.at;
        const lecture = this.clip && world.lectures.get(this.clip.file);
        if (lecture) {
          this.front.lecture(lecture.cues);
          this.clip = null;
        }
      }
    });
  }
  private tellPartner(name: string, arg: unknown): void {
    void this.partner.do(name, arg).catch(() => {});
  }
  override async open(o: PageOptions, on: (e: PageEvent) => void): Promise<string> {
    const { room } = this.world;
    this.offer = await super.open(o, (e) => {
      // Nobody says the sounds of the room.
      if (e.type === "clip" && (e.on ? this.starts : this.ends).shift() === "room") return;
      if (room && e.type === "sound" && e.who === "front" && !e.on) this.hearRoom(room.echo);
      if (e.type === "clip" && e.on) this.clipAt = e.at;
      // The fake 前台 hears a sentence only when its sound really arrived at the other window.
      if (e.type === "clip" && !e.on) setTimeout(() => this.clip && this.heardAt >= this.clipAt && this.front.hear(this.clip.text, e.at - this.clipAt), 250);
      if (e.type === "video") this.front.see(e.source ? this.picture : null);
      on(e);
    });
    if (room) this.hearRoom(room.noise);
    return this.offer;
  }
  private hearRoom(file: string): void {
    this.playAs("room", { text: "", file });
  }
  private playAs(who: "room" | "teacher", clip: Clip): void {
    this.starts.push(who);
    this.ends.push(who);
    super.play(clip);
  }
  partnerAnswers(sdp: string, call: string): Promise<string> {
    this.callId = call;
    return this.partner.do<string>("answer", sdp);
  }
  /** What the 前台 must remember from an earlier call. */
  remember(input: { content: { text: string }[] }[]): void {
    const start = this.front.start.bind(this.front);
    this.front.start = () => start(input);
  }
  override play(clip: Clip): void {
    this.clip = clip;
    this.playAs("teacher", clip);
  }
  override show(picture: Picture | null): void {
    const same = picture?.source === this.picture?.source;
    this.picture = picture;
    if (same) this.front.see(picture);
    super.show(picture);
  }
  seen = () => this.partner.do<Seen>("seen");
  ended(): void {
    this.tellPartner("send", { type: "session.closed", reason: "client_requested" });
  }
  override close(): void {
    super.close();
    this.partner.close();
  }
}
