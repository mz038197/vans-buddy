// 新版（通話）: 「下一頁」 turns the slide of PowerPoint, also while the 大腦 is busy (VC-344). In a 假通話, without PowerPoint.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createBuddy } from "../core/buddy-core";
import type { HelperProcess } from "../main/helper-process";
import { PowerPointSlides } from "../main/slides";
import { delegation, frontSays, frontSaysWithEcho, inAnyOrder, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, FakeClock, flush } from "./fakes";

const said = (startMs: number, ...pieces: string[]) => teacherSays(startMs, pieces);

/** The 新版 in a 通話 that is connected now, and that gets the events of `script`. The test plays the 大腦 with `agent`. */
async function inCall(script: TimedEvent[]) {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  void buddy.start();
  await flush();
  await agent.ready();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  buddy.click();
  await pass(1700);
  return { ...f, agent, buddy, pass, call: f.calls.started[0] };
}

test("大腦在做指令時，「下一頁」馬上換頁：不排隊，不記在指令紀錄，前台不多說", async () => {
  const t = await inCall([...said(500, "打開小畫家"), ...delegation(1500), ...said(4000, "夥伴，", "下一頁。"), ...delegation(5500)]);
  await t.pass(7500);
  assert.deepEqual(t.slides.turns, ["next"]);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
  assert.deepEqual(t.buddy.history().map((r) => r.text), ["打開小畫家"]);
  assert.deepEqual(t.call.said, [{ text: "", delegation: "work-5500" }]);
  await t.agent.reply("打開了。");
  await t.pass(2000);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
});

test("每一種說法都換頁，也可以有「夥伴」「請」「吧」和簡體字", async () => {
  for (const [words, to] of [
    ["下一頁", "next"], ["下一張", "next"], ["Next page.", "next"], ["夥伴，請下一頁吧。", "next"], ["下一页", "next"], ["下一张", "next"],
    ["上一頁", "previous"], ["上一張", "previous"], ["previous page", "previous"], ["好，上一頁", "previous"], ["上一张", "previous"],
  ] as const) {
    const t = await inCall([...said(500, words), ...delegation(500 + words.length * 150 + 500)]);
    await t.pass(7000);
    assert.deepEqual(t.slides.turns, [to], words);
    assert.deepEqual(t.agent.prompts, [], words);
  }
});

test("沒有派工的「下一頁」不換頁；有派工的「我們看下一頁的圖」交給大腦，也不換頁", async () => {
  const lecture = await inCall([...said(500, "下一頁"), ...said(4000, "我們看下一頁的圖")]);
  await lecture.pass(9000);
  assert.deepEqual(lecture.slides.turns, []);
  assert.deepEqual(lecture.agent.prompts, []);
  for (const words of ["我們看下一頁的圖", "上一頁的圖放大", "下一張是什麼", "go to the next page of the book"]) {
    const t = await inCall([...said(500, words), ...delegation(500 + words.length * 150 + 500)]);
    await t.pass(9000);
    assert.deepEqual(t.slides.turns, [], words);
    assert.deepEqual(t.agent.prompts, [words], words);
  }
});

test("同一句話重複派工時，只換一頁；老師再說一次就再換一頁", async () => {
  const twice = [...said(500, "夥伴，", "下一頁"), ...delegation(1800), ...delegation(2400)];
  for (let seed = 0; seed <= 12; seed++) {
    // Pieces that arrive 700 or more apart are two arrivals of one sentence, so use a smaller delay here.
    const t = await inCall(seed ? inAnyOrder(twice, seed, 200) : twice);
    await t.pass(7000);
    assert.deepEqual(t.slides.turns, ["next"], `seed ${seed}`);
    assert.deepEqual(t.call.said, [{ text: "", delegation: "work-1800" }, { text: "", delegation: "work-2400" }], `seed ${seed}`);
  }
  const again = await inCall([...said(500, "下一頁"), ...delegation(1300), ...said(3000, "下一頁"), ...delegation(3800)]);
  await again.pass(7000);
  assert.deepEqual(again.slides.turns, ["next", "next"]);
});

