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
import { SENTENCES } from "../trial/live/words";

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
async function read(s: ReturnType<typeof setup>, call: 0 | 1, skip: (n: number) => boolean = () => false) {
  const shown: number[] = [];
  const d = await s.scripts.sentences("E", 300, "bailin", SENTENCES[call], (q, n, state) => {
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
  assert.match(s.verdict("FG", { "1": { ...parts["1"], score: 5 } }).why!, /1\.5 秒.*2\.5 秒/);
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
