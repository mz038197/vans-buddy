// The 假通話: a test writes events with times, and the fake clock sends them.
// The shapes and the times come from the real 通話 of VC-329 (its comment 「給正式版用的經驗」). The sentences are made up.
// A clean 假通話 hid two bugs there, so start from MESSY or from the builders below, not from one tidy event.
import type { Call, CallBuddyPorts, CallEvent, CallPort, CallSetup, Clock, Dispatch, DispatchReader, DispatchWords, PageTurn, Slides, Speaker, StepJudge } from "../core/ports";
import type { AgreedStep, StepFacts, StepVerdict } from "../core/ports";
import { makeFakes } from "./fakes";

/** How the next 通話 goes. */
export interface CallPlan {
  /** From the start to `connected`. The real 通話 of VC-329 needed 1700 to 4200 (ADR 0011). null: it never connects. */
  connectMs?: number | null;
  /** What happens in it. */
  script?: TimedEvent[];
}
/** `at`: when the event arrives, in milliseconds after `connected`. A negative time is before it. */
export interface TimedEvent { at: number; event: CallEvent }

/** The fakes of fakes.ts plus the 假通話, for a test of the 新版. */
export function makeCallFakes({ call = {}, ...opts }: Parameters<typeof makeFakes>[0] & { call?: CallPlan } = {}) {
  const f = makeFakes(opts);
  const calls = new FakeCalls(f.clock, call);
  const reader = new FakeDispatchReader();
  const slides = new FakeSlides();
  const stepJudge = new FakeStepJudge();
  const ports: CallBuddyPorts = { ...f.ports, call: calls, dispatchReader: reader, slides, stepJudge };
  return { ...f, ports, calls, reader, slides, stepJudge };
}

/** A slide show runs and each step works, unless the test gives another answer. */
export class FakeSlides implements Slides {
  /** The steps that the 夥伴 asked for, oldest first. */
  readonly turns: PageTurn[] = [];
  answer: () => Promise<boolean> = async () => true;
  turn(to: PageTurn): Promise<boolean> {
    this.turns.push(to);
    return this.answer();
  }
}

/** The small model of the router. It makes a new 指令 of the words as they are, unless the test gives another answer. */
export class FakeDispatchReader implements DispatchReader {
  /** What the 夥伴 gave it, oldest first. */
  readonly got: DispatchWords[] = [];
  answer: (said: DispatchWords) => Promise<Dispatch> = async ({ words }) => ({ kind: "command", text: words });
  read(said: DispatchWords): Promise<Dispatch> {
    this.got.push(said);
    return this.answer(said);
  }
}

/** The small model that reads a step. Every step is safe, and no step is what the teacher agreed to, unless the test gives another answer. */
export class FakeStepJudge implements StepJudge {
  /** The steps that the 工具關卡 asked about, oldest first. */
  readonly got: StepFacts[] = [];
  /** The steps that it compared with a 同意. */
  readonly compared: { agreed: AgreedStep; step: StepFacts }[] = [];
  answer: (step: StepFacts) => Promise<StepVerdict> = async () => "safe";
  same: (agreed: AgreedStep, step: StepFacts) => Promise<number[]> = async () => [];
  judge(step: StepFacts): Promise<StepVerdict> {
    this.got.push(step);
    return this.answer(step);
  }
  covered(agreed: AgreedStep, step: StepFacts): Promise<number[]> {
    this.compared.push({ agreed, step });
    return this.same(agreed, step);
  }
}

export class FakeCalls implements CallPort {
  /** Every 通話 that the 夥伴 started, oldest first. */
  readonly started: FakeCall[] = [];
  /** `plan` is for each 通話 that starts from now on. A test can change it between two 通話. */
  constructor(private readonly clock: Clock, public plan: CallPlan) {}

  start(onEvent: (event: CallEvent) => void, setup: CallSetup = { instructions: "" }): Call {
    const call = new FakeCall(onEvent, setup);
    this.started.push(call);
    const { connectMs = 1700, script = [] } = this.plan;
    if (connectMs === null) return call;
    this.clock.setTimeout(() => call.emit({ type: "connected" }), connectMs);
    for (const { at, event } of script) this.clock.setTimeout(() => call.emit(event), Math.max(0, connectMs + at));
    return call;
  }
}

/** One 通話. It keeps what the 夥伴 asked. It still sends events after end(), as a slow network does. */
export class FakeCall implements Call {
  /** What the 夥伴 gave the 前台 to say. "" means: say nothing more about this 派工. */
  readonly said: { text: string; delegation?: string }[] = [];
  /** false: the 前台 does not hear the teacher now. */
  hearing = true;
  reports = 0;
  /** With a message, report() rejects. */
  failReport: string | null = null;
  endCalls = 0;
  /** `emit` sends one event now. A test can use it in place of a script. */
  constructor(readonly emit: (event: CallEvent) => void, readonly setup: CallSetup) {}

