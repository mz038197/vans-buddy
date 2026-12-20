// VC-329: trial E once more, only what is missing, and never more than Vans agreed to. All times here are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorldFaults } from "../trial/live/fake-world";
import { EVERY_LIVE_SCREEN, one, rehearseLive, retestState } from "../trial/live/live-rehearsal";
import { judge } from "../trial/live/judge";
import { Money, type LiveState } from "../trial/live/money";
import { RETEST_MINUTES } from "../trial/live/plan";
import { prepareRetest, type Transcript } from "../trial/live/retest";
import type { TalkData } from "../trial/live/scripts";
import { Talk } from "../trial/live/talk";
import { SENTENCES } from "../trial/live/words";

const ROOM: WorldFaults = { echoMs: 100, noiseMs: 2500, answerMs: 900, workMs: 700, resultMs: 2000, readMs: 1500 };
const ids = (r: { screens: { id: string }[] }) => r.screens.map((s) => s.id).filter((id, i, all) => id !== all[i - 1]);
const used = (s: LiveState) => s.items.E!.minutes - s.retest!.from;
const lines = (s: LiveState, part: string) => (s.items.E!.parts[part].data as TalkData).lines;

test("再打開：直接到補念 5 句，再到第二次 20 句，然後停；沒有重做別的，也沒有下一項", async () => {
  const before = retestState();
  const r = await rehearseLive({ state: before, faults: ROOM, click: (s) => (s.id === "T-home" ? "back" : undefined) });
  assert.equal(r.screens[0].id, "T-E-retest-intro");
  assert.equal(r.screens[0].big, "接著做：補念 5 句");
  const shown = r.screens.filter((s) => s.id === "T-E-say").map((s) => s.huge).filter((h, i, all) => h !== all[i - 1]);
  assert.deepEqual(shown.map((h) => `${h}。`), [...[2, 5, 7, 9, 19].map((i) => SENTENCES[0][i].say), ...SENTENCES[1].map((s) => s.say)]);
  assert.equal(r.world.router.calls.length, 2);
  assert.ok(used(r.state) <= RETEST_MINUTES, String(used(r.state)));
  assert.deepEqual(r.results.map((x) => `${x.item} ${x.pass}`), ["E true", "FG true"]);
  assert.ok(r.results[0].lines.includes("正確 39/40 句"), r.results[0].lines.join("\n"));
  // The 15 sentences and the score of the voice are the old ones.
  assert.deepEqual(lines(r.state, "1")[0], lines(before, "1")[0]);
  assert.equal((r.state.items.E!.parts["1"].data as TalkData).score, 4);
  assert.deepEqual(r.state.items.JK, before.items.JK);
  assert.ok(!ids(r).includes("T-E-score"));
  const home = r.screens.at(-1)!;
  assert.deepEqual(home.buttons.map((b) => b.label), ["回到選單"]);
  assert.match(home.lines!.join(), /再問過你/);
  // Also after the program opens again.
  const later = await rehearseLive({ state: r.state, click: () => "back" });
  assert.equal(later.screens[0].id, "T-home");
  assert.equal(later.world.router.calls.length, 0);
});

test("「來不及念」：那一句再念一次，不算念錯，時間也在 6.5 分鐘裡", async () => {
  let asked = 0;
  const r = await rehearseLive(one({ state: retestState(), faults: { ...ROOM, mishear: (t) => (/PowerPoint/.test(t) && asked < 1 ? "夥伴，" : t) }, click: (s) => (/^T-E-review/.test(s.id) && ++asked === 1 ? "late" : undefined) }));
  const review = r.screens.find((s) => /^T-E-review/.test(s.id))!;
  assert.deepEqual(review.buttons.map((b) => b.label).slice(-2), ["是我念錯了", "來不及念"]);
  assert.equal(r.world.router.calls.length, 3);
  assert.ok(lines(r.state, "1")[7].ok);
  assert.equal(r.state.items.E!.pass, true);
  assert.ok(used(r.state) <= RETEST_MINUTES, String(used(r.state)));
});

