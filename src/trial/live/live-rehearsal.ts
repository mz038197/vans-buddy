// Phase 2 and trial D with fakes: a fake Vans, router, 前台 and recordings. The tests and the screenshots use it.
// Nothing here opens a window, a microphone or a connection.
import { CUES, LECTURE_SECONDS } from "../lecture";
import type { TrialResult } from "../result";
import type { Screen } from "../screens";
import { FAKE_KEY, FakeRouter } from "./fake-router";
import { FakeWorld, type WorldFaults } from "./fake-world";
import { LiveFlow, type LivePorts, type Mix, type Studio } from "./live-flow";
import { Money, newState, type LiveState } from "./money";
import { ITEMS, itemMinutes, RETEST_MINUTES, type ItemId } from "./plan";
import type { StartRequest } from "./router";
import { waitsOf, type SentenceResult, type TalkData } from "./scripts";
import { SENTENCES } from "./words";

export interface LiveRehearsal {
  /** What the file has after each change. */
  stored?(state: LiveState): void;
  /** What Vans clicks on a screen. undefined: the blue button, or the first one that is not 「停止」. */
  click?: (screen: Screen, times: number) => string | undefined;
  /** What Vans pastes as the key, one after the other. The last one repeats. */
  keys?: string[];
  envKey?: string;
  faults?: WorldFaults;
  /** What the router says in place of an answer, one for each check or start. */
  problems?: ReturnType<(typeof FakeRouter.missing)["shelf"]>[];
  state?: LiveState;
  /** The state file cannot be read. */
  broken?: boolean;
  saved?: boolean;
  /** Vans says nothing into the microphone for this many tries. */
  silent?: number;
  /** Vans leaves these sentences out, one time each. */
  skips?: number[];
  studio?: Partial<Studio>;
  microphones?: string[][];
  /** The answers of the check for a voice, one after the other. The last one repeats. */
  voices?: boolean[];
  /** Vans does not press Restart. */
  noRestart?: boolean;
  before?: (world: FakeWorld) => void;
}

const SPOTS = CUES.map((text, i) => ({ text, start: 45 + i * 55, end: 47 + i * 55 }));
export const FAKE_MIX: Mix = { listen: "listen.wav", listenSeconds: 650, second: "second.wav", spots: SPOTS, note: "10 句的音量和講課差不多" };

/** Everything up to this item is done and good. */
export function doneBefore(id: ItemId): LiveState {
  const state = newState();
  state.month = "2026-12";
  for (const i of ITEMS.slice(0, ITEMS.findIndex((x) => x.id === id))) {
    state.items[i.id] = { minutes: itemMinutes(i), pass: true, tried: true, parts: i.id === "D" ? { lecture: { good: true, data: { lecture: "lecture.wav", cues: CUES.map((_, n) => `cue-${n}.wav`), mix: FAKE_MIX, mine: true } } } : {} };
    state.routerMinutes += itemMinutes(i);
  }
  return state;
}

/** After the first reading: 14 sentences are right, one is wrong, and nothing came for five. The waits are made up. */
export function retestState(): LiveState {
  const state = doneBefore("E");
  const lines = SENTENCES[0].map((s, i): SentenceResult =>
    [2, 5, 7, 9, 19].includes(i) ? { say: s.say, heard: "", did: "", ok: null, slip: true, missed: "unheard" } : { say: s.say, heard: s.say, did: s.say, ok: i !== 12, slip: false, wait: 1.5 });
  const data: TalkData = { connectSeconds: 1.4, lifeSeconds: 7200, reason: "asked", minutes: 3.1, notes: [], voice: "bailin", lines, waits: waitsOf(lines), score: 4 };
  state.items.E = { minutes: 3.1, pass: null, tried: false, parts: { "1": { good: false, data } } };
  state.routerMinutes += 3.1;
  state.retest = { from: 3.1, minutes: RETEST_MINUTES, total: new Money({ load: () => state, save: () => {} }).minutes(0) };
  return state;
}

