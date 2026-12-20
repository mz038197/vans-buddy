// 新版（通話）, the first part (VC-336): the switch, and a 通話 that a click on the 夥伴圖案 starts and ends.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBuddy } from "../core/buddy-core";
import type { Speaker } from "../core/ports";
import { noCallYet } from "../main/no-call";
import { SettingsStore } from "../main/settings";
import { frontSays, inAnyOrder, makeCallFakes, MESSY, teacherSays, type CallPlan, type TimedEvent } from "./fake-call";
import { flush } from "./fakes";

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---- 新版開關 ----

test("新版開關預設關閉；舊設定檔沒有它，或值壞掉時，也是關閉", (t) => {
  const dir = tempDir(t);
  assert.equal(new SettingsStore(dir).load().newVersion, false);
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ privacyMode: true }));
  assert.equal(new SettingsStore(dir).load().newVersion, false);
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ newVersion: "yes" }));
  assert.equal(new SettingsStore(dir).load().newVersion, false);
});

test("開關關著：點圖案是舊的聽取，不開始通話", () => {
  const f = makeCallFakes();
  createBuddy(false, f.ports).click();
  assert.equal(f.view.state, "listening");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
  assert.equal(f.calls.started.length, 0);
});

test("改開關以後，開著的夥伴不換核心；重新開啟才換", (t) => {
  const settings = new SettingsStore(tempDir(t));
  const f = makeCallFakes();
  const running = createBuddy(settings.load().newVersion, f.ports);
  settings.update({ newVersion: true });
  running.click();
  assert.equal(f.view.state, "listening");
  const g = makeCallFakes();
  createBuddy(settings.load().newVersion, g.ports).click();
  assert.equal(g.view.state, "connecting");
  assert.equal(g.calls.started.length, 1);
});

// ---- 點圖案開始和結束 ----

/** The 新版 at rest, with a 通話 that connects after 1.7 seconds unless the test says otherwise. */
function newBuddy(call: CallPlan = {}) {
  const f = makeCallFakes({ call: { connectMs: 1700, ...call } });
  return { ...f, buddy: createBuddy(true, f.ports) };
}
const MINUTE = 60_000;

test("點圖案：先「正在接通」，沒有聲音；接通後才播一聲，然後是通話中的樣子和通話時間", () => {
  const { buddy, clock, view, log } = newBuddy();
  buddy.click();
  assert.equal(view.state, "connecting");
  assert.equal(view.bubble, "正在接通…");
  clock.advance(1699);
  assert.equal(view.state, "connecting");
  assert.deepEqual(log, []);
  clock.advance(1);
  assert.equal(view.state, "in-call");
  assert.equal(view.bubble, "通話中 0:00");
  assert.deepEqual(log, ["cue:start"]);
});

test("通話時間每秒更新，從接通開始算；前台一直有說話時，很長的通話也不會自己結束", () => {
  const script = Array.from({ length: 300 }, (_, i) => frontSays(i * 15_000, "好。")).flat();
  const { buddy, clock, view, log, calls } = newBuddy({ script });
  buddy.click();
  clock.advance(1700 + 999);
  assert.equal(view.bubble, "通話中 0:00");
  clock.advance(1);
  assert.equal(view.bubble, "通話中 0:01");
  clock.advance(64_000);
  assert.equal(view.bubble, "通話中 1:05");
  clock.advance(64 * MINUTE);
  assert.equal(view.bubble, "通話中 1:05:05");
  assert.equal(view.state, "in-call");
  assert.equal(calls.started[0].endCalls, 0);
  assert.deepEqual(log, ["cue:start"]);
});

test("通話中再點就結束：回到待命，對話框收起來，時間不再走", () => {
  const { buddy, clock, view, calls } = newBuddy();
  buddy.click();
  clock.advance(5000);
  buddy.click();
  assert.equal(view.state, "idle");
  assert.equal(view.bubble, null);
  clock.advance(MINUTE);
  assert.equal(view.bubble, null);
  assert.equal(calls.started.length, 1);
  assert.equal(calls.started[0].endCalls, 1);
});

