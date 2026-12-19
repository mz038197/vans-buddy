// VC-329, phase 2 and trial D: every click, with a fake Vans. The clock jumps, so nothing waits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FAKE_KEY, FakeRouter } from "../trial/live/fake-router";
import { doneBefore, EVERY_LIVE_SCREEN, one, rehearseLive } from "../trial/live/live-rehearsal";
import { ALL_PROBLEMS, problemScreen } from "../trial/live/live-screens";
import { DOLLAR_LIMIT, ITEMS, MINUTE_LIMIT } from "../trial/live/plan";
import type { Screen } from "../trial/screens";

const ids = (screens: Screen[]) => screens.map((s) => s.id).filter((id, i, all) => id !== all[i - 1]);
const ended = (r: Awaited<ReturnType<typeof rehearseLive>>) => {
  assert.ok(r.world.router.calls.every((c) => c.to !== null), "a call is still open");
  assert.equal(r.state.openCalls.length, 0);
  assert.equal(r.armed.size, 0);
  assert.equal(r.awake, false);
};

test("從頭做到尾：順序照票，全部成功，錢不超過上限", async () => {
  const r = await rehearseLive(EVERY_LIVE_SCREEN[0]);
  assert.deepEqual(r.results.map((x) => `${x.item} ${x.pass}`), ITEMS.map((i) => `${i.id} true`), JSON.stringify(r.results.filter((x) => !x.pass)));
  assert.ok(r.state.routerMinutes <= MINUTE_LIMIT - 9.5 + 0.2, String(r.state.routerMinutes));
  assert.match(r.screens.at(-1)!.big, /全部成功/);
  // The key is asked for one time, and it is in no screen and in no saved state.
  assert.equal(r.screens.filter((s) => s.id === "T-key").length, 1);
  assert.ok(!JSON.stringify([r.screens, r.state, r.results]).includes(FAKE_KEY));
  ended(r);
});

