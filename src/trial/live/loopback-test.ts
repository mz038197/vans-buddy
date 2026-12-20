// Every paid call of phase 2, with the real call page, the real router client and the real guard, against fakes on this
// computer. All windows are hidden and silent. It costs nothing. THROWAWAY code for VC-329.
// Run: npm run build, then node_modules\electron\dist\electron.exe dist\trial\live\loopback-test.js [JK E L LR V1 V2 V4 H guard]
import { app, ipcMain } from "electron";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CUES } from "../lecture";
import type { LiveCall } from "./call";
import { FAKE_KEY } from "./fake-router";
import { GuardProcess } from "./guard";
import { judge, share } from "./judge";
import { fakeSentence, fakeVoice, first, mix, writeWav, type Mixed } from "./lecture-mix";
import { LoopbackWorld, realClock, roomSounds, type LoopbackPage, type Seen } from "./loopback";
import { Money, newState } from "./money";
import { itemOf, type ItemId } from "./plan";
import { HttpLiveRouter, LiveError, type LiveRouter } from "./router";
import { Scripts, SPOKEN } from "./scripts";
import { speakToFiles } from "./voice";
import { SENTENCES } from "./words";

const TEMP = mkdtempSync(path.join(tmpdir(), "vc329-loopback-"));
app.setPath("userData", path.join(TEMP, "electron"));
app.on("window-all-closed", () => {});
ipcMain.setMaxListeners(0);
const HELPER = path.join(__dirname, "..", "..", "..", "helpers", "trial-voice.ps1");
let wrong = 0;
const say = (ok: boolean, what: string, detail = "") => {
  if (!ok) wrong++;
  console.log(`${ok ? "對" : "錯"}  ${what}${detail ? `（${detail}）` : ""}`);
};

