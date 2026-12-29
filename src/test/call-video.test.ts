// 新版（通話）: 視訊 of a screen (ADR 0011 「視訊」, VC-765). Everything is fake: the 通話, the 組長 and the screens. No image goes anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontInstructions } from "../core/front";
import { createBuddy } from "../core/buddy-core";
import type { VideoSource } from "../core/ports";
import { TEXT } from "../core/text";
import { LEAD_RULES, MEMBER_RULES } from "../main/team-rules";
import { delegation, frontSays, makeCallFakes, sound, teacherSays, type TimedEvent } from "./fake-call";
import { inCall, ONE_THING, staysOn } from "./fake-team";

const ONE: VideoSource = { id: "11", name: "螢幕 1", place: "左上角 (0, 0)，1920×1080" };
const TWO: VideoSource = { id: "22", name: "螢幕 2", place: "左上角 (1920, 0)，2880×1800" };

/** A 通話 that is connected, and that sends screen 2. */
async function sending(script: TimedEvent[] = []) {
  const w = await inCall([...script, ...staysOn(60_000)]);
  await w.to(100);
  w.buddy.video.send(TWO);
  await w.pass();
  const call = w.calls.started[0];
  return { ...w, call, screens: w.f.videoShown };
}

// ---- 選螢幕 ----

test("每次通話開始時視訊都關著：老師選了螢幕才送，真的送出才有紅框和文字，前台也知道看得到了", async () => {
  const w = await inCall(staysOn(60_000));
  await w.to(5000);
  const call = w.calls.started[0];
  assert.deepEqual(call.videoLog, []);
  assert.deepEqual(w.f.videoShown, []);
  assert.deepEqual(call.told, []);
  assert.equal(w.buddy.video.chosen, null);

  let opened = () => {};
  call.opensVideo = () => new Promise((resolve) => (opened = resolve));
  w.buddy.video.send(TWO);
  await w.pass();
  assert.deepEqual(call.videoLog, ["send 螢幕 2"]);
  assert.match(w.f.view.bubble!, /正在準備視訊/);
  assert.deepEqual(w.f.videoShown, []);
  assert.deepEqual(call.told, []);

  opened();
  await w.pass();
  assert.doesNotMatch(w.f.view.bubble!, /正在準備視訊/);
  assert.deepEqual(w.f.videoShown, ["螢幕 2"]);
  assert.equal(w.buddy.video.chosen, "22");
  assert.equal(call.told.length, 1);
  assert.match(call.told[0], /螢幕 2/);
  assert.deepEqual(call.said, []); // nothing to say about it
});

test("傳到一半選另一個螢幕：先停掉前一個，再送新的；選同一個時什麼都不變", async () => {
  const w = await sending();
  w.buddy.video.send({ ...TWO });
  await w.pass();
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2"]);
  w.buddy.video.send(ONE);
  await w.pass();
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop", "send 螢幕 1"]);
  assert.deepEqual(w.screens, ["螢幕 2", null, "螢幕 1"]);
  assert.equal(w.call.told.length, 2);
  assert.match(w.call.told[1], /螢幕 1/);
});

test("還沒接通、沒有通話時不能傳；舊版沒有視訊", async () => {
  const w = await inCall([]);
  await w.to(-500);
  assert.equal(w.buddy.video.canSend, false);
  w.buddy.video.send(TWO);
  await w.to(100);
  assert.equal(w.buddy.video.canSend, true);
  assert.deepEqual(w.calls.started[0].videoLog, []);
  w.buddy.click();
  assert.equal(w.buddy.video.canSend, false);
  w.buddy.video.send(TWO);
  await w.pass();
  assert.deepEqual(w.f.videoShown, []);
  assert.equal(createBuddy(false, makeCallFakes().ports).video, undefined);
});

// ---- 停止 ----

test("從選單停止：馬上停，紅框和文字消失，前台知道現在看不到了，通話繼續；再打開用同一個通話", async () => {
  const w = await sending();
  w.buddy.video.stop();
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop"]);
  assert.deepEqual(w.screens, ["螢幕 2", null]);
  assert.equal(w.call.told.length, 2);
  assert.match(w.call.told[1], /看不到/);
  assert.match(w.call.told[1], /以前的影像是舊的/);
  assert.equal(w.f.view.state, "in-call");
  w.buddy.video.stop(); // nothing more
  assert.equal(w.call.told.length, 2);
  w.buddy.video.send(TWO);
  await w.pass();
  assert.deepEqual(w.screens, ["螢幕 2", null, "螢幕 2"]);
  assert.equal(w.calls.started.length, 1);
});

