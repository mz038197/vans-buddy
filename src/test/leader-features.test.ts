// The things that the 通話 of CallBuddy can do, on the core with a 組長 and its 組員 (VC-657): 隱私模式, English, 換投影片, 聽寫, 指令紀錄 and the end of a 通話.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { delegation, frontSays, teacherSays, type TimedEvent } from "./fake-call";
import { inCall, ONE_THING } from "./fake-team";

type Words = Awaited<ReturnType<typeof inCall>>;
const EMPTY: TimedEvent[] = [];
/** 組員 `id` starts to do `thing`. */
function startMember(w: Words, id: string, thing: string) {
  assert.equal(w.buddy.toolGate.mayRun(`start-${id}`, "Agent", "", { description: thing }) instanceof Promise, true);
  w.buddy.memberChanged(id, true);
}
const done = (w: Words, text: string, member?: string, about = 1) => w.buddy.say({ kind: "done", text, about, member });
const texts = (w: Words) => w.said().map((s) => s.text).filter(Boolean);

// ---- 通話怎麼結束 ----

test("說「掛斷」：通話馬上結束，組長沒有收到這句話，前台不再說話；掛斷前交代的事照樣送給組長", async () => {
  // The 派工 for 「掛斷」 can come before its words, or not at all.
  for (const bye of [teacherSays(5000, ["夥伴，掛斷吧"]), [...teacherSays(5000, ["掛斷"]), ...delegation(5100, "bye")], [...teacherSays(5000, ["先這樣"]), ...delegation(5700, "bye")]]) {
    const w = await inCall([...ONE_THING, ...bye]);
    await w.to(9000);
    assert.equal(w.calls.started[0].endCalls, 1);
    assert.equal(w.agent.prompts.length, 1);
    assert.match(w.agent.prompts[0], /^老師：幫我打開講義\n/);
    assert.equal(w.f.view.state, "idle");
    assert.equal(w.f.view.bubble, null);
  }
  const w = await inCall([...teacherSays(500, ["幫我打開講義"]), ...delegation(2400, "a"), ...teacherSays(2200, ["掛斷"], { lateMs: 100 })]);
  await w.to(8000);
  assert.equal(w.calls.started[0].endCalls, 1);
  assert.deepEqual(w.agent.prompts.map((text) => text.split("\n")[0]), ["老師：幫我打開講義"]);
});

test("講課的話裡有「掛斷」時不掛斷，有派工時照樣送給組長", async () => {
  const w = await inCall([...teacherSays(500, ["把電話掛斷的動畫打開"]), ...delegation(3000, "a")]);
  await w.to(6000);
  assert.equal(w.calls.started[0].endCalls, 0);
  assert.match(w.agent.prompts[0], /^老師：把電話掛斷的動畫打開\n/);
});

test("前台 20 秒沒說話也沒做事，通話就結束，組員照樣做；前台說話、派工都重新算", async () => {
  const w = await inCall([...ONE_THING, ...frontSays(12_000, "好的。")]);
  await w.to(5000);
  startMember(w, "m1", "打開講義");
  await w.to(12_000 + 450 + 19_900);
  assert.equal(w.calls.started[0].endCalls, 0);
  await w.to(12_000 + 450 + 20_100);
  assert.equal(w.calls.started[0].endCalls, 1);
  assert.deepEqual(w.agent.stopped, []);
  assert.equal(done(w, "講義打開了。", "m1"), TEXT.resultKept);
});

test("接通時響一聲並顯示通話時間；掛斷後收起來", async () => {
  const w = await inCall(EMPTY);
  assert.deepEqual([w.f.view.state, w.f.view.bubble], ["connecting", TEXT.connecting]);
  assert.deepEqual(w.f.log, []);
  await w.to(4000);
  assert.deepEqual(w.f.log, ["cue:start"]);
  assert.deepEqual([w.f.view.state, w.f.view.bubble], ["in-call", "通話中 0:04"]);
  w.buddy.click();
  assert.deepEqual([w.f.view.state, w.f.view.bubble], ["idle", null]);
});

test("電腦睡眠：前台聽不到；醒來太晚時結束通話並說明，不久就醒來時通話繼續", async () => {
  const w = await inCall(EMPTY);
  await w.to(1000);
  w.calls.started[0].emit({ type: "sound", who: "front", on: true });
  w.buddy.computerSleeps();
  assert.equal(w.calls.started[0].hearing, false);
  await w.pass(5000);
  w.buddy.computerWoke();
  assert.equal(w.calls.started[0].hearing, true);
  assert.equal(w.calls.started[0].endCalls, 0);
  // Each report during the sleep can be old.
  w.buddy.computerSleeps();
  await w.pass(44_000);
  w.buddy.computerWoke();
  await w.pass(2000);
  assert.equal(w.calls.started[0].endCalls, 1);
  assert.deepEqual([w.f.view.state, w.f.view.bubble], ["error", TEXT.callSlept]);

  const connecting = await inCall(EMPTY);
  connecting.buddy.computerSleeps();
  connecting.buddy.computerWoke();
  assert.equal(connecting.calls.started[0].endCalls, 1);
  assert.equal(connecting.f.view.bubble, TEXT.callSlept);
});

test("每月上限：router 不讓通話繼續時結束，對話框說原因；接不通時也說原因", async () => {
  const { CallRefused } = await import("../core/ports");
  const w = await inCall(EMPTY);
  await w.to(1000);
  const [call] = w.calls.started;
  call.emit({ type: "sound", who: "front", on: true });
  await w.to(16_000);
  assert.deepEqual([call.reports, call.endCalls], [1, 0]);
  call.report = async () => {
    throw new CallRefused(TEXT.callUserLimit);
  };
  await w.to(31_000);
  assert.equal(call.endCalls, 1);
  assert.deepEqual([w.f.view.state, w.f.view.bubble], ["error", TEXT.callUserLimit]);
  const never = await inCall(EMPTY);
  never.calls.started[0].emit({ type: "ended", problem: TEXT.callUserLimit });
  assert.deepEqual([never.f.view.state, never.f.view.bubble], ["error", TEXT.callUserLimit]);
  await never.pass(8100);
  assert.deepEqual([never.f.view.state, never.f.view.bubble], ["idle", null]);
});