  say(text: string, delegation?: string): void {
    this.said.push({ text, ...(delegation === undefined ? {} : { delegation }) });
  }
  setHearing(on: boolean): void {
    this.hearing = on;
  }
  async report(): Promise<void> {
    this.reports++;
    if (this.failReport) throw new Error(this.failReport);
  }
  async end(): Promise<void> {
    this.endCalls++;
  }
}

// ---- builders for a script ----

const CHARACTER_MS = 150;
/** The 逐字稿 comes about this much after the words. */
const WORDS_LATE_MS = 1000;

/**
 * The teacher says one sentence, in the given pieces. `blanks`: a piece with only a space before and after it, as in the
 * real 逐字稿. `lateMs`: from the end of a piece to its arrival.
 */
export function teacherSays(startMs: number, pieces: string[], { blanks = true, lateMs = WORDS_LATE_MS } = {}): TimedEvent[] {
  const out: TimedEvent[] = [];
  const piece = (text: string, start: number, end: number) =>
    out.push({ at: end + lateMs, event: { type: "words", who: "teacher", text, startMs: start, endMs: end } });
  if (blanks) piece(" ", startMs - 100, startMs);
  let t = startMs;
  for (const text of pieces) {
    const end = t + text.length * CHARACTER_MS;
    piece(text, t, end);
    t = end;
  }
  // The last blank ends after the voice, so the end of the last event is not the end of the sentence.
  if (blanks) piece(" ", t, t + 400);
  return [...sound("teacher", startMs, t), ...out];
}

/** The 前台 says one sentence. Its words come when its voice starts. */
export function frontSays(startMs: number, text: string): TimedEvent[] {
  const endMs = startMs + text.length * CHARACTER_MS;
  return [...sound("front", startMs, endMs), { at: startMs, event: { type: "words", who: "front", text, startMs, endMs } }];
}

/**
 * Like frontSays, but the microphone hears the speaker: `afterMs` after the voice of the 前台 ends, the same words come
 * as words of the teacher. VC-329 saw 200 to 400.
 */
export function frontSaysWithEcho(startMs: number, text: string, afterMs = 300): TimedEvent[] {
  const endMs = startMs + text.length * CHARACTER_MS;
  return [
    ...frontSays(startMs, text),
    ...sound("teacher", startMs, endMs),
    { at: endMs + afterMs, event: { type: "words", who: "teacher", text, startMs, endMs } },
  ];
}

/** The 前台 gives a 派工. It has no words, only an id. */
export function delegation(at: number, id = `work-${at}`): TimedEvent[] {
  return [{ at, event: { type: "delegation", id, atMs: at } }];
}

export function sound(who: Speaker, from: number, to: number): TimedEvent[] {
  return [
    { at: from, event: { type: "sound", who, on: true } },
    { at: to, event: { type: "sound", who, on: false } },
  ];
}

/**
 * The same script on another network: each event after `connected` arrives up to `byMs` later, so near events change places.
 * The times inside the events stay. The same seed always gives the same order.
 */
export function inAnyOrder(script: TimedEvent[], seed: number, byMs = 800): TimedEvent[] {
  let n = seed;
  const random = () => (n = (n * 1103515245 + 12345) % 2147483648) / 2147483648;
  return script.map((e) => (e.at < 0 ? e : { ...e, at: e.at + Math.round(random() * byMs) }));
}

/** One script for each shape that a real 通話 had, or that the spec asks for. */
export const MESSY = {
  blanksAndPieces: [...teacherSays(500, ["夥伴，幫我", "打開", "水果簡報"]), ...delegation(3400)],
  noPunctuation: [...teacherSays(500, ["夥伴停"]), ...delegation(2600)],
  halfWidthComma: [...teacherSays(500, ["夥伴", ",停"]), ...delegation(2600)],
  fullStopFirst: [...teacherSays(500, ["。夥伴", "停"]), ...delegation(2600)],
  lateWords: [...teacherSays(500, ["夥伴，把音量", "調小"], { lateMs: 2500 }), ...delegation(2400)],
  noWords: [...sound("teacher", 500, 1700), ...delegation(2500)],
  twoDelegations: [...teacherSays(500, ["夥伴，把", "燈箱關掉"]), ...delegation(2800), ...delegation(3300)],
  echo: frontSaysWithEcho(1000, "好。"),
  noiseBeforeConnected: sound("teacher", -900, -200),
  okThenResult: [...teacherSays(300, ["夥伴，畫一個", "三角形"]), ...delegation(2700), ...frontSays(3300, "好。"), ...frontSays(5200, "三角形畫好了。")],
} satisfies Record<string, TimedEvent[]>;
