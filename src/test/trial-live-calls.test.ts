// VC-329, phase 2: each paid call from start to end, with a fake router and a fake 前台. The clock jumps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveCall } from "../trial/live/call";
import { FAKE_KEY, FakeRouter } from "../trial/live/fake-router";
import { FakeWorld, type FakePage, type WorldFaults } from "../trial/live/fake-world";
import { judge } from "../trial/live/judge";
import { Money, newState, type LiveState } from "../trial/live/money";
import type { ItemId } from "../trial/live/plan";
import { LiveError, type LiveRouter } from "../trial/live/router";
import { Scripts, type ScriptPorts } from "../trial/live/scripts";
import { Talk } from "../trial/live/talk";
import { SENTENCES } from "../trial/live/words";
import { Work } from "../trial/live/work";

function setup(faults: WorldFaults = {}, state: Partial<LiveState> = {}) {
  const world = new FakeWorld();
  world.faults = faults;
  const real = world.router.direct(() => FAKE_KEY);
  let blocked = false;
  const router = Object.fromEntries(
    Object.entries(real).map(([name, fn]) => [name, async (...args: never[]) => {
      if (blocked) throw new LiveError("network", "blocked");
      if (name === "start") world.history = (args[1] as { input: never[] }).input;
      return (fn as (...a: never[]) => unknown)(...args);
    }]),
  ) as unknown as LiveRouter;
  const money = new Money({ load: () => ({ ...newState(), ...state }), save: () => {} });
  const armed = new Set<string>();
  const calls: LiveCall[] = [];
  const ports: ScriptPorts = {
    clock: world.clock, money, router, model: "openai@gpt-live-1.2", newPage: world.newPage,
    guard: { arm: (id) => armed.add(id), disarm: (id) => armed.delete(id) },
    speak: async (text) => ({ text, file: text }),
    step: () => {}, running: (c) => calls.push(c), stopped: () => false, block: (on) => (blocked = on), keep: () => {},
  };
  const verdict = (id: Exclude<ItemId, "D">, parts: Record<string, unknown>) => {
    const item = money.item(id);
    for (const [k, data] of Object.entries(parts)) item.parts[k] = { good: true, data };
    return judge(id, item);
  };
  /** After each test: no call is open, and each page is gone. */
  const clean = () => {
    assert.ok(world.router.calls.every((c) => c.to !== null), "a call is still open");
    assert.ok(world.pages.every((p) => p.closed), "a page is still open");
    assert.deepEqual([...armed], []);
    assert.deepEqual(money.state.openCalls, []);
  };
  return { world, money, scripts: new Scripts(ports), ports, calls, verdict, clean, page: () => world.pages.at(-1) as FakePage };
}
const lineOf = (r: { lines: string[]; why?: string; open?: string }) => `${r.why ?? r.open}\n${r.lines.join("\n")}`;

test("J、K：5 次都接通、聽寫時安靜、說「掛斷」就結束", async () => {
  const s = setup();
  const parts: Record<string, unknown> = {};
  for (const n of ["1", "2", "3", "4", "5"]) parts[n] = await s.scripts.connect("JK", 30, "bailin");
  const r = s.verdict("JK", parts);
  assert.equal(r.pass, true, lineOf(r));
  assert.ok(s.money.item("JK").minutes <= 2.5, String(s.money.item("JK").minutes));
  s.clean();
});

test("J、K：夥伴沒有聽到「掛斷」時，30 秒自己結束，結果不合格", async () => {
  const s = setup({ mishear: (t) => t.replace("掛斷", "掛號") });
  const d = await s.scripts.connect("JK", 30, "bailin");
  assert.equal(d.hungUp, false);
  assert.ok(s.money.item("JK").minutes <= 0.52);
  s.clean();
});

/** Vans reads each sentence. */
async function read(s: ReturnType<typeof setup>, call: 0 | 1, skip: (n: number) => boolean = () => false, seconds = 300) {
  const shown: number[] = [];
  const d = await s.scripts.sentences("E", seconds, "bailin", SENTENCES[call], (q, n, state) => {
    if (state === "again") return s.page().speak(q.say);
    if (state !== "say") return;
    const again = shown.includes(n);
    shown.push(n);
    if (!skip(n) || again) s.page().speak(q.say);
  });
  return { d, shown };
}

