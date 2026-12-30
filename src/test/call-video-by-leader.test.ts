// 新版（通話）: the teacher opens or changes the 視訊 in any words (ADR 0011 「視訊」, VC-771). The 前台 gives a 派工, and the 組長 opens it with a tool.
// Everything is fake: the 通話, the 組長 and the screens. No image goes anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontInstructions } from "../core/front";
import type { VideoSource } from "../core/ports";
import { TEXT } from "../core/text";
import { LEAD_RULES, teamSession } from "../main/team-rules";
import type { FakeStep } from "./fake-acp-agent";
import { delegation, teacherSays } from "./fake-call";
import { atWork, inCall, longWork, ONE_THING, OPEN, start } from "./fake-team";

const ONE: VideoSource = { id: "11", name: "螢幕 1", place: "左上角 (0, 0)，1920×1080" };
const TWO: VideoSource = { id: "22", name: "螢幕 2", place: "左上角 (1920, 0)，2880×1800" };
const sendVideo = (screen?: number): FakeStep => ({ tool: "mcp__vans__send_video", input: screen === undefined ? {} : { screen } });

/** A connected 通話 on a computer with these screens. */
async function connected(...screens: VideoSource[]) {
  const w = await inCall([]);
  w.f.screens.splice(0, Infinity, ...screens);
  await w.to(100);
  return { ...w, call: w.calls.started[0] };
}

test("老師用說的要給前台看螢幕時，夥伴不自己打開：原話交給組長，由組長決定", async () => {
  for (const words of ["看一下我的螢幕 2", "換到另一個螢幕", "同學看螢幕"]) {
    const w = await inCall([...teacherSays(1000, [words]), ...delegation(3500, "v")]);
    await w.to(9000);
    assert.deepEqual(w.calls.started[0].videoLog, [], words);
    assert.ok(w.agent.prompts[0].includes(`老師：${words}`), words);
  }
});

test("組長打開指定的螢幕：影像送出以後才回答，暈彩色框出現，前台知道看得到了；再換到另一個", async () => {
  const w = await connected(ONE, TWO);
  let opened = () => {};
  w.call.opensVideo = () => new Promise((resolve) => (opened = resolve));
  let answer: string | null = null;
  void w.buddy.sendVideo(2).then((text) => (answer = text));
  await w.pass();
  assert.equal(answer, null);
  assert.deepEqual(w.f.videoShown, []);
  opened();
  await w.pass();
  assert.equal(answer, TEXT.videoSent("螢幕 2"));
  assert.deepEqual(w.f.videoShown, ["螢幕 2"]);
  assert.match(w.call.told[0], /螢幕 2/);

  w.call.opensVideo = async () => {};
  assert.equal(await w.buddy.sendVideo(1), TEXT.videoSent("螢幕 1"));
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2", "stop", "send 螢幕 1"]);
  assert.deepEqual(w.f.videoShown, ["螢幕 2", null, "螢幕 1"]);
  // The one that it sends already.
  assert.equal(await w.buddy.sendVideo(1), TEXT.videoSent("螢幕 1"));
  assert.equal(w.call.videoLog.length, 3);
});

test("沒說哪一個：只有一個螢幕時直接打開；有兩個時不打開，組長看到每一個螢幕、它的位置和正在傳哪一個", async () => {
  const one = await connected(ONE);
  assert.equal(await one.buddy.sendVideo(), TEXT.videoSent("螢幕 1"));
  assert.deepEqual(one.call.videoLog, ["send 螢幕 1"]);

  const two = await connected(ONE, TWO);
  const first = await two.buddy.sendVideo();
  assert.deepEqual(two.call.videoLog, []);
  for (const part of ["螢幕 1（主要", ONE.place, "螢幕 2", TWO.place, "問老師"]) assert.ok(first.includes(part), part);
  assert.doesNotMatch(first, /正在傳/);
  await two.buddy.sendVideo(2);
  assert.match(await two.buddy.sendVideo(), /螢幕 2（[^）]*\)[^）]*，正在傳）/);
  assert.deepEqual(two.call.videoLog, ["send 螢幕 2"]);
});

test("沒有這個號碼的螢幕：不打開，正在傳的照樣傳", async () => {
  const w = await connected(ONE, TWO);
  await w.buddy.sendVideo(2);
  for (const n of [0, 3]) assert.match(await w.buddy.sendVideo(n), /螢幕 1（主要/);
  assert.deepEqual(w.call.videoLog, ["send 螢幕 2"]);
});

test("隱私模式開著：不打開，前台和對話框說為什麼；沒有通話時也不打開", async () => {
  const w = await connected(ONE);
  w.buddy.settingsChanged({ privacyMode: true });
  assert.equal(await w.buddy.sendVideo(1), TEXT.videoIsPrivate);
  assert.deepEqual(w.call.videoLog, []);
  assert.deepEqual(w.call.said.map(({ text }) => text), [`沒有做成：${TEXT.privateNoVideo}`]);
  assert.ok(w.f.view.bubble!.endsWith(TEXT.privateNoVideo));
  w.buddy.settingsChanged({ privacyMode: false });
  w.buddy.click();
  assert.equal(await w.buddy.sendVideo(1), TEXT.noCallForVideo);
  assert.deepEqual(w.call.videoLog, []);
});