test("接通以前再點就取消：通話照樣結束，晚到的接通不播聲音、不改樣子", () => {
  const { buddy, clock, view, log, calls } = newBuddy();
  buddy.click();
  clock.advance(700);
  buddy.click();
  assert.equal(view.state, "idle");
  assert.equal(view.bubble, null);
  clock.advance(MINUTE);
  assert.equal(view.state, "idle");
  assert.deepEqual(log, []);
  assert.equal(calls.started[0].endCalls, 1);
});

test("取消後馬上再點是新的通話；舊通話晚到的事件不影響新的", () => {
  const { buddy, clock, view, log, calls } = newBuddy();
  buddy.click();
  clock.advance(1000);
  buddy.click();
  buddy.click();
  clock.advance(700); // the first 通話 connects now
  assert.equal(view.state, "connecting");
  calls.started[0].emit({ type: "ended" });
  assert.equal(view.state, "connecting");
  clock.advance(1000);
  assert.equal(view.state, "in-call");
  assert.deepEqual(log, ["cue:start"]);
  assert.deepEqual(calls.started.map((c) => c.endCalls), [1, 0]);
});

test("另一邊先結束通話：回到待命，也只結束一次；之後的點擊是新的通話", () => {
  const { buddy, clock, view, calls } = newBuddy();
  buddy.click();
  clock.advance(5000);
  calls.started[0].emit({ type: "ended" });
  calls.started[0].emit({ type: "ended" });
  assert.equal(view.state, "idle");
  assert.equal(view.bubble, null);
  assert.equal(calls.started[0].endCalls, 1);
  buddy.click();
  assert.equal(view.state, "connecting");
  assert.deepEqual(calls.started.map((c) => c.endCalls), [1, 0]);
});

test("通話不能開始時，用白話說原因，然後回到待命；還在顯示時也可以再點", () => {
  const { buddy, clock, view, log, calls } = newBuddy({ connectMs: null });
  buddy.click();
  calls.started[0].emit({ type: "ended", problem: "網路不通，請檢查網路。" });
  assert.equal(view.state, "error");
  assert.equal(view.bubble, "網路不通，請檢查網路。");
  assert.deepEqual(log, []);
  assert.equal(calls.started[0].endCalls, 1);
  clock.advance(4000);
  buddy.click();
  clock.advance(4000); // the time of the error is over
  assert.equal(view.state, "connecting");
  assert.equal(view.bubble, "正在接通…");
  calls.started[1].emit({ type: "ended", problem: "網路不通，請檢查網路。" });
  clock.advance(8000);
  assert.equal(view.state, "idle");
  assert.equal(view.bubble, null);
});

test("真的夥伴還沒有接上通話：打開新版點圖案，用白話說通話還不能用", async () => {
  const f = makeCallFakes();
  const buddy = createBuddy(true, { ...f.ports, call: noCallYet });
  buddy.click();
  await flush();
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "通話功能還沒做好，現在不能用。要下指令時，請在設定關掉「新版（通話）」，再重新開啟夥伴。");
  assert.deepEqual(f.log, []);
});

// ---- 假通話要夠亂 (VC-329 經驗 20) ----

/** Run one 假通話 without a 夥伴. Returns each event with the time of its arrival, counted from `connected`. */
function arrivals(script: TimedEvent[], connectMs = 1700) {
  const { clock, calls } = makeCallFakes({ call: { connectMs, script } });
  const got: TimedEvent[] = [];
  calls.start((event) => got.push({ at: clock.now() - connectMs, event }));
  clock.advance(MINUTE);
  return got;
}
const wordsOf = (got: TimedEvent[], who: Speaker) =>
  got.flatMap(({ at, event }) => (event.type === "words" && event.who === who ? [{ at, text: event.text, startMs: event.startMs, endMs: event.endMs }] : []));
const delegationsOf = (got: TimedEvent[]) => got.flatMap(({ at, event }) => (event.type === "delegation" ? [{ at, id: event.id }] : []));

