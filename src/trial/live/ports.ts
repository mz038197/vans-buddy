// The real parts of phase 2, and the fake ones for a rehearsal of the real window. ../app.ts puts them in the window.
import { app, powerSaveBlocker, type BrowserWindow } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROUTER_BASE_URL } from "../../main/router";
import { LECTURE_SECONDS } from "../lecture";
import { quote, type TrialResult } from "../result";
import type { Screen } from "../screens";
import { GuardProcess } from "./guard";
import { fakeSentence, fakeVoice, writeWav } from "./lecture-mix";
import type { LivePorts, Studio } from "./live-flow";
import { doneBefore, retestState } from "./live-rehearsal";
import { LoopbackWorld, realClock, roomSounds } from "./loopback";
import { newState, StateFile, type LiveState } from "./money";
import { WindowCallPage } from "./page";
import { HttpLiveRouter } from "./router";
import type { JkData } from "./scripts";
import { mixFiles, realStudio, stamp } from "./studio";
import { speakToFiles } from "./voice";

interface Shared { show(s: Screen): void; save(result: TrialResult): boolean }
const VOICE_HELPER = path.join(__dirname, "..", "..", "..", "helpers", "trial-voice.ps1");

export function livePorts(win: BrowserWindow, data: string, shared: Shared): LivePorts {
  const folder = path.join(data, "live");
  let block: number | null = null;
  return {
    ...shared,
    clock: realClock,
    store: new StateFile(path.join(folder, "state.json")),
    // The same first step as ApiKeyStore.get() of the 夥伴. The second one is its encrypted file: only the 夥伴 can read that.
    envKey: () => process.env.VCR_API_KEY?.trim() || null,
    connect: (key) => ({ router: new HttpLiveRouter(() => key), guard: new GuardProcess(ROUTER_BASE_URL, key) }),
    newPage: () => new WindowCallPage(true),
    speak: async (text) => (await speakToFiles(VOICE_HELPER, path.join(folder, "voice"), [text]))[0],
    studio: realStudio(win, path.join(data, "recordings")),
    keep: (name, transcript) => {
      const to = path.join(folder, "transcripts");
      mkdirSync(to, { recursive: true });
      writeFileSync(path.join(to, `${name}-${stamp()}.json`), JSON.stringify(transcript, null, 1));
    },
    awake: (on) => {
      if (on) block ??= powerSaveBlocker.start("prevent-app-suspension");
      else if (block !== null) {
        powerSaveBlocker.stop(block);
        block = null;
      }
    },
  };
}

/** Where a rehearsal starts. A whole trial would take an hour. */
export type Seed = "JK" | "E" | "D";
function seedState(seed: Seed): LiveState {
  if (seed === "D") return doneBefore("D");
  if (seed === "E") return retestState();
  const good: JkData = { connectSeconds: 1, lifeSeconds: 3600, reason: "asked", minutes: 0.3, notes: [], spoke: true, quiet: true, hungUp: true };
  const state = newState();
  state.items.JK = { minutes: 1.2, pass: null, tried: false, parts: Object.fromEntries(["1", "2", "3", "4"].map((n) => [n, { good: true, data: good }])) };
  state.routerMinutes = 1.2;
  state.month = "2026-12";
  return state;
}

/** The same window and the same call page, but no microphone, speaker, router or OpenAI. */
export async function rehearsalPorts(win: BrowserWindow, data: string, shared: Shared, seed: Seed): Promise<LivePorts> {
  const world = new LoopbackWorld();
  const server = await world.router.serve();
  app.on("will-quit", () => server.close());
  const ports = livePorts(win, data, shared);
  const state = seedState(seed);
  ports.store.save(state);
  world.router.used = state.routerMinutes;
  if (seed === "E") {
    // The room of 2026-12-20: the speaker in the microphone, and the result 2 seconds after the 「好」.
    world.room = roomSounds(path.join(data, "live", "room"));
    world.faults = { answerMs: 900, workMs: 700, resultMs: 2000, unheard: (t, n) => t.includes("下一頁") && !n };
  }
  const folder = path.join(data, "recordings");
  mkdirSync(folder, { recursive: true });
  const steps = (seconds: number, seen: (s: number) => void, then = () => {}) => {
    let stop = () => {};
    let paused = false;
    const done = new Promise<void>((resolve) => {
      let n = 0;
      const timer = setInterval(() => {
        if (paused) return;
        seen((seconds * ++n) / 8);
        if (n === 8) stop();
      }, 200);
      stop = () => {
        clearInterval(timer);
        then();
        resolve();
      };
    });
    return { done, stop: () => stop(), pause: (on: boolean) => void (paused = on) };
  };
  const studio: Studio = {
    ...ports.studio,
    microphones: async () => ["麥克風 (範例音效卡)", "麥克風 (範例耳機)"],
    record: (_m, name, seconds, seen) => {
      const file = path.join(folder, `${name}-${stamp()}.wav`);
      return { file, ...steps(seconds, seen, () => writeWav(file, name === "lecture" ? fakeVoice(LECTURE_SECONDS) : fakeSentence())) };
    },
    choose: async () => null,
    mix: async (lecture, cues) => {
      const m = await mixFiles(folder, lecture, cues);
      world.lectures.set(lecture, { cues: [] });
      if (typeof m !== "string") world.lectures.set(m.second, { cues: m.spots });
      return m;
    },
    play: (_file, _rate, seen) => steps(650, seen),
  };
  let said = "";
  return {
    ...ports,
    studio,
    envKey: () => null,
    connect: (key) => ({ router: new HttpLiveRouter(() => key, server.base), guard: new GuardProcess(server.base, key) }),
    newPage: world.newPage,
    show: (s) => {
      shared.show(s);
      // The fake Vans reads the sentence. The sound goes straight into the call.
      const text = s.id === "T-E-mic" ? "夥伴，你好" : s.id === "T-E-say" || s.id === "T-E-again" ? s.huge! : "";
      if (text && said !== s.id + s.big + s.huge) {
        said = s.id + s.big + s.huge;
        setTimeout(() => void ports.speak(`${text}。`).then((clip) => world.pages.at(-1)?.play(clip), (err: Error) => console.error(quote(err.message))), 500);
      }
    },
  };
}