test("螢幕還在準備時停止：晚到的螢幕不算，不出現紅框", async () => {
  const w = await inCall(staysOn(60_000));
  await w.to(100);
  const call = w.calls.started[0];
  let opened = () => {};
  call.opensVideo = () => new Promise((resolve) => (opened = resolve));
  w.buddy.video.send(TWO);
  w.buddy.video.stop();
  opened();
  await w.pass();
  assert.deepEqual(call.videoLog, ["send 螢幕 2", "stop"]);
  assert.deepEqual(w.f.videoShown, []);
  assert.deepEqual(call.told, []);
  assert.doesNotMatch(w.f.view.bubble!, /正在準備視訊/);
});

test("隱私模式：打開時視訊馬上停，通話繼續；開著時不能傳；關掉以後不會自己恢復", async () => {
  const w = await sending();
  w.buddy.settingsChanged({ privacyMode: true });
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop"]);
  assert.deepEqual(w.screens, ["螢幕 2", null]);
  assert.match(w.call.told[1], /看不到/);
  assert.equal(w.f.view.state, "in-call");
  assert.equal(w.call.hearing, true);
  assert.equal(w.buddy.video.canSend, false);
  w.buddy.video.send(ONE);
  await w.pass();
  w.buddy.settingsChanged({ privacyMode: false });
  await w.pass(1000);
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop"]);
  assert.equal(w.buddy.video.canSend, true);
});

test("螢幕打不開或中途不見：視訊停止，對話框說原因，通話用聲音繼續", async () => {
  const w = await inCall(staysOn(60_000));
  await w.to(100);
  const call = w.calls.started[0];
  call.opensVideo = () => Promise.reject(new Error("螢幕打不開"));
  w.buddy.video.send(TWO);
  await w.pass();
  assert.match(w.f.view.bubble!, /螢幕打不開/);
  assert.deepEqual(w.f.videoShown, []);
  assert.deepEqual(call.told, []);
  assert.equal(w.buddy.video.chosen, null);

  call.opensVideo = async () => {};
  w.buddy.video.send(TWO);
  await w.pass();
  call.emit({ type: "videoLost", source: "11", problem: "別的螢幕" }); // late, about another one
  assert.equal(w.buddy.video.chosen, "22");
  call.emit({ type: "videoLost", source: "22", problem: "螢幕不見了" });
  assert.match(w.f.view.bubble!, /螢幕不見了/);
  assert.deepEqual(w.f.videoShown, ["螢幕 2", null]);
  assert.match(call.told.at(-1)!, /看不到/);
  assert.equal(w.f.view.state, "in-call");
});

test("換到打不開的螢幕：前台知道看不到了", async () => {
  const w = await sending();
  w.call.opensVideo = () => Promise.reject(new Error("螢幕打不開"));
  w.buddy.video.send(ONE);
  await w.pass();
  assert.deepEqual(w.screens, ["螢幕 2", null]);
  assert.match(w.call.told.at(-1)!, /看不到/);
});

test("通話結束時視訊一定停止：掛斷、斷線、開新對話、20 秒沒有動作；下一通也是關著的", async () => {
  const ends: ((w: Awaited<ReturnType<typeof sending>>) => unknown)[] = [
    (w) => w.buddy.click(),
    (w) => w.call.emit({ type: "ended", problem: "通話中斷了。" }),
    (w) => w.buddy.newConversation(),
  ];
  for (const end of ends) {
    const w = await sending();
    void end(w);
    assert.deepEqual(w.screens, ["螢幕 2", null]);
    assert.equal(w.call.endCalls, 1);
    await w.pass(1000);
    const next = await w.callAgain();
    assert.deepEqual(next.videoLog, []);
    assert.equal(w.buddy.video.chosen, null);
  }
  const quiet = await inCall([]);
  await quiet.to(100);
  quiet.buddy.video.send(TWO);
  await quiet.to(21_000);
  assert.deepEqual(quiet.f.videoShown, ["螢幕 2", null]);
  assert.equal(quiet.calls.started[0].endCalls, 1);
});

// ---- 「不要看了」 ----

test("整句「不要看了」：不等派工就停，通話繼續；有沒有派工都不經過組長，前台也不用再說", async () => {
  for (const words of ["不要看了", "夥伴，不要看了。", "好，不要看了", "不要看了，不要看了"]) {
    for (const dispatch of [[], delegation(3500, "v"), delegation(4500, "v")]) {
      const w = await sending([...teacherSays(1000, [words]), ...dispatch, ...frontSays(5000, "好，我不看了。")]);
      await w.to(12_000);
      assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop"], words);
      assert.deepEqual(w.screens, ["螢幕 2", null]);
      assert.deepEqual(w.agent.prompts, [], words);
      assert.deepEqual(w.call.said, dispatch.length ? [{ text: "", delegation: "v" }] : []);
      assert.equal(w.f.view.state, "in-call");
    }
  }
});