test("「下一頁 好」的「好」是前台說的時，照樣換頁；前台自己說的「下一頁」不換頁", async () => {
  const ok = await inCall([...said(500, "下一頁"), ...frontSays(1000, "好。"), ...said(1200, "好"), ...delegation(1100)]);
  await ok.pass(5000);
  assert.deepEqual(ok.slides.turns, ["next"]);
  const echo = await inCall([...frontSaysWithEcho(500, "下一頁"), ...delegation(1800)]);
  await echo.pass(6000);
  assert.deepEqual(echo.slides.turns, []);
});

test("沒有放映中的 PowerPoint 時，當作指令交給大腦，也記在指令紀錄", async () => {
  const t = await inCall([...said(500, "夥伴，下一頁"), ...delegation(2000)]);
  t.slides.answer = async () => false;
  await t.pass(6000);
  assert.deepEqual(t.slides.turns, ["next"]);
  assert.deepEqual(t.agent.prompts, ["夥伴，下一頁"]);
  await t.agent.reply("換到下一頁了。");
  assert.deepEqual(t.call.said, [{ text: "結果：換到下一頁了。", delegation: "work-2000" }]);
  assert.deepEqual(t.buddy.history().map((r) => r.text), ["夥伴，下一頁"]);
});

test("PowerPoint 出錯時，不再換一次也不交給大腦，因為可能已經換了；前台請老師看一下", async () => {
  const t = await inCall([...said(500, "下一頁"), ...delegation(1500)]);
  t.slides.answer = async () => Promise.reject(new Error("no answer"));
  await t.pass(4000);
  const problem = "PowerPoint 沒有正常回應，投影片可能沒有換頁。請看一下畫面。";
  assert.deepEqual(t.slides.turns, ["next"]);
  assert.deepEqual(t.call.said, [{ text: `沒有做成：${problem}`, delegation: "work-1500" }]);
  assert.equal(t.view.bubble, `通話中 0:04｜${problem}`);
  assert.ok(t.logLines.includes("slides: no answer"));
  assert.deepEqual(t.agent.prompts, []);
  assert.deepEqual(t.buddy.history(), []);
});

test("換頁讓 20 秒重新算；換頁以後沒有事，通話照樣自己結束", async () => {
  const t = await inCall([...said(500, "下一頁"), ...delegation(1500)]);
  let turned = (_: boolean) => {};
  t.slides.answer = () => new Promise((resolve) => (turned = resolve));
  await t.pass(5000);
  turned(true);
  await t.pass(19_900); // 23.4 seconds after the 派工
  assert.equal(t.call.endCalls, 0);
  await t.pass(200);
  assert.equal(t.call.endCalls, 1);
});

test("換頁時通話結束了：舊的通話不再說話，也不動下一個通話；沒有放映時照樣交給大腦", async () => {
  for (const show of [true, false]) {
    const t = await inCall([...said(500, "下一頁"), ...delegation(1500)]);
    let turned = (_: boolean) => {};
    t.slides.answer = () => new Promise((resolve) => (turned = resolve));
    await t.pass(4000);
    t.calls.plan = { connectMs: 1700 };
    t.buddy.click();
    t.buddy.click();
    await t.pass(10_000);
    turned(show);
    await t.pass(11_800); // 20 seconds after the second 通話 connected
    assert.equal(t.calls.started[1].endCalls, 1);
    assert.deepEqual(t.call.said, []);
    assert.deepEqual(t.agent.prompts, show ? [] : ["下一頁"]);
  }
});

test("老師用「下一頁」打斷前台說的「上一頁」：照樣換到下一頁，前台不用再問", async () => {
  const t = await inCall([...frontSays(1000, "回到上一頁了。"), ...said(1300, "下一頁"), ...delegation(2200)]);
  await t.pass(6000);
  assert.deepEqual(t.slides.turns, ["next"]);
  assert.deepEqual(t.call.said, [{ text: "", delegation: "work-2200" }]);

  // Without a slide show, the 大腦 gets the command and not only the part that the echo rule left.
  const noShow = await inCall([...frontSays(1000, "回到上一頁了。"), ...said(1300, "下一頁"), ...delegation(2200)]);
  noShow.slides.answer = async () => false;
  await noShow.pass(6000);
  assert.deepEqual(noShow.agent.prompts, ["下一頁"]);
});