test("E：40 句都對時合格，也量到反應時間", async () => {
  const s = setup();
  const parts = { "1": (await read(s, 0)).d, "2": (await read(s, 1)).d };
  const r = s.verdict("E", parts);
  assert.equal(r.pass, true, lineOf(r));
  assert.ok(r.lines.includes("正確 40/40 句"), lineOf(r));
  assert.ok(r.lines.includes("「停」和換頁：10/10 次正確"));
  const fg = s.verdict("FG", { "1": { ...parts["1"], score: 4 }, "2": { ...parts["2"], score: 3 } });
  assert.equal(fg.pass, true, lineOf(fg));
  assert.ok(s.money.item("E").minutes <= 10);
  assert.ok(s.money.state.smallCalls <= 30);
  s.clean();
});

test("E：沒有說到的句子，在最後再問一次", async () => {
  const s = setup();
  const { d, shown } = await read(s, 0, (n) => n === 4);
  assert.equal(shown.filter((n) => n === 4).length, 2);
  assert.ok(d.lines.every((l) => l.ok), JSON.stringify(d.lines.filter((l) => !l.ok)));
  s.clean();
});

test("E：「停」聽錯就不合格；慢的回答讓 F 不合格", async () => {
  const s = setup({ mishear: (t) => t.replace("停。", "聽。"), answerMs: 2800 });
  const parts = { "1": (await read(s, 0)).d, "2": (await read(s, 1)).d };
  const r = s.verdict("E", parts);
  assert.equal(r.pass, false);
  assert.match(r.why!, /停/);
  assert.match(s.verdict("FG", { "1": { ...parts["1"], score: 5 } }).why!, /慢於 2 秒.*慢於 2\.5 秒/);
  s.clean();
});

test("E：通話中途斷了，馬上結束，不合格", async () => {
  const s = setup({ breakAfterMs: 40_000 });
  const { d } = await read(s, 0);
  assert.equal(d.reason, "lost");
  assert.ok(s.money.item("E").minutes < 0.8);
  assert.equal(s.verdict("E", { "1": d, "2": d }).pass, false);
  s.clean();
});

test("L：夥伴當掉、斷網、睡眠時，router 自己結束，多算最多 60 秒", async () => {
  const s = setup();
  const parts: Record<string, unknown> = {};
  for (const f of ["crash", "offline", "sleep"] as const) parts[f] = await s.scripts.lost("L", 85, "bailin", f);
  const r = s.verdict("L", parts);
  assert.equal(r.pass, true, lineOf(r));
  assert.ok(s.money.item("L").minutes < 4.25, String(s.money.item("L").minutes));
  s.clean();
});

test("L：router 沒有結束時，程式在 85 秒前結束它，結果不合格", async () => {
  const s = setup();
  s.world.router.forgets = true;
  const d = await s.scripts.lost("L", 85, "bailin", "crash");
  assert.ok(s.world.router.calls[0].to! - s.world.router.calls[0].from <= 86_000);
  assert.equal(s.verdict("L", { crash: d, offline: d, sleep: d }).pass, false);
  s.clean();
});

test("router 重新啟動：回來後自己結束通話，並記錄秒數；沒有重新啟動時 30 秒就停", async () => {
  const s = setup();
  const good = await s.scripts.restart("LR", 105, "bailin", () => s.world.clock.setTimeout(() => s.world.router.restart(), 5000));
  assert.equal(s.verdict("LR", { restart: good }).pass, true, lineOf(s.verdict("LR", { restart: good })));
  assert.ok(s.money.item("LR").minutes < 1.75);
  const none = await s.scripts.restart("LR", 105, "bailin", () => {});
  assert.equal(none.downSeconds, null);
  s.clean();
});

test("V1、V2、V4：影像的通話用 1.4 倍算，錢不超過計畫", async () => {
  const s = setup();
  const v1 = s.verdict("V1", { slides: await s.scripts.slides("V1", 180, "bailin") });
  assert.equal(v1.pass, true, lineOf(v1));
  const v2 = s.verdict("V2", { "start-stop": await s.scripts.startStop("V2", [60, 120], "bailin") });
  assert.equal(v2.pass, true, lineOf(v2));
  const v4 = s.verdict("V4", { switch: await s.scripts.switchSource("V4", 120, "bailin") });
  assert.equal(v4.pass, true, lineOf(v4));
  const m = (id: ItemId) => s.money.item(id).minutes;
  assert.ok(m("V1") <= 4.2 && m("V2") <= 3.8 && m("V4") <= 2.8, `${m("V1")} ${m("V2")} ${m("V4")}`);
  s.clean();
});

test("V1：程式不能確定的回答留給 Vans；沒有回答是錯的", async () => {
  const vague = setup({ vague: true });
  assert.ok((await vague.scripts.slides("V1", 180, "bailin")).answers.every((a) => a.ok === null));
  const deaf = setup({ deaf: () => true });
  const d = await deaf.scripts.slides("V1", 180, "bailin");
  assert.equal(d.reason, "idle");
  assert.ok(d.answers.every((a) => a.ok === false));
  deaf.clean();
});