test("一直念不到：6.5 分鐘到了就停，說時間不夠，不說念錯", async () => {
  const r = await rehearseLive(one({ state: retestState(), faults: { ...ROOM, readMs: 11_000 } }));
  assert.ok(used(r.state) <= RETEST_MINUTES, String(used(r.state)));
  assert.ok(used(r.state) > 5.5);
  assert.equal(r.state.items.E!.pass, null);
  assert.match(r.results[0].open!, /時間不夠，還有 \d+ 句沒有念到，不算念錯/);
  // The list says the same as the result: not a failure.
  const row = r.screens.at(-1)!.table!.find((x) => x.name === "聽懂中文、派對工作")!;
  assert.equal(row.words, "做到一半");
  assert.equal(r.screens.at(-2)!.id, "T-E-open");
  assert.deepEqual(r.screens.at(-2)!.buttons.map((b) => b.label), ["先休息，回到清單"]);
  const again = await rehearseLive({ state: r.state, click: () => "back" });
  assert.equal(again.world.router.calls.length, 0);
});

test("按停止再打開：念對的留著，用掉的時間也算，合起來還是不超過 6.5 分鐘", async () => {
  let says = 0;
  const first = await rehearseLive(one({ state: retestState(), faults: ROOM, click: (s) => (s.id === "T-E-say" && s.big.startsWith("第 4 句") && !says++ ? "stop" : s.id === "T-home" ? "back" : undefined) }));
  assert.equal(first.state.items.E!.tried, false);
  assert.equal(lines(first.state, "1").filter((l) => l.missed).length, 2);
  assert.ok(used(first.state) > 0.3);
  const r = await rehearseLive(one({ state: first.state, faults: ROOM }));
  assert.ok(used(r.state) <= RETEST_MINUTES, String(used(r.state)));
  assert.equal(r.state.items.E!.pass, true, JSON.stringify(r.results));
});

test("「停」真的錯了：不做第二次，也不能重做", async () => {
  const r = await rehearseLive(one({ state: retestState(), faults: { ...ROOM, mishear: (t) => t.replace("停。", "聽。") } }));
  assert.equal(r.world.router.calls.length, 1);
  assert.equal(r.state.items.E!.pass, false);
  assert.deepEqual(r.screens.find((s) => s.id === "T-E-bad")!.buttons.map((b) => b.id), ["back"]);
});

test("按停止以前做錯的「停」留著：再打開時先問 Vans，不會當成沒念到", async () => {
  const faults: WorldFaults = { ...ROOM, mishear: (t) => t.replace("停。", "聽。") };
  const first = await rehearseLive(one({ state: retestState(), faults, click: (s) => (s.id === "T-E-say" && s.big.startsWith("第 4 句") ? "stop" : s.id === "T-home" ? "back" : undefined) }));
  assert.equal(lines(first.state, "1")[5].wrong, true);
  const r = await rehearseLive(one({ state: first.state, faults }));
  assert.equal(r.screens[0].id, "T-E-review-wrong");
  assert.equal(r.state.items.E!.pass, false);
  assert.equal(r.world.router.calls.length, 0);
});

test("問問題時視窗關掉：念過的句子已經存好，再打開時接著問", async () => {
  // The state that the file has at the first question.
  let file = retestState();
  let saved = file;
  const faults: WorldFaults = { ...ROOM, mishear: (t) => t.replace("天氣", "氣溫") };
  await rehearseLive(one({ state: file, faults, stored: (s) => void (file = s), click: (s) => void (s.id === "T-E-review-unsure" && (saved = file)) }));
  assert.ok(lines(saved, "2").every((l) => !l.missed));
  const r = await rehearseLive(one({ state: saved, faults }));
  assert.equal(r.screens[0].id, "T-E-review-unsure");
  assert.equal(r.world.router.calls.length, 0, "nothing to read again");
  assert.equal(r.state.items.E!.pass, true);
});

test("沒有接通：說清楚，再按「開始」可以接著念；時間照樣算", async () => {
  const faults: WorldFaults = { ...ROOM, noConnection: true };
  let readies = 0;
  const r = await rehearseLive(one({ state: retestState(), faults, click: (s) => {
    if (s.id === "T-E-retest-again" && ++readies === 2) faults.noConnection = false;
    return undefined;
  } }));
  const again = r.screens.filter((s) => s.id === "T-E-retest-again");
  assert.match(again[1].lines![0], /沒有接通/);
  assert.equal(r.world.router.calls.length, 3);
  assert.equal(r.state.items.E!.pass, true, JSON.stringify(r.results));
  assert.ok(used(r.state) <= RETEST_MINUTES, String(used(r.state)));
});