export async function rehearseLive(r: LiveRehearsal): Promise<{ screens: Screen[]; results: TrialResult[]; state: LiveState; world: FakeWorld; armed: Set<string>; awake: boolean }> {
  const world = new FakeWorld();
  world.faults = r.faults ?? {};
  world.router.problems.push(...(r.problems ?? []));
  world.lectures.set("lecture.wav", { seconds: LECTURE_SECONDS, cues: [] });
  world.lectures.set("second.wav", { seconds: LECTURE_SECONDS, cues: SPOTS });
  let state = structuredClone(r.state ?? newState());
  world.router.used = state.routerMinutes;
  r.before?.(world);
  const shown: Screen[] = [];
  const results: TrialResult[] = [];
  const armed = new Set<string>();
  const times = new Map<string, number>();
  const next = <T>(list: T[]) => (list.length > 1 ? list.shift()! : list[0]);
  const keys = [...(r.keys ?? [FAKE_KEY])];
  const microphones = [...(r.microphones ?? [["麥克風 (範例音效卡)", "麥克風 (範例耳機)"]])];
  const voices = [...(r.voices ?? [true])];
  const skips = [...(r.skips ?? [])];
  let silent = r.silent ?? 0;
  let awake = false;
  let say = "";
  let recordings = 0;
  const progress = (seconds: number, seen: (s: number) => void, speed = 1) => {
    let stop = () => {};
    let paused = false;
    const done = new Promise<void>((resolve) => {
      stop = resolve;
      let s = 0;
      const step = () => {
        if (!paused) s += seconds / 5;
        if (s > seconds) return resolve();
        if (!paused) seen(s);
        world.clock.setTimeout(step, (seconds * 200) / speed);
      };
      world.clock.setTimeout(step, 500);
    });
    return { done, stop: () => stop(), pause: (on: boolean) => void (paused = on) };
  };

  const ports: LivePorts = {
    clock: world.clock,
    store: {
      load: () => {
        if (r.broken) throw new Error("broken");
        return structuredClone(state);
      },
      save: (s) => {
        state = structuredClone(s);
        r.stored?.(state);
      },
    },
    envKey: () => r.envKey ?? null,
    connect: (key) => {
      const router = world.router.direct(() => key);
      const start = router.start;
      router.start = (model, request) => {
        world.history = request.input as StartRequest["input"];
        return start(model, request);
      };
      return { router, guard: { arm: (id) => armed.add(id), disarm: (id) => armed.delete(id), end: () => {} } };
    },
    newPage: () => {
      const page = world.newPage();
      const open = page.open.bind(page);
      page.open = async (o, on) => {
        const sdp = await open(o, on);
        // The free test of the microphone. A page of a call gets its sentences from the screens.
        if (o.microphone && shown.at(-1)?.id === "T-E-mic" && silent-- <= 0) page.speak("夥伴，你好");
        return sdp;
      };
      return page;
    },
    speak: async (text) => ({ text, file: text }),
    studio: {
      microphones: async () => next(microphones),
      record: (_m, name, seconds, seen) => ({ file: name === "lecture" ? "lecture.wav" : `${name}-${++recordings}.wav`, ...progress(seconds, seen) }),
      hasVoice: () => next(voices),
      lectureProblem: async () => null,
      choose: async () => "C:\\講課.m4a",
      convert: async () => "lecture.wav",
      mix: async () => FAKE_MIX,
      play: (_f, rate, seen) => progress(FAKE_MIX.listenSeconds, seen, rate),
      exists: () => true,
      ...r.studio,
    },
    save: (result) => (results.push(result), r.saved ?? true),
    keep: () => {},
    awake: (on) => void (awake = on),
    show: (screen) => {
      shown.push(screen);
      const n = (times.get(screen.id) ?? 0) + 1;
      times.set(screen.id, n);
      const key = screen.id + screen.big + screen.huge;
      if ((screen.id === "T-E-say" || screen.id === "T-E-again") && key !== say) {
        say = key;
        const sentence = Number(/\d+/.exec(screen.big)![0]);
        if (skips.includes(sentence)) skips.splice(skips.indexOf(sentence), 1);
        else world.pages.at(-1)!.speak(`${screen.huge}。`);
      }
      if (screen.id === "T-LR-press" && !r.noRestart) world.clock.setTimeout(() => world.router.restart(), 4000);
      setImmediate(() => {
        const wanted = r.click?.(screen, n);
        const button = wanted ?? (screen.hand === "auto" || ["T-E-say", "T-E-again", "T-E-mic", "T-LR-press", "D-test", "D-recording", "D-cue-say", "D-playing"].includes(screen.id) ? undefined : (screen.buttons.find((b) => b.enter) ?? screen.buttons.find((b) => b.id !== "stop"))?.id);
        if (button) flow.press(screen.id, button, screen.secret ? next(keys) : "");
      });
    },
  };
  const flow = new LiveFlow(ports);
  await flow.run();
  return { screens: shown, results, state, world, armed, awake };
}