const CUES = Array.from({ length: 10 }, (_, i) => ({ text: i % 2 ? "夥伴，幫我打開小畫家。" : "夥伴，下一頁。", start: 45 + i * 55, end: 47 + i * 55 }));
function lecture(s: ReturnType<typeof setup>, cues: typeof CUES, o: { seconds?: number; video?: boolean } = {}) {
  s.world.lectures.set("l", { seconds: 600, cues });
  return s.scripts.lecture(o.video ? "V3" : "H", o.seconds ?? 600, "bailin", { clip: { text: "", file: "l" }, cues, video: o.video ?? false, strict: false }, () => {});
}

test("H、V3：講課時安靜、回應 10 句，20 秒沒說話也不掛斷", async () => {
  const s = setup();
  const r = s.verdict("H", { "1a": await lecture(s, []), "1b": await lecture(s, []), "2": await lecture(s, CUES) });
  assert.equal(r.pass, true, lineOf(r));
  assert.ok(s.money.item("H").minutes <= 30.1, String(s.money.item("H").minutes));
  const v3 = s.verdict("V3", { video: await lecture(s, [], { video: true }) });
  assert.equal(v3.pass, true, lineOf(v3));
  s.clean();
});

test("H：插嘴兩次、一次錯誤派工都不合格，並寫出時間", async () => {
  const s = setup({ speakAt: [100, 200], workAt: [300] });
  const bad = await lecture(s, []);
  assert.equal(bad.wrongJobs.length, 1);
  assert.ok(bad.wrongAnswers.length >= 2);
  const r = s.verdict("H", { "1a": bad, "1b": bad, "2": bad });
  assert.equal(r.pass, false);
  assert.ok(r.lines.some((l) => l.startsWith("第一段第 1 次 5 分")), lineOf(r));
  s.clean();
});

test("錢到上限時，通話馬上結束，之後不能再開始", async () => {
  const s = setup({}, { routerMinutes: 80, month: "2026-12" });
  s.world.router.used = 80;
  const d = await lecture(s, []);
  assert.equal(d.reason, "money");
  assert.ok(s.money.minutes(0) < 83.1, String(s.money.minutes(0)));
  assert.match(s.money.refusal("JK", 0.5, 0)!, /用完/);
  s.clean();
});

test("接不通時結束通話，不會留著算錢；設定沒有好時，沒有開始也沒有錢", async () => {
  const s = setup({ noConnection: true });
  const d = await s.scripts.slides("V1", 180, "bailin");
  assert.equal(d.reason, "no-connection");
  s.clean();
  const t = setup();
  t.world.router.problems.push(FakeRouter.missing.site());
  await assert.rejects(t.scripts.slides("V1", 180, "bailin"), (e: LiveError) => e.problem === "openai-or-site");
  assert.equal(t.money.minutes(0), 0);
  assert.equal(t.world.router.calls.length, 0);
  t.clean();
});

test("通話中按停止，或在接通以前按停止，都會結束通話", async () => {
  const s = setup();
  s.world.clock.setTimeout(() => void s.calls[0].end("asked"), 20_000);
  await s.scripts.slides("V1", 180, "bailin");
  assert.ok(s.money.item("V1").minutes < 0.6);
  s.clean();
  const t = setup();
  t.ports.running = (c) => void c.end("asked");
  await new Scripts(t.ports).slides("V1", 180, "bailin").catch(() => {});
  assert.equal(t.world.router.calls.filter((c) => c.to === null).length, 0);
  t.clean();
});

test("通話頁打不開時馬上說錯，不等 60 秒，也沒有錢", async () => {
  const s = setup();
  const page = s.world.newPage();
  page.open = () => Promise.reject(new Error("no page"));
  const from = s.world.clock.now();
  await assert.rejects(new Scripts({ ...s.ports, newPage: () => page }).connect("JK", 30, "bailin"), /no page/);
  assert.ok(s.world.clock.now() - from < 5000);
  assert.equal(s.money.minutes(0), 0);
  s.clean();
});