test("「不要看了」以前交代的事照樣交給組長，但是沒有那句話", async () => {
  const w = await sending([...teacherSays(500, ["幫我打開講義"]), ...teacherSays(3500, ["不要看了"]), ...delegation(4600, "v"), ...frontSays(6000, "好。")]);
  await w.to(12_000);
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop"]);
  assert.equal(w.agent.prompts.length, 1);
  assert.match(w.agent.prompts[0], /幫我打開講義/);
  assert.doesNotMatch(w.agent.prompts[0], /不要看了/);
});

test("不是整句時不停；沒有在傳時，「不要看了」照樣交給組長", async () => {
  const other = await sending([...teacherSays(1000, ["不要看了這個網站"]), ...delegation(3500)]);
  await other.to(9000);
  assert.deepEqual(other.call.videoLog, ["send 螢幕 2"]);
  assert.equal(other.agent.prompts.length, 1);
  const off = await inCall([...teacherSays(1000, ["不要看了"]), ...delegation(2500), ...staysOn(20_000)]);
  await off.to(9000);
  assert.equal(off.agent.prompts.length, 1);
  assert.match(off.agent.prompts[0], /老師：不要看了/);
});

test("視訊剛停，老師又說一次「不要看了」：也不經過組長；過了 10 秒才當成別的事", async () => {
  const again = [...teacherSays(1000, ["不要看了"]), ...teacherSays(4000, ["不要看了"]), ...delegation(5200, "v"), ...frontSays(6000, "好。")];
  const said = await sending(again);
  await said.to(12_000);
  assert.deepEqual(said.agent.prompts, []);
  assert.deepEqual(said.call.videoLog, ["send 螢幕 2", "stop"]);
  assert.deepEqual(said.call.said, [{ text: "", delegation: "v" }]);
  const menu = await sending([...teacherSays(2000, ["不要看了"]), ...delegation(3200), ...teacherSays(15_000, ["不要看了"]), ...delegation(16_200)]);
  menu.buddy.video.stop();
  await menu.to(8000);
  assert.deepEqual(menu.agent.prompts, []);
  await menu.to(20_000);
  assert.equal(menu.agent.prompts.length, 1);
});

/** 「不要看了」 from 5000 to 6000. `at`: when its words arrive. */
const noMore = (at: number, text = "不要看了", startMs = 5000, endMs = 6000): TimedEvent[] => [{ at, event: { type: "words", who: "teacher", text, startMs, endMs } }];

test("「不要看了」的字晚到：通知以後不到大約 2 秒時不告訴組長，超過時告訴（ADR 0012）", async () => {
  // The 派工 comes at 6500.
  for (const lateMs of [-300, 0, 300, 900, 1300, 1500, 1900]) {
    const w = await sending([...noMore(6500 + lateMs), ...delegation(6500, "v")]);
    await w.to(14_000);
    assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop"], `${lateMs}`);
    assert.deepEqual(w.agent.prompts, [], `${lateMs}`);
    assert.deepEqual(w.call.said, [{ text: "", delegation: "v" }], `${lateMs}`);
  }
  const late = await sending([...noMore(8700), ...delegation(6500, "v")]);
  await late.to(14_000);
  assert.deepEqual(late.call.videoLog, ["send 螢幕 2", "stop"]);
  assert.equal(late.agent.prompts.length, 1);
  assert.match(late.agent.prompts[0], /老師沒有新的字/);
});

test("「不要看了」以前只是講課：派工和講課的話都不給組長，字晚到時也一樣", async () => {
  for (const lateMs of [-300, -50, 0, 300, 700, 900, 1500, 1900]) {
    const w = await sending([...teacherSays(1000, ["我們今天講迴圈"]), ...noMore(6500 + lateMs), ...delegation(6500, "v")]);
    await w.to(14_000);
    assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop"], `${lateMs}`);
    assert.deepEqual(w.agent.prompts, [], `${lateMs}`);
    assert.deepEqual(w.call.said, [{ text: "", delegation: "v" }], `${lateMs}`);
  }
});

test("「不要看了」的派工晚一點才來，視訊已經停了：也不告訴組長", async () => {
  for (const at of [7500, 8000, 8900]) {
    const w = await sending([...noMore(6400), ...delegation(at, "v")]);
    await w.to(14_000);
    assert.deepEqual(w.agent.prompts, [], `${at}`);
    assert.deepEqual(w.call.said, [{ text: "", delegation: "v" }], `${at}`);
  }
});