async function setup() {
  const world = new LoopbackWorld();
  const server = await world.router.serve();
  const guard = new GuardProcess(server.base, FAKE_KEY);
  const money = new Money({ load: newState, save: () => {} });
  let blocked = false;
  let input: never[] = [];
  const real = new HttpLiveRouter(() => FAKE_KEY, server.base);
  const router = new Proxy(real as LiveRouter, {
    get: (target, name: keyof LiveRouter) => (...args: never[]) => {
      if (name === "start") {
        input = (args[1] as { input: never[] }).input;
        world.pages.at(-1)!.remember(input);
      }
      return blocked ? Promise.reject(new LiveError("network", "blocked")) : (target[name] as (...a: never[]) => unknown)(...args);
    },
  });
  const calls: LiveCall[] = [];
  const { model } = await router.check();
  const speak = async (text: string) => (await speakToFiles(HELPER, path.join(TEMP, "voice"), [text]))[0];
  const scripts = new Scripts({ clock: realClock, money, router, guard, model, newPage: world.newPage, speak, step: () => {}, running: (c) => calls.push(c), stopped: () => false, block: (on) => (blocked = on), keep: () => {} });
  const end = (name: string) => {
    say(world.router.calls.every((c) => c.to !== null) && !money.state.openCalls.length, `${name}：通話都結束了，分鐘也算好了`, `${money.minutes(0).toFixed(2)} 分鐘`);
    guard.end();
    server.close();
  };
  return { world, money, scripts, speak, calls, guard, router, end, server };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const seconds = (id: ItemId, part = 0) => itemOf(id).parts[part].calls.map((c) => c.seconds);
type Paid = Exclude<ItemId, "D" | "FG">;
/** Each part has its own router and runs at the same time as the others, so the whole test takes about 3 minutes. */
async function many(id: Paid, parts: Record<string, (s: Setup) => Promise<unknown>>) {
  const all = new Money({ load: newState, save: () => {} }).item(id);
  await Promise.all(
    Object.entries(parts).map(async ([k, play]) => {
      const s = await setup();
      all.parts[k] = { good: true, data: await play(s) };
      all.minutes += s.money.item(id).minutes;
      s.end(`${id} ${k}`);
    }),
  );
  const r = judge(id, all);
  say(r.pass === true, `${itemOf(id).name}：合格`, r.why ?? r.open);
  for (const l of r.lines) console.log(`      ${id}  ${l}`);
}
const RUNS: Record<string, () => Promise<void>> = {
  JK: () => many("JK", Object.fromEntries(["1", "2", "3", "4", "5"].map((n) => [n, (s: Setup) => s.scripts.connect("JK", 30, "bailin")]))),
  /** Like 2026-12-20: noise before the call, the speaker in the microphone, 「好」 and then the result 2 seconds later, and two sentences without words. */
  ROOM: () => many("E", Object.fromEntries((["1", "2"] as const).map((n) => [n, async (s: Setup) => {
    s.world.faults = { answerMs: 900, workMs: 700, resultMs: 2000, unheard: (t, i) => /下一頁|PowerPoint|Word/.test(t) && !i };
    s.world.room = roomSounds(TEMP);
    const d = await s.scripts.sentences("E", 300, "bailin", SENTENCES[n === "1" ? 0 : 1], (q, _n, state) => {
      if (state !== "wait") setTimeout(() => void s.speak(q.say).then((clip) => s.world.pages.at(-1)!.play(clip)), 1000);
    });
    const { talk } = s.calls.at(-1)!;
    say(talk.sounds.teacher.length > 40, "麥克風真的收到雜音和回音", `${talk.sounds.teacher.length} 段聲音，${talk.turns.length} 次大字`);
    const cut = talk.turns.filter((t) => talk.sounds.front.some((f) => f.start < t.at && f.end! > t.at) || talk.front.some((w, i) => w.text === "好。" && w.at < t.at && (talk.front[i + 1]?.at ?? 0) > t.at && talk.turns.filter((x) => x.at > w.at && x.at <= t.at).length === 1 && talk.front[i + 1].text !== "好。"));
    say(!cut.length, "夥伴說完結果，才出現下一句", `提早 ${cut.length} 次`);
    const half = share(d.waits, 0.5)!;
    say(half > 1.1 && half < 1.7, "回答速度沒有把雜音和回音算進去", `${half.toFixed(2)} 秒`);
    return d;
  }]))),
  E: () => many("E", Object.fromEntries((["1", "2"] as const).map((n) => [n, async (s: Setup) => {
    const d = await s.scripts.sentences("E", 300, "bailin", SENTENCES[n === "1" ? 0 : 1], (q, _n, state) => {
      if (state === "say") setTimeout(() => void s.speak(q.say).then((clip) => s.world.pages.at(-1)!.play(clip)), 200);
    });
    console.log(`      E  聲音的反應時間：${d.waits.map((w) => w.toFixed(2)).join(" ")}`);
    // 0.14 s of silence in the file, 0.25 s in loopback.ts, 0.7 s of the fake 前台, and the way of the sound.
    const half = share(d.waits, 0.5)!;
    say(half > 1 && half < 1.4, "量到的反應時間和假的前台一樣（大約 1.2 秒）", half.toFixed(2));
    return d;
  }]))),
  L: () => many("L", Object.fromEntries((["crash", "offline", "sleep"] as const).map((f) => [f, (s: Setup) => s.scripts.lost("L", 85, "bailin", f)]))),
  LR: () => many("LR", { restart: (s) => s.scripts.restart("LR", 105, "bailin", () => setTimeout(() => s.world.router.restart(), 3000)) }),
  V1: () => many("V1", { slides: async (s) => {
    const looks: Seen[] = [];
    const look = setInterval(() => void (s.world.pages.at(-1) as LoopbackPage | undefined)?.seen().then((x) => looks.push(x), () => {}), 1500);
    const d = await s.scripts.slides("V1", seconds("V1")[0], "bailin");
    clearInterval(look);
    const last = looks.filter((l) => l.frames).at(-1);
    say(!!last && last.frames > 30 && last.width >= 640, "影像真的到了另一個視窗", JSON.stringify(last));
    const near = (c: number[]) => looks.some((l) => l.middle && l.middle.every((x, i) => Math.abs(x - c[i]) < 30));
    say(near([214, 40, 40]) && near([29, 78, 216]), "對方看到的顏色是對的（紅色的圓、藍色的三角形）");
    return d;
  } }),
  V2: () => many("V2", { "start-stop": (s) => s.scripts.startStop("V2", seconds("V2") as [number, number], "bailin") }),
  V4: () => many("V4", { switch: (s) => s.scripts.switchSource("V4", seconds("V4")[0], "bailin") }),
  /** 10 minutes, because the lectures must play to their end. */
  H: () => {
    const m = mix(fakeVoice(600), CUES.map((text) => ({ text, sound: fakeSentence() }))) as Mixed;
    const play = (name: string, cues: typeof m.spots) => (s: Setup) => {
      const file = path.join(TEMP, `${name}.wav`);
      writeWav(file, cues.length ? first(m.whole, 600) : fakeVoice(600));
      s.world.lectures.set(file, { cues });
      return s.scripts.lecture("H", 600, "bailin", { clip: { text: "", file }, cues, video: false, strict: false }, () => {});
    };
    return many("H", { "1a": play("1a", []), "1b": play("1b", []), "2": play("2", m.spots) });
  },
  /** The trial program is gone in the middle of a call. The guard must end the call long before the 45 seconds of the router. */
  guard: async () => {
    const s = await setup();
    const page = s.world.newPage();
    const sdp = await page.open({ microphone: false, video: false }, () => {});
    const { call_id } = await s.router.start("x", { sdp, instructions: "", voice: "bailin", input: [] });
    s.guard.arm(call_id);
    const from = Date.now();
    s.guard.end();
    while (s.world.router.calls[0].to === null && Date.now() - from < 20_000) await new Promise((r) => setTimeout(r, 50));
    say(s.world.router.calls[0].to !== null, "試用程式不見時，另一個小程式馬上結束通話", `${Date.now() - from} 毫秒`);
    page.close();
    s.server.close();
  },
};

async function main() {
  const asked = process.argv.slice(2).filter((a) => a in RUNS);
  const names = asked.length ? asked : Object.keys(RUNS);
  // All voices first, so the runs do not wait for each other.
  await speakToFiles(HELPER, path.join(TEMP, "voice"), [...Object.values(SPOKEN).flat(), ...SENTENCES.flat().map((s) => s.say)]);
  await Promise.all(names.map((n) => RUNS[n]().catch((err: Error) => say(false, n, err.stack))));
  console.log(wrong ? `\n錯：${wrong} 個地方` : "\n對：全部正確");
  return wrong ? 1 : 0;
}
void app.whenReady().then(main).then((code) => {
  // Electron still uses its folder. Node deletes all files after the end.
  spawn(process.execPath, ["-e", `setTimeout(() => require("fs").rmSync(${JSON.stringify(TEMP)}, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }), 3000)`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, detached: true, stdio: "ignore", windowsHide: true }).unref();
  app.exit(code);
});
