// 新版（通話）: 視訊 of a screen (ADR 0011 「視訊」, VC-765). Everything is fake: the 通話, the 組長 and the screens. No image goes anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontInstructions } from "../core/front";
import { createBuddy } from "../core/buddy-core";
import type { VideoSource } from "../core/ports";
import { TEXT } from "../core/text";
import { LEAD_RULES, MEMBER_RULES, teamSession } from "../main/team-rules";
import { teamTools } from "../main/teacher-tools";
import { delegation, makeCallFakes, sound, teacherSays, type TimedEvent } from "./fake-call";
import type { FakeStep } from "./fake-acp-agent";
import { atWork, inCall, ONE_THING, OPEN, start, staysOn } from "./fake-team";

const ONE: VideoSource = { id: "11", name: "螢幕 1", place: "左上角 (0, 0)，1920×1080" };
const TWO: VideoSource = { id: "22", name: "螢幕 2", place: "左上角 (1920, 0)，2880×1800" };

const STOP_VIDEO: FakeStep = { tool: "mcp__vans__stop_video" };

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

// ---- 用說的停止 ----

test("老師說不要再看時，夥伴不自己停：每一種說法都原樣交給組長，由組長決定", async () => {
  for (const words of ["不要看了", "好了，不要看了，謝謝", "可以了，先別看我的螢幕", "不要看了這個網站"]) {
    const w = await sending([...teacherSays(1000, [words]), ...delegation(3500, "v")]);
    await w.to(9000);
    assert.deepEqual(w.call.videoLog, ["send 螢幕 2"], words);
    assert.equal(w.agent.prompts.length, 1, words);
    assert.ok(w.agent.prompts[0].includes(`老師：${words}`), words);
    assert.match(w.agent.prompts[0], /正在傳螢幕 2/);
  }
});

test("組長停止傳螢幕：馬上停，紅框消失，前台知道看不到了，也不用再等這個派工；通話繼續", async () => {
  const answers: string[] = [];
  const w = await inCall([...teacherSays(1000, ["不要看了"]), ...delegation(2500, "v"), ...staysOn(60_000)], (_, buddy) => void answers.push(buddy.stopVideo(), buddy.stopVideo()));
  await w.to(100);
  w.buddy.video.send(TWO);
  await w.to(9000);
  const [call] = w.calls.started;
  assert.deepEqual(call.videoLog, ["send 螢幕 2", "stop"]);
  assert.deepEqual(w.f.videoShown, ["螢幕 2", null]);
  assert.match(call.told[1], /看不到/);
  assert.deepEqual(call.said, [{ text: "", delegation: "v" }]);
  assert.equal(w.f.view.state, "in-call");
  assert.deepEqual(answers, [TEXT.videoStopped, TEXT.videoIsOff]);
});

test("組長用 stop_video 工具停止，關卡讓它過；沒有打開的工具，組員也不能用", async (t) => {
  const w = await atWork(t, { prompts: [[[start("m1", [STOP_VIDEO])]], [[STOP_VIDEO]]] }, [...ONE_THING, ...teacherSays(8000, ["可以了，先別看我的螢幕"]), ...delegation(10_500, "v"), ...staysOn(60_000)]);
  w.buddy.video.send(TWO);
  await w.until(() => w.told().includes(TEXT.memberCannotStopVideo));
  assert.deepEqual(w.calls.started[0].videoLog, ["send 螢幕 2"]);
  await w.pass(8000);
  await w.until(() => w.told().includes(TEXT.videoStopped));
  assert.deepEqual(w.calls.started[0].videoLog, ["send 螢幕 2", "stop"]);
  assert.deepEqual(teamTools(() => w.buddy).map(({ name }) => name).filter((name) => name.includes("video")), ["stop_video"]);
  assert.ok(teamSession().claudeOptions.agents.member.disallowedTools.includes("mcp__vans__stop_video"));
});

// The 「停」 comes while the 組長 still reads 「不要看了」. It stops the video in that turn, or when it reads the notice of the 「停」.
for (const [when, prompts] of [
  ["手上那一輪", [[[{ tool: "ToolSearch", ms: 600 }], [STOP_VIDEO], [start("m1", [{ tool: OPEN }])]]]],
  ["讀停的通知時", [[[{ tool: "ToolSearch", ms: 600 }]], [[STOP_VIDEO], [start("m1", [{ tool: OPEN }])]]]],
] as const) {
  test(`說「不要看了」以後馬上說「停」，組長在${when}用 stop_video：影像照樣停；其他工具照舊被擋`, async (t) => {
    const w = await atWork(t, { prompts: prompts as unknown as FakeStep[][][] }, [...teacherSays(6500, ["不要看了"]), ...delegation(8000, "v"), ...teacherSays(9500, ["停"]), ...staysOn(60_000)]);
    w.buddy.video.send(TWO);
    await w.pass(2500);
    await w.until(() => w.ran().includes("ToolSearch"));
    assert.deepEqual(w.calls.started[0].videoLog, ["send 螢幕 2"]);
    await w.pass(3000);
    await w.until(() => w.order().filter((x) => x === "over").length === 2);
    assert.match(w.prompts()[1], /老師說停/);
    assert.deepEqual(w.told(), [TEXT.videoStopped, TEXT.leaderStopped]);
    assert.deepEqual(w.calls.started[0].videoLog, ["send 螢幕 2", "stop"]);
    assert.deepEqual(w.ran(), ["ToolSearch", "mcp__vans__stop_video"]);
  });
}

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

test("說明：前台只看得到老師選的螢幕，並說出看到的東西，老師不想給它看時就派工；組長叫組員先看那個螢幕，不確定就問老師；組員動手前先看", () => {
  const front = frontInstructions("zh-TW");
  for (const part of ["夥伴會告訴你什麼時候看得到、什麼時候看不到", "你不能自己打開", "說出你看到的是哪一個東西", "老師不想再給你看螢幕時，一定要派工"]) assert.ok(front.includes(part), part);
  for (const part of ["你看不到那個螢幕", "動手以前先看那個螢幕", "不確定是哪一個東西時，問老師", "老師不想再給前台看螢幕時，用 stop_video 停止傳螢幕", "你不能打開視訊"]) assert.ok(LEAD_RULES.includes(part), part);
  for (const part of ["desktop_list_displays", "不確定是哪一個東西時，不要做"]) assert.ok(MEMBER_RULES.includes(part), part);
});

test("聽寫的時候視訊照樣傳，紅框也在", async () => {
  const w = await sending(sound("front", 200, 400));
  w.buddy.dictate();
  await w.pass(1000);
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2"]);
  assert.deepEqual(w.screens, ["螢幕 2"]);
});