test("同一句「不要看了」來了兩個派工：兩個都不告訴組長；後面另外說的事照樣給組長", async () => {
  const lecture = teacherSays(1000, ["我們今天講迴圈"]);
  for (const before of [[], lecture]) {
    for (const [first, second] of [[6000, 6500], [6500, 7000], [7000, 8400]]) {
      const w = await sending([...before, ...noMore(7000), ...delegation(first, "v"), ...delegation(second, "v2")]);
      await w.to(14_000);
      assert.deepEqual(w.agent.prompts, [], `${first} ${second}`);
      assert.deepEqual(w.call.said.map((one) => one.delegation).sort(), ["v", "v2"]);
    }
  }
  const more = await sending([...noMore(7000), ...delegation(6500, "v"), ...teacherSays(7500, ["幫我打開講義"]), ...delegation(8600, "w")]);
  await more.to(14_000);
  assert.equal(more.agent.prompts.length, 1);
  assert.match(more.agent.prompts[0], /老師：幫我打開講義/);
});

test("視訊開著時，別的派工照樣給組長，最多等大約 2 秒", async () => {
  const lecture = teacherSays(1000, ["我們今天講迴圈"]);
  const asked = await sending([...lecture, ...teacherSays(5000, ["把這個改成紅色"]), ...delegation(6500)]);
  await asked.to(8000);
  assert.equal(asked.agent.prompts.length, 1);
  assert.match(asked.agent.prompts[0], /我們今天講迴圈[^]*把這個改成紅色/);
  // The words never come, or the teacher talks on.
  const talksOn = Array.from({ length: 12 }, (_, i) => noMore(5900 + i * 500, "然後", 5000 + i * 500, 5500 + i * 500)).flat();
  for (const words of [[], talksOn]) {
    const w = await sending([...lecture, ...words, ...delegation(6500)]);
    await w.to(8400);
    assert.deepEqual(w.agent.prompts, []);
    await w.to(8800);
    assert.equal(w.agent.prompts.length, 1);
    assert.match(w.agent.prompts[0], /我們今天講迴圈/);
  }
});

test("用說的不能打開視訊：「看螢幕 2」交給組長，不送影像", async () => {
  const w = await inCall([...teacherSays(1000, ["看螢幕 2"]), ...delegation(2800), ...staysOn(20_000)]);
  await w.to(9000);
  assert.deepEqual(w.calls.started[0].videoLog, []);
  assert.equal(w.agent.prompts.length, 1);
});

// ---- 組長、組員和前台知道什麼 ----

test("正在傳時，給組長的話寫出是哪一個螢幕和它的位置；沒有在傳或停止以後就沒有", async () => {
  const w = await sending([...teacherSays(1000, ["把這個改成紅色"]), ...delegation(2700), ...teacherSays(12_000, ["再改成藍色"]), ...delegation(13_500)]);
  await w.to(8000);
  const [first] = w.agent.prompts;
  assert.match(first, /老師：把這個改成紅色/);
  assert.match(first, /正在傳螢幕 2/);
  assert.ok(first.includes(TWO.place));
  assert.match(first.split("\n").at(-1)!, /^【第 1 則。/); // the number is still the last line
  w.buddy.video.stop();
  await w.to(18_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.doesNotMatch(w.agent.prompts[1], /正在傳/);
  const off = await inCall(ONE_THING);
  await off.to(6000);
  assert.doesNotMatch(off.agent.prompts[0], /正在傳/);
});

test("老師說完馬上掛斷：最後的話也寫出是哪一個螢幕", async () => {
  const w = await sending([...teacherSays(1000, ["把這個改成紅色"]), ...delegation(3200)]);
  await w.to(3300);
  assert.equal(w.agent.prompts.length, 0);
  w.buddy.click();
  await w.pass(100);
  assert.match(w.agent.prompts[0], /正在傳螢幕 2/);
});

test("說明：前台只看得到老師選的螢幕，並說出看到的東西；組長叫組員先看那個螢幕，不確定就問老師；組員動手前先看", () => {
  const front = frontInstructions("zh-TW");
  for (const part of ["夥伴會告訴你什麼時候看得到、什麼時候看不到", "你不能自己打開", "說出你看到的是哪一個東西"]) assert.ok(front.includes(part), part);
  for (const part of ["你看不到那個螢幕", "動手以前先看那個螢幕", "不確定是哪一個東西時，問老師"]) assert.ok(LEAD_RULES.includes(part), part);
  for (const part of ["desktop_list_displays", "不確定是哪一個東西時，不要做"]) assert.ok(MEMBER_RULES.includes(part), part);
});

test("聽寫的時候視訊照樣傳，紅框也在", async () => {
  const w = await sending(sound("front", 200, 400));
  w.buddy.dictate();
  await w.pass(1000);
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2"]);
  assert.deepEqual(w.screens, ["螢幕 2"]);
});