test("E：40 句至少要 36 句正確；沒有算的句子不能讓標準變低", () => {
  const talk = (good: number, wrong: number, slips: number) => {
    const line = (ok: boolean, slip = false) => ({ say: "夥伴，現在幾點？", heard: "", did: "", ok, slip });
    const lines = [...Array(good).fill(line(true)), ...Array(wrong).fill(line(false)), ...Array(slips).fill(line(false, true))];
    const s = setup();
    const data = (part: unknown[]) => ({ lines: part, waits: [], voice: "bailin", reason: "asked", minutes: 1, notes: [], connectSeconds: 1, lifeSeconds: 3600 });
    return s.verdict("E", { "1": data(lines.slice(0, 20)), "2": data(lines.slice(20)) }).pass;
  };
  assert.equal(talk(36, 4, 0), true);
  assert.equal(talk(36, 0, 4), true);
  assert.equal(talk(33, 3, 4), null);
  assert.equal(talk(32, 3, 5), null);
  assert.equal(talk(35, 5, 0), false);
});

test("router 重新啟動：網路短短斷一下不算重新啟動；太晚回來時還沒有結果", async () => {
  const blip = setup();
  const alive = blip.ports.router.alive;
  const from = blip.world.clock.now();
  const router = { ...blip.ports.router, alive: async () => { const t = blip.world.clock.now() - from; return t > 5000 && t < 6500 ? false : alive(); } };
  const d = await new Scripts({ ...blip.ports, router }).restart("LR", 105, "bailin", () => {});
  assert.equal(d.downSeconds, null);
  assert.equal(blip.verdict("LR", { restart: d }).pass, false);
  blip.clean();
  const slow = setup();
  const start = slow.world.clock.now();
  const late = { ...slow.ports.router, alive: async () => { const t = slow.world.clock.now() - start; return t < 20_000 || t > 80_000; } };
  const r = slow.verdict("LR", { restart: await new Scripts({ ...slow.ports, router: late }).restart("LR", 105, "bailin", () => {}) });
  assert.equal(r.pass, null, lineOf(r));
  assert.match(r.open!, /太晚回來/);
});

test("V2：影像一直沒有送出去時，有結果，不會當掉", async () => {
  const s = setup();
  const newPage = () => {
    const page = s.world.newPage();
    page.show = () => {};
    return page;
  };
  const v = s.verdict("V2", { "start-stop": await new Scripts({ ...s.ports, newPage }).startStop("V2", [60, 120], "bailin") });
  assert.equal(v.pass, false);
  assert.match(v.why!, /5 秒內開始傳/);
  s.clean();
});

/** Like the real 前台 on 2026-12-20: 「好」, then the result 2 seconds later, the speaker in the microphone, and noise before the call. */
const ROOM: WorldFaults = { echoMs: 100, noiseMs: 2500, answerMs: 900, workMs: 700, resultMs: 2000, readMs: 1500 };

test("E：喇叭回音、接通前的雜音、先「好」再說結果：20 句都收到，下一句在結果說完以後才出現", async () => {
  const s = setup(ROOM);
  const at: number[] = [];
  let kept: { front: { text: string; at: number }[]; sounds: { front: { end: number }[] } } | null = null;
  s.ports.keep = (_n, t) => (kept = t as typeof kept);
  const d = await new Scripts(s.ports).sentences("E", 300, "bailin", SENTENCES[0], (q, _n, state) => {
    if (state !== "say") return;
    at.push(s.world.clock.now());
    s.page().speak(q.say);
  });
  assert.ok(d.lines.every((l) => l.ok), JSON.stringify(d.lines.filter((l) => !l.ok)));
  assert.equal(at.length, 20);
  // Each result, and its sound, is over before the next sentence.
  const results = kept!.front.filter((f) => f.text !== "好。");
  assert.equal(results.length, 18, "two are 「停」");
  for (const [i, f] of kept!.front.entries()) if (f.text === "好。") assert.equal(at.filter((t) => t > f.at && t < (kept!.front[i + 1]?.at ?? 0)).length, 0, "a sentence came between 「好」 and the result");
  for (const t of at.slice(1)) assert.ok(kept!.sounds.front.every((x) => x.end + 700 <= t || x.end > t + 1000));
  // 0.9 seconds after the words. The echo and the noise change nothing.
  assert.ok(d.waits.every((w) => w > 0.8 && w < 1), d.waits.join());
  assert.ok(d.minutes < 5);
  s.clean();
});

test("E：派工比程式等的還晚：算到原來那一句，不算到下一句", async () => {
  const s = setup({ ...ROOM, workMs: 7000 });
  const list = SENTENCES[0].slice(0, 5);
  const d = await s.scripts.sentences("E", 90, "bailin", list, (q, _n, state) => state === "say" && s.page().speak(q.say));
  for (const l of d.lines.slice(0, 4)) assert.ok(l.ok, JSON.stringify(d.lines));
  assert.equal(d.lines[2].did, "下一頁");
  s.clean();
});