test("router 算的比這個檔案多：6.5 分鐘照 router 的算；第二次沒有時間念時說清楚", async () => {
  const state = retestState();
  state.routerMinutes += 6.3;
  assert.ok(Math.abs(new Money({ load: () => state, save: () => {} }).retestMinutesLeft() - 0.2) < 0.01);
  const r = await rehearseLive(one({ state, faults: ROOM }));
  assert.equal(r.world.router.calls.length, 0);
  assert.equal(r.results[0].pass, null);
  assert.equal(r.results[0].open, "時間不夠，第二次 20 句還沒有念，不算念錯");
});

test("沒有字的派工晚到：畫面上是下一句，但是沒有人說話，所以算上一句；有人說話就算這一句", () => {
  const talk = new Talk();
  talk.turns.push({ at: 1000, say: "夥伴，打開檔案。" }, { at: 20_000, say: "夥伴，停。" });
  talk.sounds.teacher.push({ start: 2000, end: 4000 }, { start: 20_300, end: 20_440 });
  assert.equal(talk.wordsOfWork(21_500, 0, -1).turn, 0);
  talk.sounds.teacher.push({ start: 20_700, end: 21_600 });
  assert.equal(talk.wordsOfWork(22_000, 0, -1).turn, 1);
});

test("重測的畫面都在截圖的清單裡", async () => {
  const all = (await Promise.all(EVERY_LIVE_SCREEN.map(rehearseLive))).flatMap((r) => r.screens.map((s) => s.id));
  for (const id of ["T-E-retest-intro", "T-E-retest-again", "T-E-retest-second", "T-E-again", "T-E-open"]) assert.ok(all.includes(id), id);
});

test("記錄檔的修改：沒有字也沒有派工的句子要補念，其他的留著，速度重新算", () => {
  // Two seconds between the clock of the words and the clock of the sounds. The sound of sentence 1 begins as noise.
  const t: Transcript = { teacher: [], front: [], sounds: { teacher: [], front: [] }, jobs: [] };
  const say = SENTENCES[0].map((s) => s.say);
  const old = say.map((text, i) => {
    if (i === 2) return { say: text, heard: "", did: "", ok: false, wrong: true, slip: false };
    const start = 10_000 * i + 4000;
    t.teacher.push({ text, startMs: start, endMs: start + 2000, at: start + 4900 });
    t.sounds.teacher.push({ start: i ? start + 2000 : 0, end: start + 4000 }, { start: start + 4500, end: start + 4560 });
    t.sounds.front.push({ start: start + 5500, end: start + 5800 });
    t.jobs.push({ at: start + 5000, heard: text, rule: SENTENCES[0][i].rule ?? null, task: i === 12 ? "找 Rainy 檔案" : text, asked: true, turn: -1, answeredAt: null });
    return { say: text, heard: text, did: i ? text : "", ok: i !== 0 && i !== 12, slip: false };
  });
  const state = retestState();
  delete state.retest;
  state.items.E = { minutes: 3, pass: false, tried: true, parts: { "1": { good: false, data: { ...(state.items.E!.parts["1"].data as TalkData), lines: old } } } };
  const next = prepareRetest(state, t);
  const done = lines(next, "1");
  assert.equal(done[0].ok, true, "the work was there, so the sentence was right");
  assert.equal(done[12].ok, false);
  assert.deepEqual(done.flatMap((l, i) => (l.missed ? [i] : [])), [2]);
  assert.ok(done.every((l) => l.missed || l.wait === 1.5), JSON.stringify(done.map((l) => l.wait)));
  assert.deepEqual([next.items.E!.tried, next.items.E!.pass, next.retest!.from, next.retest!.minutes], [false, null, 3, 6.5]);
  assert.equal(judge("E", next.items.E!).pass, null);
  assert.throws(() => prepareRetest(next, t));
});