test("假通話：一句話切成好幾段，句首和句尾有只有空白的片段，字大約晚 1 秒到", () => {
  const words = wordsOf(arrivals(teacherSays(2000, ["夥伴，幫我打開", "水果", "簡報"])), "teacher");
  assert.deepEqual(words.map((w) => w.text), [" ", "夥伴，幫我打開", "水果", "簡報", " "]);
  assert.equal(words[1].startMs, 2000);
  for (const w of words) assert.equal(w.at - w.endMs, 1000);
  for (let i = 1; i < words.length; i++) assert.ok(words[i].startMs >= words[i - 1].endMs, "the pieces follow each other");
});

test("假通話：沒有標點、「夥伴,停」和「。夥伴停」都照寫的送出", () => {
  for (const text of ["夥伴停", "夥伴,停", "。夥伴停"])
    assert.deepEqual(wordsOf(arrivals(teacherSays(500, [text], { blanks: false })), "teacher").map((w) => w.text), [text]);
});

test("假通話：字比派工晚到；派工完全沒有字；同一句話有兩個派工", () => {
  const late = arrivals(MESSY.lateWords);
  assert.ok(delegationsOf(late)[0].at < wordsOf(late, "teacher")[0].at);
  const none = arrivals(MESSY.noWords);
  assert.equal(delegationsOf(none).length, 1);
  assert.deepEqual(wordsOf(none, "teacher"), []);
  const twice = arrivals(MESSY.twoDelegations);
  assert.equal(wordsOf(twice, "teacher").map((w) => w.text).join("").trim(), "夥伴，把燈箱關掉");
  assert.equal(new Set(delegationsOf(twice).map((d) => d.id)).size, 2);
});

test("假通話：夥伴說話後 0.2 到 0.4 秒，老師那邊出現一樣的字", () => {
  const got = arrivals(MESSY.echo);
  const [front] = wordsOf(got, "front");
  const [echo] = wordsOf(got, "teacher");
  assert.equal(echo.text, front.text);
  assert.ok(echo.at - front.endMs >= 200 && echo.at - front.endMs <= 400);
});

test("假通話：接通以前就有雜音", () => {
  const got = arrivals(MESSY.noiseBeforeConnected);
  assert.deepEqual(got.map(({ event }) => event.type), ["sound", "sound", "connected"]);
  assert.ok(got[0].at < 0);
});

test("假通話：先說「好」，2 到 4 秒後才說結果", () => {
  const got = arrivals(MESSY.okThenResult);
  const [work] = delegationsOf(got);
  const [ok, result] = wordsOf(got, "front");
  assert.equal(ok.text, "好。");
  assert.ok(result.startMs - work.at >= 2000 && result.startMs - work.at <= 4000);
});

test("假通話：事件的順序不固定，但是內容和說話的時間不變；同一個種子每次都一樣", () => {
  const order = (seed: number) => arrivals(inAnyOrder(MESSY.okThenResult, seed)).map(({ event }) => JSON.stringify(event));
  const orders = [1, 2, 3, 4, 5].map(order);
  assert.ok(new Set(orders.map((o) => o.join())).size > 1);
  for (const o of orders) assert.deepEqual([...o].sort(), [...order(1)].sort());
  assert.deepEqual(order(3), order(3));
});

test("每一種亂的通話都不影響開始和結束：只響一聲、一直在通話中、只結束一次", () => {
  for (const [name, script] of Object.entries(MESSY))
    for (const seed of [1, 2, 3]) {
      const { buddy, clock, view, log, calls } = newBuddy({ script: inAnyOrder(script, seed) });
      buddy.click();
      clock.advance(1699);
      assert.equal(view.state, "connecting", name);
      clock.advance(1 + 6000);
      assert.equal(view.state, "in-call", name);
      assert.equal(view.bubble, "通話中 0:06", name);
      buddy.click();
      clock.advance(MINUTE);
      assert.equal(view.state, "idle", name);
      assert.deepEqual(log, ["cue:start"], name);
      assert.equal(calls.started[0].endCalls, 1, name);
    }
});