test("E：同一句的第二個派工晚到，畫面已經是下一句：不算到下一句", async () => {
  // From 7 seconds on, Vans reads the next sentence when it comes.
  for (const againMs of [3000, 5200, 5700, 6200, 6700, 7000, 7300, 7600, 7900, 8200, 8500, 8800]) {
    const s = setup({ ...ROOM, againMs });
    let kept: { front: { text: string }[] } | null = null;
    s.ports.keep = (_n, t) => (kept = t as typeof kept);
    const { d } = await read(s, 0);
    assert.ok(d.lines.every((l) => l.ok), `${againMs} ${JSON.stringify(d.lines.filter((l) => !l.ok))}`);
    const results = kept!.front.filter((f) => f.text !== "好。").length;
    assert.ok(results <= 18, `${againMs}: the 前台 said a result two times, ${results}`);
    s.clean();
  }
});

test("E：「停」的派工晚到以後，下一句沒有字的派工不會算成「停」", async () => {
  // The rule found 「停」 before its 派工 came. Then the 派工 of the next sentence comes without words.
  const talk = new Talk();
  const work = new Work({ talk, over: false, notes: [], send: () => {}, sleep: async () => {} } as never, {} as never, {} as never, () => 5000) as never as { jobs: { turn: number; rule: string | null }[]; add(j: unknown): void; take(id: string, at: number): Promise<void> };
  talk.turns.push({ at: 0, say: "夥伴，停。" }, { at: 2000, say: "夥伴，下一頁。" });
  work.add({ at: 1500, heard: "夥伴，停。", rule: "stop", task: null, asked: false, turn: 0, answeredAt: 1500 });
  await work.take("a", 1900);
  assert.equal(work.jobs.length, 1);
  talk.sound("teacher", true, 2500);
  talk.sound("teacher", false, 3500);
  await work.take("b", 4000);
  assert.deepEqual(work.jobs.map((j) => j.turn), [0, 1]);
});

test("E：有聲音但沒有字：大字留著，請 Vans 再念；一直沒有字也不會卡住", async () => {
  const s = setup({ ...ROOM, unheard: (t, n) => /下一頁|PowerPoint/.test(t) && n === 0 });
  const { d } = await read(s, 0);
  assert.ok(d.lines.every((l) => l.ok), JSON.stringify(d.lines.filter((l) => !l.ok)));
  const never = setup({ ...ROOM, unheard: () => true });
  const states: string[] = [];
  const none = await never.scripts.sentences("E", 90, "bailin", SENTENCES[0].slice(0, 5), (q, _n, state) => {
    states.push(state);
    if (state === "say") never.page().speak(q.say);
  });
  assert.ok(!states.includes("wait"), "a sound alone is not a sentence");
  assert.ok(none.minutes <= 1.5, String(none.minutes));
  assert.deepEqual([...new Set(none.lines.map((l) => l.missed))], ["unheard"]);
  assert.ok(none.lines.every((l) => l.slip));
  assert.deepEqual(none.waits, []);
  never.clean();
});

test("E：念的聲音和雜音連在一起，又沒有字：還是請 Vans 再念，不會等到上限", async () => {
  const s = setup({ ...ROOM, noiseMs: 4000, readMs: 300, unheard: (_t, n) => n === 0 });
  const at: Record<string, number> = {};
  const d = await s.scripts.sentences("E", 90, "bailin", SENTENCES[0].slice(0, 1), (q, _n, state) => {
    at[state] ??= s.world.clock.now();
    if (state !== "wait") s.page().speak(q.say);
  });
  assert.ok(at.again - at.say < 8000, JSON.stringify(at));
  assert.ok(d.lines[0].ok, JSON.stringify(d.lines));
  s.clean();
});

test("E：時間不夠念完時，剩下的句子說「時間不夠」，不算念錯", async () => {
  const s = setup(ROOM);
  const { d } = await read(s, 0, () => false, 60);
  assert.ok(d.minutes <= 1.03, String(d.minutes));
  const missed = d.lines.filter((l) => l.missed);
  assert.ok(missed.length > 10 && missed.every((l) => l.missed === "time" && l.slip), JSON.stringify(d.lines));
  assert.ok(d.lines.filter((l) => !l.missed).every((l) => l.ok));
  const r = s.verdict("E", { "1": d, "2": { ...d, lines: d.lines.map((l) => ({ ...l, ok: true, slip: false, missed: undefined })) } });
  assert.equal(r.pass, null, lineOf(r));
  assert.match(r.open!, /^時間不夠，還有 \d+ 句沒有念到，不算念錯$/);
  s.clean();
});
