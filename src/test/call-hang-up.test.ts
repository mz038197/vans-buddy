// 新版（通話）: the teacher says 「掛斷」 or 「先這樣」 , or the 前台 does nothing for 20 seconds (VC-340). In a messy 假通話.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import { IdleRule } from "../core/idle-rule";
import { delegation, frontSays, frontSaysWithEcho, inAnyOrder, makeCallFakes, sound, teacherSays, type TimedEvent } from "./fake-call";
import { FakeClock } from "./fakes";

/** Start a 通話 that is connected now, and that gets the events of `script`. */
function inCall(script: TimedEvent[] = []) {
  const f = makeCallFakes({ call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  buddy.click();
  f.clock.advance(1700);
  return { ...f, buddy, call: f.calls.started[0] };
}
/** Is the 通話 over `ms` after it connected? Also checks that its end is complete and happens one time. */
function endsWithin(script: TimedEvent[], ms = 8000): boolean {
  const { clock, view, call } = inCall(script);
  clock.advance(ms);
  assert.equal(view.state, call.endCalls ? "idle" : "in-call");
  assert.ok(call.endCalls <= 1);
  return call.endCalls === 1;
}

// ---- 固定規則 ----

test("說「掛斷」「先這樣」或 hang up，通話就結束，不等派工；對話框收起來，也不再出聲", () => {
  for (const said of ["掛斷。", "先這樣。", "Hang up."]) {
    const { clock, view, log, call } = inCall(teacherSays(1000, [said]));
    clock.advance(5000);
    assert.equal(call.endCalls, 1, said);
    assert.equal(view.state, "idle", said);
    assert.equal(view.bubble, null, said);
    clock.advance(60_000);
    assert.equal(call.endCalls, 1, said);
    assert.deepEqual(log, ["cue:start"], said);
  }
});

test("講課的話裡有這些詞時，不會掛斷", () => {
  for (const said of [
    ["我們先掛斷電話，再打一次"],
    ["掛斷", "電話以後", "要記下來"],
    ["先這樣做，再看下一題"],
    ["先這樣", "寫，", "等一下", "再改"],
    ["他說了掛斷"],
    ["Do not hang up", " on me"],
  ])
    assert.equal(endsWithin(teacherSays(1000, said)), false, said.join("|"));
});

test("前面有「夥伴」「請」「先」「好」，後面有「吧」「了」，沒有標點或切成好幾段，都照樣掛斷", () => {
  for (const said of [
    ["夥伴，掛斷"], ["夥伴掛斷"], ["夥伴", ",掛", "斷"], ["。夥伴", "掛斷"], ["好", "，夥伴，請", "掛斷吧。"],
    ["先掛斷了"], ["好，先", "這", "樣", "吧"], ["夥伴", "先這樣了"], ["夥伴，", "hang", " up"], ["伙伴，挂断"], ["先这样"],
  ])
    for (const blanks of [true, false]) assert.equal(endsWithin(teacherSays(1000, said, { blanks })), true, `${said.join("|")} ${blanks}`);
});

test("用說話的時間分句，不看收到的順序", () => {
  const script = [...teacherSays(500, ["今天講", "三角形"]), ...teacherSays(3000, ["夥伴", "，掛", "斷"]), ...delegation(4600)];
  for (let seed = 1; seed <= 20; seed++) assert.equal(endsWithin(inAnyOrder(script, seed), 9000), true, `seed ${seed}`);
  // 0.7 s of quiet makes a new sentence. Less does not: this is one sentence.
  assert.equal(endsWithin([...teacherSays(500, ["電話"]), ...teacherSays(1100, ["掛斷"])]), false);
  assert.equal(endsWithin([...teacherSays(500, ["電話"]), ...teacherSays(1700, ["掛斷"])]), true);
});

test("老師說完「掛斷」馬上開始講課，照樣掛斷", () => {
  const lecture = Array.from({ length: 20 }, () => "我們來看");
  assert.equal(endsWithin([...teacherSays(1000, ["掛斷"]), ...teacherSays(2200, lecture)], 4000), true);
});

// ---- 喇叭的回音 ----

test("前台自己說的「掛斷」傳回麥克風，通話不結束", () => {
  for (const said of ["掛斷。", "要掛斷嗎？", "先這樣。", "好，先這樣吧。"])
    for (const afterMs of [200, 400, 900])
      for (let seed = 0; seed <= 5; seed++) {
        const script = frontSaysWithEcho(1000, said, afterMs);
        assert.equal(endsWithin(seed ? inAnyOrder(script, seed) : script), false, `${said} ${afterMs} seed ${seed}`);
      }
});

test("回音只剩一部分，而且晚一點：前台說「要我掛斷嗎」，麥克風只收到「掛斷」，通話不結束", () => {
  // The voice of the 前台 is from 1000 to 2050.
  const script = (startMs: number) => [...frontSays(1000, "要我掛斷嗎？好"), ...teacherSays(startMs, ["掛", "斷"])];
  assert.equal(endsWithin(script(1600)), false);
  assert.equal(endsWithin(script(3000)), false);
  // More than 1 second after the 前台: this is the teacher.
  assert.equal(endsWithin(script(3200)), true);
});

test("前台說別的話時，老師說「掛斷」會結束，也和回音混在一起時", () => {
  const front = "水果簡報已經打開了，現在是第一頁。";
  assert.equal(endsWithin([...frontSays(1000, front), ...teacherSays(1800, ["掛", "斷"])]), true);
  // The echo of the start, and then the teacher, with no break between them.
  assert.equal(endsWithin([...frontSays(1000, front), ...teacherSays(1200, ["水果簡報", "已經", "掛斷"])]), true);
  assert.equal(endsWithin([...frontSays(1000, front), ...teacherSays(1200, ["水果簡報已經掛斷"])]), true);
  // The teacher, and then the echo.
  assert.equal(endsWithin([...teacherSays(1000, ["掛斷"]), ...frontSays(1350, "好。"), ...teacherSays(1400, ["好"])]), true);
  // The 前台 uses a part of the words, but it did not say the command.
  assert.equal(endsWithin([...frontSays(1000, "我先這個做好"), ...teacherSays(1300, ["先這樣"])]), true);
});

test("老師先說「掛斷」，前台跟著說「掛斷」，照樣結束", () => {
  assert.equal(endsWithin([...teacherSays(1000, ["掛斷"]), ...frontSays(1400, "好，掛斷。")]), true);
  assert.equal(endsWithin([...teacherSays(1000, ["掛斷"]), ...frontSays(1100, "掛斷了。")]), true);
});

// ---- 20 秒沒事 ----

test("接通後前台 20 秒沒說話也沒做事，通話就結束", () => {
  const { clock, view, call } = inCall();
  clock.advance(19_999);
  assert.equal(view.state, "in-call");
  clock.advance(1);
  assert.equal(view.state, "idle");
  assert.equal(view.bubble, null);
  assert.equal(call.endCalls, 1);
  clock.advance(60_000);
  assert.equal(call.endCalls, 1);
});

test("麥克風一直有聲音，老師也一直講課，但是前台沒有動作：最多多等 10 秒，30 秒結束", () => {
  const lecture = Array.from({ length: 12 }, (_, i) => teacherSays(i * 2500, ["我們來看", "這個圖"])).flat();
  const { clock, call } = inCall([...sound("teacher", 0, 60_000), ...lecture]);
  clock.advance(29_999);
  assert.equal(call.endCalls, 0);
  clock.advance(1);
  assert.equal(call.endCalls, 1);
});

/** When does the 通話 end, in ms after it connected? */
function endsAt(script: TimedEvent[]): number {
  const { clock, call } = inCall(script);
  let ms = 0;
  for (; !call.endCalls && ms < 60_000; ms += 100) clock.advance(100);
  return ms;
}

test("第 18 秒開始說、第 22 秒說完、第 24 秒派工：不掛斷，從派工重新算 20 秒", () => {
  assert.equal(endsAt([...sound("teacher", 18_000, 22_000), ...delegation(24_000)]), 44_000);
});

test("第 18 秒開始說、第 22 秒說完，但是沒有派工：安靜 3 秒後掛斷", () => {
  assert.equal(endsAt(sound("teacher", 18_000, 22_000)), 25_000);
});

test("第 19 秒剛說完、第 21 秒派工：不掛斷，從派工重新算 20 秒", () => {
  assert.equal(endsAt([...sound("teacher", 17_000, 19_000), ...delegation(21_000)]), 41_000);
});

test("老師說話很早就結束：照舊 20 秒掛斷", () => {
  assert.equal(endsAt(sound("teacher", 5000, 17_000)), 20_000);
});

test("多等的時候前台開口：不掛斷，從前台說完重新算 20 秒", () => {
  assert.equal(endsAt([...sound("teacher", 18_000, 22_000), ...frontSays(23_000, "打開了。")]), 43_600);
});

test("20 秒從前台說完，或從派工算起；前台說很久時不算", () => {
  const long = "三".repeat(200); // 30 seconds
  for (const [name, script, last] of [
    ["說話", frontSays(15_000, "打開了。"), 15_600],
    ["說很久", frontSays(5000, long), 35_000],
    ["派工", delegation(12_000), 12_000],
  ] as [string, TimedEvent[], number][]) {
    const { clock, call } = inCall(script);
    clock.advance(last + 19_999);
    assert.equal(call.endCalls, 0, name);
    clock.advance(1);
    assert.equal(call.endCalls, 1, name);
  }
});

test("一直有動作的長通話不會被結束", () => {
  const script = Array.from({ length: 360 }, (_, i) => (i % 2 ? frontSays(i * 19_000, "好。") : delegation(i * 19_000))).flat();
  const { clock, view, call } = inCall(inAnyOrder(script, 7));
  clock.advance(359 * 19_000);
  assert.equal(view.state, "in-call");
  assert.equal(call.endCalls, 0);
});

test("上一次通話的時間和沒說完的話，不影響下一次通話", () => {
  const { buddy, clock, view, calls } = inCall(teacherSays(1000, ["掛斷"]));
  clock.advance(2400); // 「掛斷」 came, but its sentence is not complete yet
  calls.plan = { connectMs: 1700 };
  buddy.click();
  buddy.click();
  clock.advance(1700 + 19_999);
  assert.equal(view.state, "in-call");
  clock.advance(1);
  assert.equal(view.state, "idle");
  assert.deepEqual(calls.started.map((c) => c.endCalls), [1, 1]);
});

test("20 秒規則可以暫停；每個原因都放開後，重新算 20 秒", () => {
  const clock = new FakeClock();
  let over = 0;
  const rule = new IdleRule(clock, () => over++);
  rule.restart();
  clock.advance(15_000);
  rule.pause("dictation");
  clock.advance(60_000);
  // The 前台 speaks and stops during the 聽寫. The 聽寫 still goes on.
  rule.pause("front");
  rule.resume("front");
  rule.restart();
  clock.advance(60_000);
  assert.equal(over, 0);
  rule.resume("dictation");
  clock.advance(19_999);
  assert.equal(over, 0);
  clock.advance(1);
  assert.equal(over, 1);
});

// ---- buddy.log ----

test("每次掛斷，記錄多一行原因；沒有老師說的話", () => {
  const reasons = (script: TimedEvent[], act: (w: ReturnType<typeof inCall>) => void) => {
    const w = inCall(script);
    act(w);
    assert.equal(w.call.endCalls, 1);
    return w.logLines.filter((line) => line.startsWith("call ends:"));
  };
  assert.deepEqual(reasons([], ({ buddy }) => buddy.click("picture")), ["call ends: click on the picture"]);
  assert.deepEqual(reasons([], ({ buddy }) => buddy.click("earphone key")), ["call ends: earphone key"]);
  assert.deepEqual(reasons([], ({ buddy }) => (buddy.wakeKeyDown(), buddy.wakeKeyUp())), ["call ends: wake key"]);
  assert.deepEqual(reasons(teacherSays(1000, ["先這樣。"]), ({ clock }) => clock.advance(5000)), ["call ends: the teacher said it"]);
  assert.deepEqual(reasons([], ({ clock }) => clock.advance(20_000)), ["call ends: the 前台 did nothing for 20 seconds"]);
  assert.deepEqual(reasons([], ({ buddy }) => void buddy.newConversation()), ["call ends: new conversation"]);
  assert.deepEqual(reasons([], ({ call }) => call.emit({ type: "ended", problem: "通話斷線了" })), ["call ends: 通話斷線了"]);
  assert.deepEqual(reasons([], ({ call }) => call.emit({ type: "ended" })), ["call ends: the 夥伴 ends"]);
});