/** Do the next trial, and leave at the end of it. */
export const one = (r: LiveRehearsal = {}): LiveRehearsal => ({
  ...r,
  click: (s, n) => r.click?.(s, n) ?? (s.id === "T-home" && n > 1 ? "back" : /^T-\w+-(good|bad|open)$/.test(s.id) ? "back" : undefined),
});
const redo = (item: ItemId, r: LiveRehearsal = {}): LiveRehearsal => one({ ...r, click: (s, n) => r.click?.(s, n) ?? (s.id === "T-home" && n === 1 ? "redo" : s.id === "T-redo-item" ? item : undefined) });

/** Runs that together show every screen of phase 2 and of trial D at least once. */
export const EVERY_LIVE_SCREEN: LiveRehearsal[] = [
  // Everything, from the first call to the last one.
  { click: (s) => (s.id === "T-home" && !s.buttons.some((b) => b.id === "next") ? "back" : undefined) },
  one({ keys: ["太短", FAKE_KEY], problems: Object.values(FakeRouter.missing).map((m) => m()) , click: (s) => (/^T-problem-key$/.test(s.id) ? "key" : /^T-problem/.test(s.id) ? "again" : undefined) }),
  one({ state: doneBefore("E"), silent: 1, skips: [3], faults: { mishear: (t) => t.replace("停。", "聽。").replace("音量", "聲量").replace("Chrome", "瀏覽器") } }),
  // Trial E once more: a sentence without words, one that Vans had no time for, and the time that is over.
  one({ state: retestState(), faults: { echoMs: 100, noiseMs: 2500, resultMs: 2000, readMs: 1500, unheard: (t, n) => t.includes("下一頁") && !n, mishear: ((left) => (t) => (t.includes("上一頁") && left-- > 0 ? "夥伴，上一" : t.replace("音量", "聲量").replace("Word", "文件")))(1) }, click: (s) => (s.id === "T-E-review-wrong" ? "late" : undefined) }),
  one({ state: retestState(), faults: { readMs: 11_000, answerMs: 900, resultMs: 3000 } }),
  one({ state: doneBefore("LR"), click: (s) => (s.id === "T-LR-intro" ? "later" : undefined) }),
  one({ state: doneBefore("LR"), noRestart: true }),
  one({ state: doneBefore("V1"), faults: { vague: true } }),
  one({ state: doneBefore("V1"), click: (s) => (s.id === "T-V1-running" ? "stop" : undefined) }),
  one({ state: doneBefore("H"), faults: { workAt: [300] } }),
  one({ state: doneBefore("H"), saved: false, faults: { speakAt: [100, 200] } }),
  one({ broken: true }),
  one({ state: { ...doneBefore("V3"), routerMinutes: 82.95 } }),
  one({ state: { ...doneBefore("V1"), routerMinutes: 80 } }),
  one({ state: { ...doneBefore("V1"), openCalls: [{ callId: "live_old", item: "L", rate: 1, startedAt: Date.UTC(2026, 11, 19, 11, 59), limit: 85 }] } }),
  redo("H", { state: ((s) => ((s.items.H!.pass = false), s))(doneBefore("V3")), click: (s) => (s.id === "T-redo-part" ? "1a" : undefined) }),
  one({ state: doneBefore("V1"), faults: { noConnection: true } }),
  // Trial D with everything that can go wrong.
  one({
    state: doneBefore("D"),
    microphones: [[], ["麥克風 (範例音效卡)"]],
    voices: [false, true, false, true],
    studio: { lectureProblem: ((answers) => async () => answers.shift() ?? null)(["只有 4 分 10 秒，要滿 10 分鐘"] as (string | null)[]), mix: ((answers) => async () => answers.shift() ?? FAKE_MIX)(["講課在 2 分 35 秒附近沒有停頓，所以放不進第 3 句"] as string[]) },
    click: (s, n) =>
      s.id === "D-mic" && s.buttons.length === 2 ? "again" : s.id === "D-mix-bad" ? "cue" : s.id === "D-playing" && n === 2 ? "pause" : s.id === "D-paused" ? "pause" : s.id === "D-playing" && n > 4 && n < 9 ? "bad" : s.id === "D-redo" && n === 1 ? "cue" : undefined,
  }),
  one({ state: doneBefore("D"), click: (s) => (s.id === "D-intro" ? "file" : undefined) }),
];