test("每個畫面都說要不要動手、大約多久、已經花多少錢；沒有看不懂的字", async () => {
  const runs = await Promise.all(EVERY_LIVE_SCREEN.map(rehearseLive));
  const all = [...runs.flatMap((r) => r.screens), ...ALL_PROBLEMS.map((p) => problemScreen(p, "503"))];
  for (const r of runs) ended(r);
  for (const s of all) {
    const words = JSON.stringify(s);
    assert.ok(s.strip && s.big, s.id);
    if (s.hand === "auto") assert.ok(s.time, s.id);
    if (s.hand === "you") assert.ok(s.buttons.length, s.id);
    assert.equal(s.buttons.filter((b) => b.enter).length <= 1, true, s.id);
    assert.ok(!/終端機|session|trial|SMTC|undefined|NaN|null/.test(words.replace(/"(id|status)":"[^"]*"/g, "")), words);
  }
  for (const s of runs.flatMap((r) => r.screens)) if (s.id !== "T-broken") assert.match(s.money!, /^已經用了 US\$\d+\.\d\d（[\d.]+ 分鐘），最多 US\$4\.20$/);
  // Every trial that costs money says how much before the blue button.
  for (const s of all.filter((x) => /^T-(?!home|E-mic).*-intro$/.test(x.id))) assert.match(s.buttons[0].note!, /US\$\d/);
});

test("E 不合格：停在這裡，不能開始後面的項目，也不錄音；可以重做其中一次", async () => {
  const r = await rehearseLive(one({ state: doneBefore("E"), faults: { mishear: (t) => t.replace("停。", "聽。") } }));
  const end = r.screens.find((s) => s.id === "T-E-bad")!;
  assert.deepEqual(end.buttons.map((b) => b.id), ["redo", "back"]);
  assert.match(end.lines!.join(), /不會請你錄音/);
  // The first call decided it, so the second one did not start.
  assert.equal(r.world.router.calls.length, 1);
  const home = r.screens.at(-1)!;
  assert.deepEqual(home.buttons.map((b) => b.id), ["redo", "back"]);
  ended(r);
});

test("每一種設定沒有好，都用白話說缺什麼；沒有自動再試，也沒有花錢", async () => {
  const r = await rehearseLive(one({ state: doneBefore("V1"), problems: [FakeRouter.missing.shelf()], click: (s) => (/^T-problem/.test(s.id) ? "back" : undefined) }));
  assert.ok(ids(r.screens).includes("T-problem-shelf"));
  assert.equal(r.world.router.calls.length, 0);
  assert.equal(r.screens.filter((s) => s.id === "T-checking").length, 1);
  for (const p of ALL_PROBLEMS) assert.ok(problemScreen(p, "x").lines!.length >= 2, p);
  assert.match(JSON.stringify(problemScreen("openai-or-site", "503")), /OPENAI_LIVE_API_KEY.*LIVE_MONTHLY_MINUTES_SITE/);
});

test("錢不夠做完一項時不能開始；用到上限時鎖住", async () => {
  const little = await rehearseLive(one({ state: { ...doneBefore("V1"), routerMinutes: 80 } }));
  assert.ok(ids(little.screens).includes("T-refused"));
  assert.equal(little.world.router.calls.length, 0);
  const none = await rehearseLive(one({ state: { ...doneBefore("V1"), locked: "總額用完了" } }));
  assert.deepEqual(none.screens[0].buttons.map((b) => b.id), ["back"]);
  assert.match(none.screens[0].lines!.join(), /鎖住/);
  assert.ok(DOLLAR_LIMIT <= 4.2);
});

test("關掉再打開：已經做完的次數不再做；沒有關好的通話先結束", async () => {
  const first = await rehearseLive(one({ click: (s) => (s.id === "T-JK-running" && s.progress!.done === 2 ? "stop" : undefined) }));
  assert.equal(Object.keys(first.state.items.JK!.parts).length, 2);
  ended(first);
  const again = await rehearseLive(one({ state: first.state }));
  assert.equal(again.world.router.calls.length, 3);
  assert.equal(again.state.items.JK!.pass, true);
  const crashed = await rehearseLive(one({ state: { ...first.state, openCalls: [{ callId: "live_x", item: "JK", rate: 1, startedAt: 0, limit: 300 }] } }));
  assert.ok(ids(crashed.screens).indexOf("T-settling") < ids(crashed.screens).indexOf("T-home"));
  ended(crashed);
});

test("通話中按停止：先結束通話，再回到清單；這一次不算，錢算", async () => {
  const r = await rehearseLive(one({ state: doneBefore("V1"), click: (s, n) => (s.id === "T-V1-running" && n === 8 ? "stop" : undefined) }));
  assert.ok(ids(r.screens).includes("T-stopping"));
  assert.equal(r.screens.at(-1)!.id, "T-home");
  assert.deepEqual(r.state.items.V1!.parts, {});
  assert.ok(r.state.items.V1!.minutes > 0);
  assert.equal(r.results.length, 0);
  ended(r);
});

test("router 重新啟動可以晚一點再做", async () => {
  const r = await rehearseLive(one({ state: doneBefore("LR"), click: (s) => (s.id === "T-LR-intro" ? "later" : undefined) }));
  assert.match(r.screens.at(-1)!.big, /看懂投影片/);
});

test("H 不合格：重做只做一次，用比較嚴格的指示，時間短一點，不超過預備", async () => {
  const bad = await rehearseLive(one({ state: doneBefore("H"), faults: { speakAt: [100, 200] } }));
  assert.equal(bad.state.items.H!.pass, false);
  const r = await rehearseLive(one({ state: bad.state, click: (s, n) => (s.id === "T-home" && n === 1 ? "redo" : s.id === "T-redo-item" ? "H" : s.id === "T-redo-part" ? "1a" : undefined) }));
  assert.equal(r.world.router.calls.length, 1);
  assert.ok(r.state.items.H!.minutes - bad.state.items.H!.minutes <= 9.5);
  assert.equal((r.state.items.H!.parts["1a"].data as { strict: boolean }).strict, true);
  assert.ok(r.state.items.H!.parts["1a"].good);
  ended(r);
});

test("D：要聽完並按「只有我的聲音」才算好；錄壞一句只重錄那句", async () => {
  const halfway = await rehearseLive(one({ state: doneBefore("D"), click: (s) => (s.id === "D-listen" ? "back" : undefined) }));
  assert.equal(halfway.state.items.D!.pass, null);
  assert.ok(!halfway.screens.at(-1)!.big.includes("聽講課"));
  // Open it again: only the listening is left.
  const r = await rehearseLive(one({ state: halfway.state, click: (s, n) => (s.id === "D-decide" && n === 1 ? "bad" : s.id === "D-redo" ? "cue" : s.id === "D-which" ? "cue-3" : undefined) }));
  assert.equal(r.screens.find((s) => s.id.startsWith("D-"))!.id, "D-listen");
  assert.ok(!ids(r.screens).includes("D-recording"));
  assert.equal(ids(r.screens).filter((id) => id === "D-cue-wait").length, 1);
  const data = (s: typeof r) => s.state.items.D!.parts.lecture.data as { lecture: string; cues: string[] };
  assert.equal(data(r).lecture, data(halfway).lecture);
  assert.deepEqual(data(r).cues.map((c, i) => c === data(halfway).cues[i]), [true, true, true, false, true, true, true, true, true, true]);
  assert.equal(r.state.items.D!.pass, true);
  assert.equal(r.world.router.calls.length, 0);
});

test("LR：router 停了一下，但是 Vans 沒有按：不算成功", async () => {
  const r = await rehearseLive(one({ state: doneBefore("LR"), click: (s) => (s.id === "T-LR-did" ? "no" : undefined) }));
  assert.equal(r.state.items.LR!.pass, false);
  assert.match(r.results.at(-1)!.why!, /沒有重新啟動/);
});

test("H 停掉以後：還夠錢就用短一點的講課做完；不夠時不擋住 V3", async () => {
  const stopped = (minutes: number) => {
    const state = doneBefore("H");
    state.items.H = { minutes, pass: null, tried: false, parts: {} };
    return state;
  };
  const rest = await rehearseLive(one({ state: stopped(9.9) }));
  assert.equal(rest.state.items.H!.pass, true);
  assert.ok(rest.state.items.H!.minutes < 39.5);
  const none = await rehearseLive(one({ state: stopped(15) }));
  assert.equal(none.world.router.calls.length, 0);
  assert.match(none.screens.at(-1)!.big, /一邊傳螢幕/);
});