test("螢幕打不開時組長知道原因；打開到一半被停掉時，組長知道沒有打開", async () => {
  const w = await connected(ONE);
  w.call.opensVideo = () => Promise.reject(new Error("螢幕打不開"));
  assert.equal(await w.buddy.sendVideo(1), TEXT.videoFailed("螢幕打不開"));
  assert.match(w.f.view.bubble!, /螢幕打不開/);

  let opened = () => {};
  w.call.opensVideo = () => new Promise((resolve) => (opened = resolve));
  const answer = w.buddy.sendVideo(1);
  w.buddy.video.stop();
  opened();
  assert.equal(await answer, TEXT.videoDropped);
  assert.deepEqual(w.f.videoShown, []);
});

test("組長用 send_video 工具打開，關卡讓它過；組員不能用這個工具", async (t) => {
  const w = await atWork(t, { prompts: [[[start("m1", [sendVideo(2)], [longWork("講義", 50)])]], [[sendVideo()], [sendVideo(2)]]] }, [...ONE_THING, ...teacherSays(8000, ["看一下我的螢幕 2"]), ...delegation(10_500, "v")]);
  await w.until(() => w.told().includes(TEXT.memberCannotSendVideo));
  assert.deepEqual(w.calls.started[0].videoLog, []);
  await w.until(() => w.work.done.includes("講義"));
  await w.pass(5000);
  await w.until(() => w.told().includes(TEXT.videoSent("螢幕 2")));
  assert.deepEqual(w.calls.started[0].videoLog, ["send 螢幕 2"]);
  assert.ok(teamSession().claudeOptions.agents.member.disallowedTools.includes("mcp__vans__send_video"));
});

test("說要看螢幕以後馬上說「停」：組長讀停的通知時不能打開", async (t) => {
  const prompts: FakeStep[][][] = [[[{ tool: "ToolSearch", ms: 600 }]], [[sendVideo(2)], [start("m1", [{ tool: OPEN }])]]];
  const w = await atWork(t, { prompts }, [...teacherSays(5500, ["看一下我的螢幕 2"]), ...delegation(8000, "v"), ...teacherSays(9500, ["停"])]);
  await w.pass(2500);
  await w.until(() => w.ran().includes("ToolSearch"));
  await w.pass(3000);
  await w.until(() => w.order().filter((x) => x === "over").length === 2);
  assert.match(w.prompts()[1], /老師說停/);
  assert.ok(!w.ran().includes("mcp__vans__send_video"));
  assert.deepEqual(w.calls.started[0].videoLog, []);
});

test("說明：老師要給前台看螢幕時前台一定派工，對學生說的不算；組長直接打開，看不出是哪一個才問", () => {
  const front = frontInstructions("zh-TW");
  for (const part of ["老師要你看螢幕，或換到另一個螢幕時，不管怎麼說，都一定要派工", "不要說你沒辦法", "老師叫學生看螢幕時，不是要你看"]) assert.ok(front.includes(part), part);
  assert.ok(!front.includes("選「傳視訊」"));
  for (const part of ["用 send_video 打開", "不用先問要不要打開", "老師叫學生看螢幕時，不要打開"]) assert.ok(LEAD_RULES.includes(part), part);
  assert.ok(!LEAD_RULES.includes("你不能打開視訊"));
});

test("看一下鏡頭：只有一個就直接開，和螢幕共用同一通電話", async () => {
  const w = await connected(ONE);
  w.call.cameras = async () => [{ id: "camera:usb", name: "鏡頭：桌面", place: "" }];
  assert.equal(await w.buddy.sendVideo(undefined, true), TEXT.videoSent("鏡頭：桌面"));
  assert.match(w.call.told[0], /鏡頭：桌面/);
  await w.buddy.sendVideo(1);
  await w.buddy.sendVideo(undefined, "桌面");
  w.buddy.stopVideo();
  assert.deepEqual(w.call.videoLog, ["send 鏡頭：桌面", "stop", "send 螢幕 1", "stop", "send 鏡頭：桌面", "stop"]);
  assert.equal(w.calls.started.length, 1);
});