test("老師說完「下一頁」馬上接著講課時，派工是「下一頁」的：換頁，講課不交給大腦", async () => {
  const soon = { lateMs: 100 }; // so the second sentence is there before the first one is complete
  const t = await inCall([...said(500, "下一頁"), ...teacherSays(1700, ["我", "們來看", "三角形的面積"], soon), ...delegation(1900)]);
  await t.pass(9000);
  assert.deepEqual(t.slides.turns, ["next"]);
  assert.deepEqual(t.agent.prompts, []);
  // Here the 派工 came after the second sentence, so it is for that one.
  const work = await inCall([...said(500, "下一頁"), ...teacherSays(1700, ["放大"], soon), ...delegation(2200)]);
  await work.pass(9000);
  assert.deepEqual(work.slides.turns, []);
  assert.deepEqual(work.reader.got, [{ words: "放大", before: ["下一頁"] }]);
});

// ---- the helper that gives PowerPoint the commands ----

/** The real PowerPointSlides with a fake helper process in place of helpers/slides.ps1. */
function startSlides() {
  const clock = new FakeClock();
  const helpers: { got: string[]; killed: boolean; say(line: string): Promise<void>; exit(code: number | null): void }[] = [];
  const slides = new PowerPointSlides(() => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => (helper.killed = true) });
    const helper = {
      got: [] as string[],
      killed: false,
      say: async (line: string) => {
        proc.stdout.write(line + "\r\n");
        await flush();
      },
      exit: (code: number | null) => void proc.emit("exit", code),
    };
    proc.stdin.on("data", (data) => helper.got.push(...String(data).trim().split("\n")));
    helpers.push(helper);
    return proc as unknown as HelperProcess;
  }, clock);
  return { slides, clock, helpers };
}

test("換頁的輔助程式：照順序送出；做了是 true，沒有放映是 false，出錯是失敗", async () => {
  const t = startSlides();
  t.slides.start();
  const turns = [t.slides.turn("next"), t.slides.turn("previous"), t.slides.turn("next")];
  const problem = assert.rejects(turns[2], /0x80004005/);
  await flush();
  const [helper] = t.helpers;
  assert.deepEqual(helper.got, [], "it is not ready yet");
  await helper.say("READY");
  assert.deepEqual(helper.got, ["next", "previous", "next"]);
  await helper.say("DONE");
  await helper.say("NO-SHOW");
  await helper.say("ERROR 0x80004005");
  assert.equal(await turns[0], true);
  assert.equal(await turns[1], false);
  await problem;
  assert.equal(t.helpers.length, 1);
});

test("換頁的輔助程式 5 秒沒有回答，或自己結束：是失敗，不會晚一點才換頁；下一次再開一個", async () => {
  const slow = startSlides();
  const first = assert.rejects(slow.slides.turn("next"), /5/);
  await slow.helpers[0].say("READY");
  slow.clock.advance(3000);
  const second = assert.rejects(slow.slides.turn("next"));
  slow.clock.advance(2000);
  await Promise.all([first, second]);
  assert.equal(slow.helpers[0].killed, true);
  // The next turn comes before Windows ended the old process.
  const next = slow.slides.turn("previous");
  assert.equal(slow.helpers.length, 1);
  slow.helpers[0].exit(null);
  await slow.helpers[1].say("READY");
  assert.deepEqual(slow.helpers[1].got, ["previous"]);
  await slow.helpers[1].say("DONE");
  assert.equal(await next, true);
  slow.clock.advance(60_000);
  assert.equal(slow.helpers[1].killed, false);

  const gone = startSlides();
  const lost = assert.rejects(gone.slides.turn("next"), /1/);
  gone.helpers[0].exit(1);
  await lost;
  const again = gone.slides.turn("next");
  await gone.helpers[1].say("READY");
  await gone.helpers[1].say("DONE");
  assert.equal(await again, true);
});