test("多個鏡頭先問。只告訴組長正在傳的名稱，不給裝置代碼或影像", async () => {
  const w = await inCall([...teacherSays(1000, ["請記下答案"]), ...delegation(2700)]);
  await w.to(100);
  const call = w.calls.started[0];
  call.cameras = async () => ["桌面", "黑板"].map((name) => ({ id: "camera:secret" + name, name: "鏡頭：" + name, place: "" }));
  assert.match(await w.buddy.sendVideo(undefined, true), /桌面.*黑板.*問老師/);
  assert.deepEqual(call.videoLog, []);
  await w.buddy.sendVideo(undefined, "黑板");
  await w.to(8000);
  assert.match(w.agent.prompts[0], /正在傳鏡頭：黑板給前台看。你看不到/);
  assert.doesNotMatch(w.agent.prompts[0], /secret|data:image|桌面/);
  assert.match(frontInstructions("zh-TW"), /看一下鏡頭.*派工/);
  assert.match(LEAD_RULES, /camera.*true/);
});

test("找鏡頭時停止，清單晚到也不能開", async () => {
  const w = await connected(ONE);
  w.call.cameras = async () => [{ id: "camera:a", name: "鏡頭：A", place: "" }];
  const request = w.buddy.sendVideo(undefined, true);
  w.buddy.stopVideo();
  assert.equal(await request, TEXT.videoDropped);
  assert.deepEqual(w.call.videoLog, []);
});

test("找不到鏡頭時告訴老師，聲音繼續，不自行改傳螢幕", async () => {
  const w = await connected(ONE);
  assert.match(await w.buddy.sendVideo(undefined, true), /找不到/);
  assert.match(w.f.view.bubble!, /找不到/);
  assert.equal(w.f.view.state, "in-call");
  assert.deepEqual(w.call.videoLog, []);
});

test("前台派工後組長用 send_video 開鏡頭。掛斷後下一通不自動開", async (t) => {
  const step = { tool: "mcp__vans__send_video", input: { camera: true } };
  const w = await atWork(t, { prompts: [[[step]]] }, [...teacherSays(9000, ["看一下鏡頭"]), ...delegation(11000, "v")]);
  const call = w.calls.started[0];
  call.cameras = async () => [{ id: "camera:usb", name: "鏡頭：前方", place: "" }];
  await w.pass(8000);
  await w.until(() => w.told().includes(TEXT.videoSent("鏡頭：前方")));
  w.buddy.click();
  assert.deepEqual(call.videoLog, ["send 鏡頭：前方", "stop"]);
  const next = await w.callAgain();
  assert.deepEqual(next.videoLog, []);
  assert.equal(w.buddy.video.chosen, null);
});

test("從螢幕切到鏡頭時如果找不到鏡頭，就停止舊影像，只保留聲音", async () => {
  const w = await connected(ONE);
  await w.buddy.sendVideo(1);
  await w.buddy.sendVideo(undefined, true);
  assert.deepEqual(w.call.videoLog, ["send 螢幕 1", "stop"]);
  assert.equal(w.buddy.video.chosen, null);
  assert.match(w.call.told.at(-1)!, /看不到/);
  assert.match(w.f.view.bubble!, /找不到/);
  assert.equal(w.f.view.state, "in-call");
});

test("組長逐級調整鏡頭預覽，兩端停住。重新開鏡頭回到中，不能改螢幕", async () => {
  const w = await connected(ONE);
  w.call.cameras = async () => [{ id: "camera:usb", name: "鏡頭：桌面", place: "" }];
  await w.buddy.sendVideo(undefined, true);
  for (const step of ["larger", "larger", "smaller", "smaller", "smaller"] as const) w.buddy.resizePreview(step);
  assert.deepEqual(w.call.videoLog, ["send 鏡頭：桌面"]);
  await w.buddy.sendVideo(1);
  w.buddy.resizePreview("larger");
  await w.buddy.sendVideo(undefined, true);
  assert.deepEqual(w.f.previewWidths, [480, 720, 480, 240, 480]);
});

test("前台派工，只有組長能用 resize_preview 調整本機預覽", async (t) => {
  assert.match(frontInstructions("zh-TW"), /鏡頭預覽/);
  assert.match(LEAD_RULES, /resize_preview/);
  const tool = "mcp__vans__resize_preview";
  assert.ok(teamSession().claudeOptions.agents.member.disallowedTools.includes(tool));
  const w = await atWork(t, { prompts: [[[{ tool, input: { step: "larger" } }]]] },
    [...teacherSays(9000, ["畫面放大一點"]), ...delegation(11000, "v")]);
  const call = w.calls.started[0];
  call.cameras = async () => [{ id: "camera:usb", name: "鏡頭：前方", place: "" }];
  await w.pass(8000);
  await w.buddy.sendVideo(undefined, true);
  await w.until(() => w.f.previewWidths.includes(720));
  assert.deepEqual(call.videoLog, ["send 鏡頭：前方"]);
});

test("組員嘗試調整鏡頭預覽時，關卡拒絕", async (t) => {
  const step = { tool: "mcp__vans__resize_preview", input: { step: "smaller" } };
  const w = await atWork(t, { prompts: [[[start("m1", [step])]]] }, ONE_THING);
  await w.until(() => w.told().includes(TEXT.memberCannotResizePreview));
  assert.deepEqual(w.f.previewWidths, []);
});
