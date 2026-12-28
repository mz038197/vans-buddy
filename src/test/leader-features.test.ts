// The things that the 通話 of CallBuddy can do, on the core with a 組長 and its 組員 (VC-657): 隱私模式, English, 換投影片, 聽寫, 指令紀錄 and the end of a 通話.
import { test } from "node:test";
import assert from "node:assert/strict";
import { teamFrontInstructions } from "../core/front";
import { TEXT } from "../core/text";
import { LEAD_RULES } from "../main/team-rules";
import { delegation, frontSays, teacherSays, type TimedEvent } from "./fake-call";
import { inCall, ONE_THING } from "./fake-team";
import { audio } from "./fakes";

type Words = Awaited<ReturnType<typeof inCall>>;
const EMPTY: TimedEvent[] = [];
/** 組員 `id` starts to do `thing`. */
function startMember(w: Words, id: string, thing: string) {
  void w.buddy.toolGate.mayRun(`start-${id}`, "Agent", "", { description: thing });
  w.buddy.memberChanged(id, true);
  w.buddy.toolGate.ended(`start-${id}`, true);
  w.buddy.toolGate.batchOver([`start-${id}`]);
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

// ---- 聽寫 ----


/** In a 通話 where 組員 m1 works on message 1. The teacher holds the 喚醒鍵 from 5000 on. */
async function dictates(more: TimedEvent[] = [], ms = 5000) {
  const w = await inCall([...ONE_THING, ...more]);
  await w.to(ms);
  startMember(w, "m1", "打開講義");
  w.buddy.wakeKeyDown();
  await w.pass(500);
  /** The teacher releases the key, and the text is pasted. */
  const paste = async () => {
    w.buddy.wakeKeyUp();
    await w.buddy.recorded(audio());
    await w.pass();
  };
  return { ...w, paste };
}
const asksTeacher = (w: Words) => w.buddy.say({ kind: "question", text: "要寄給 30 位家長嗎？", about: 1, read: 1, thing: "寄成績單" });
const ASKED = "問題：關於「寄成績單」：要寄給 30 位家長嗎？";

test("通話中聽寫：前台聽不到老師，也不說新的話；貼上以後才照順序說，問題最後，文字不給組長", async () => {
  const w = await dictates();
  const [call] = w.calls.started;
  assert.equal(call.hearing, false);
  assert.equal(w.f.view.state, "listening");
  assert.equal(w.buddy.say({ kind: "start", text: "正在找講義", about: 1 }), TEXT.saidIt);
  w.buddy.say({ kind: "other", text: "講義有兩份", about: 1 });
  asksTeacher(w);
  assert.equal(done(w, "講義打開了。", "m1"), TEXT.saidIt);
  await w.pass(4000);
  assert.deepEqual(texts(w), []);
  w.buddy.wakeKeyUp();
  assert.deepEqual([texts(w), call.hearing, w.f.view.state], [[], false, "processing"]);
  await w.buddy.recorded(audio());
  assert.deepEqual(w.f.pasted, ["今天交作業"]);
  assert.equal(call.hearing, true);
  // The start is old now.
  assert.deepEqual(w.said().filter((s) => s.text), [{ text: "講義有兩份", delegation: "a" }, { text: "結果：講義打開了。", delegation: "a" }, { text: ASKED }]);
  await w.pass(3000);
  assert.equal(w.agent.prompts.length, 1);
  assert.equal(texts(w).length, 3);
});

test("聽寫前說的話不會不見；聽寫時來的問題，念出來以前的話不是回答", async () => {
  const w = await dictates([...teacherSays(4200, ["好"], { lateMs: 2500 }), ...delegation(7000, "early"), ...frontSays(9000, ASKED), ...teacherSays(16_000, ["可以"]), ...delegation(17_500, "late")]);
  assert.equal(asksTeacher(w), TEXT.questionAsked);
  await w.pass(3000);
  assert.match(w.agent.prompts[1], /^老師：好\n/);
  const again = w.buddy.say({ kind: "question", text: "寄到哪裡？", about: 1, read: 2, thing: "寄成績單" });
  assert.equal(again, TEXT.questionWaits("要寄給 30 位家長嗎？", 1));
  await w.paste();
  assert.deepEqual(texts(w), [ASKED]);
  await w.to(20_000);
  assert.match(w.agent.prompts[2], /^(前台：.*\n)?老師：可以\n/);
  assert.equal(w.buddy.say({ kind: "question", text: "寄到哪裡？", about: 1, read: 3, thing: "寄成績單" }), TEXT.questionAsked);
});

test("聽寫中掛斷：結果和問題變成待回報，提示音等聽寫完才響；下次通話先念問題再念結果，只念一次", async () => {
  const w = await dictates();
  asksTeacher(w);
  done(w, "講義打開了。", "m1");
  w.calls.started[0].emit({ type: "ended", problem: TEXT.callLost });
  assert.deepEqual(w.cues, []);
  await w.paste();
  assert.deepEqual(w.cues, ["question"]);
  assert.deepEqual(texts(w), []);
  const next = await w.callAgain();
  assert.equal(next.setup.opening?.split("待回報：\n")[1], `1. ${ASKED}\n2. 結果：關於「打開講義」：講義打開了。`);
  assert.deepEqual(next.said, []);
});

test("聽寫時用選單全部停止：貼上以後說停在哪裡，不說過時的開始；馬上掛斷時對話框還看得到", async () => {
  for (const hangUp of [false, true]) {
    const w = await dictates();
    w.buddy.say({ kind: "start", text: "正在找講義", about: 1 });
    w.buddy.stopAll();
    if (hangUp) w.buddy.click();
    await w.paste();
    assert.deepEqual(texts(w), hangUp ? [] : ["停掉了：已經停下來了。「打開講義」還沒有做任何一步。"]);
    assert.match(w.f.view.bubble!, /已經停下來了。「打開講義」還沒有做任何一步。$/);
  }
});

test("聽寫中開始通話：前台聽不到，也不先念待回報；貼上以後才一件一件說", async () => {
  const w = await inCall(ONE_THING);
  await w.to(5000);
  startMember(w, "m1", "打開講義");
  w.buddy.click();
  asksTeacher(w);
  done(w, "講義打開了。", "m1");
  w.buddy.dictate();
  const next = await w.callAgain();
  // The first click ended the 聽寫 of the 耳機鍵, but its text is not there yet.
  assert.equal(next, w.calls.started[0]);
  w.buddy.click();
  await w.pass(1700);
  const call = w.calls.started[1];
  assert.equal(call.setup.opening, undefined);
  assert.equal(call.hearing, false);
  await w.pass(5000);
  assert.equal(call.said.length, 0);
  await w.buddy.recorded(audio());
  await w.pass();
  assert.deepEqual(call.said, [{ text: ASKED }]);
  assert.equal(call.hearing, true);
  call.emit({ type: "words", who: "front", text: ASKED, startMs: 7000, endMs: 9000 });
  await w.pass(6000);
  assert.deepEqual(call.said.map((s): string => s.text), [ASKED, "結果：關於「打開講義」：講義打開了。"]);
});

test("短按喚醒鍵是通話，不是聽寫；聽寫 60 秒通話不結束，放開後 20 秒沒有動作才結束", async () => {
  const w = await inCall(EMPTY);
  await w.to(1000);
  w.buddy.wakeKeyDown();
  await w.pass(50_000);
  w.buddy.wakeKeyUp();
  await w.buddy.recorded(audio());
  await w.pass(19_800);
  assert.equal(w.calls.started[0].endCalls, 0);
  await w.pass(400);
  assert.equal(w.calls.started[0].endCalls, 1);
  w.buddy.wakeKeyDown();
  w.buddy.wakeKeyUp();
  assert.equal(w.calls.started.length, 2);
  await w.buddy.recorded(audio());
  assert.equal(w.f.pasted.length, 1);
});

test("聽寫翻成夥伴語言，失敗時說明；按鍵停止運作時，通話完才說明", async () => {
  const w = await inCall(EMPTY);
  await w.to(1000);
  w.buddy.languageChanged("en");
  w.f.ports.translator.translate = async () => {
    throw new Error("今天交作業");
  };
  w.buddy.dictate();
  await w.pass(1000);
  w.buddy.speechEnded();
  await w.buddy.recorded(audio());
  assert.equal(w.f.view.bubble, TEXT.translationFailed);
  w.buddy.wakeKeyLost();
  w.buddy.earphoneKeyLost();
  await w.pass(5100);
  assert.match(w.f.view.bubble!, /^通話中/);
  w.buddy.click();
  assert.deepEqual([w.f.view.state, w.f.view.bubble], ["error", TEXT.wakeKeyLost]);
  await w.pass(8000);
  assert.equal(w.f.view.bubble, TEXT.earphoneKeyLost);
});

// ---- 隱私模式 ----

/** Words of the things, the results and the reasons in these tests. */
const CONTENT = /講義|成績|天氣|60|雷尼/;
/** Every text that a 通話 got and every bubble. A question is not in it. */
async function inPrivacy(script: TimedEvent[] = ONE_THING) {
  const w = await inCall(script);
  const bubbles: string[] = [];
  const { view } = w.f.ports;
  const showBubble = view.showBubble.bind(view);
  view.showBubble = (text) => (bubbles.push(text), showBubble(text));
  w.buddy.settingsChanged({ privacyMode: true });
  await w.to(4000);
  const noContent = () => {
    for (const { said, setup } of w.calls.started) assert.doesNotMatch([...said.map((s) => s.text), setup.opening ?? "", ...(setup.history ?? []).filter((line) => line.who === "front").map((line) => line.text)].join("\n"), CONTENT);
    assert.doesNotMatch(bubbles.join("\n"), CONTENT);
  };
  return { ...w, noContent };
}

test("隱私模式：前台和對話框只說「完成」或「失敗」，組長說做不到時是「失敗」", async () => {
  for (const [failed, said, shown] of [[undefined, "結果：完成", "完成"], [true, "沒有做成：失敗", "失敗"]] as const) {
    const w = await inPrivacy();
    w.buddy.say({ kind: "start", text: "正在打開講義", about: 1 });
    startMember(w, "m1", "打開講義");
    w.buddy.say({ kind: "other", text: "講義有兩份", about: 1 });
    assert.equal(w.f.view.bubble, "通話中 0:04");
    w.buddy.say({ kind: "done", text: "找不到「雷尼」這個講義", about: 1, member: "m1", failed });
    assert.deepEqual(w.said().filter((s) => s.text), [{ text: said, delegation: "a" }]);
    assert.equal(w.f.view.bubble, `通話中 0:04｜${shown}`);
    w.noContent();
  }
});

test("隱私模式關著時：做不到的事說「沒有做成」和原因，也顯示", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  w.buddy.say({ kind: "start", text: "正在打開講義", about: 1 });
  assert.equal(w.f.view.bubble, "通話中 0:04｜正在打開講義");
  w.buddy.say({ kind: "done", text: "找不到「雷尼」", about: 1, failed: true });
  assert.deepEqual(texts(w), ["還在做：正在打開講義", "沒有做成：找不到「雷尼」"]);
  assert.equal(w.f.view.bubble, "通話中 0:04｜找不到「雷尼」");
});

test("隱私模式：確認點和反問照樣念和顯示，通話中和掛斷後都一樣", async () => {
  const w = await inPrivacy();
  asksTeacher(w);
  assert.deepEqual(texts(w), [ASKED]);
  assert.equal(w.f.view.bubble, `通話中 0:04｜${ASKED.slice(3)}`);
  w.buddy.click();
  assert.deepEqual([w.f.view.state, w.f.view.bubble], ["confirming", ASKED.slice(3)]);
  assert.equal((await w.callAgain()).setup.opening?.split("待回報：\n")[1], `1. ${ASKED}`);
});

test("隱私模式：排隊和停掉不說是哪件事；待回報和下次通話知道的對話也沒有內容；念過「完成」就不再念", async () => {
  const w = await inPrivacy();
  for (const [id, thing] of [["m1", "打開講義"], ["m2", "查天氣"], ["m3", "算成績"]]) startMember(w, id, thing);
  assert.equal(await w.buddy.toolGate.mayRun("a4", "Agent", "", { description: "印講義" }), TEXT.membersFull);
  assert.deepEqual(texts(w), ["排隊：這件事等前面的事做完再做。"]);
  w.buddy.stopMember("m3");
  assert.equal(texts(w)[1], "停掉了：已經停下來了。");
  assert.match(w.f.view.bubble!, /｜已經停下來了。$/);
  w.buddy.click();
  w.buddy.memberChanged("m1", false);
  done(w, "講義打開了。", "m1");
  assert.equal(w.f.view.bubble, "完成");
  const next = await w.callAgain(frontSays(500, "完成。"));
  assert.equal(next.setup.opening?.split("待回報：\n")[1], "1. 結果：完成");
  assert.deepEqual(next.setup.history?.filter((line) => line.who === "front").map((line) => line.text), ["指令紀錄：停掉了：已經停下來了。", "指令紀錄：結果：完成", "指令紀錄：還在做。"]);
  await w.pass(3000);
  w.noContent();
  w.buddy.click();
  assert.equal(w.f.view.bubble, null);
});

test("隱私模式在通話中打開或關掉：對話框馬上換，下一句話照新的", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  w.buddy.wakeKeyDown();
  done(w, "講義打開了。");
  assert.equal(w.f.view.bubble, "通話中 0:04｜講義打開了。");
  w.buddy.settingsChanged({ privacyMode: true });
  assert.equal(w.f.view.bubble, "通話中 0:04｜完成");
  await w.pass(1000);
  w.buddy.wakeKeyUp();
  await w.buddy.recorded(audio());
  assert.deepEqual(texts(w), ["結果：完成"]);
  w.buddy.settingsChanged({ privacyMode: false });
  done(w, "天氣晴。");
  assert.equal(texts(w)[1], "結果：天氣晴。");
});

// ---- 夥伴語言 ----

test("English：前台、組長的話、問題和結果都是英文，待回報也是", async () => {
  const w = await inCall(EMPTY);
  w.buddy.click();
  w.buddy.languageChanged("en");
  const call = await w.callAgain(ONE_THING);
  assert.equal(call.setup.instructions, teamFrontInstructions("en"));
  await w.pass(4000);
  assert.deepEqual(w.agent.promptLanguages, ["en"]);
  w.buddy.say({ kind: "start", text: "Opening the notes", about: 1 });
  assert.match(w.f.view.bubble!, /｜Opening the notes$/);
  startMember(w, "m1", "Open the notes");
  w.buddy.say({ kind: "question", text: "Send it to 30 parents?", about: 1, read: 1, thing: "Send grades" });
  assert.equal(call.said.at(-1)!.text, "問題：About “Send grades”: Send it to 30 parents?");
  assert.match(w.f.view.bubble!, /｜About “Send grades”: Send it to 30 parents\?$/);
  w.buddy.click();
  w.buddy.memberChanged("m1", false);
  done(w, "The notes are open.", "m1");
  const next = await w.callAgain();
  assert.equal(next.setup.opening?.split("待回報：\n")[1], "1. 問題：About “Send grades”: Send it to 30 parents?\n2. 結果：About “Open the notes”: The notes are open.");
});

test("通話中改夥伴語言：這次通話照原來的，下一次通話才換；通知也一樣", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["再查天氣"]), ...delegation(8000, "b")]);
  await w.to(5000);
  startMember(w, "m1", "打開講義");
  w.buddy.languageChanged("en");
  await w.to(10_000);
  asksTeacher2(w);
  assert.equal(texts(w).at(-1), ASKED);
  w.buddy.memberChanged("m1", false, true);
  await w.pass(100);
  assert.deepEqual(w.agent.promptLanguages, ["zh-TW", "zh-TW", "zh-TW"]);
  w.buddy.click();
  const next = await w.callAgain(ONE_THING);
  assert.equal(next.setup.instructions, teamFrontInstructions("en"));
  await w.pass(4000);
  assert.equal(w.agent.promptLanguages.at(-1), "en");
});
const asksTeacher2 = (w: Words) => w.buddy.say({ kind: "question", text: "要寄給 30 位家長嗎？", about: 1, read: 2, thing: "寄成績單" });

test("組長的說明：說的話、事情的名稱都用夥伴語言；沒有做成時要填 failed", () => {
  for (const part of ["用夥伴語言說", "thing 和 description 也一樣", "done 都要填 failed: true"]) assert.ok(LEAD_RULES.includes(part), part);
  assert.doesNotMatch(LEAD_RULES, /每次一句短話，用台灣的繁體中文/);
});

// ---- 換投影片 ----

const page = (startMs: number, text = "下一頁", id = "page", lateMs = 1000) => [...teacherSays(startMs, [text], { lateMs }), ...delegation(startMs + 700, id)];

test("說「下一頁」就換投影片，不經過組長，事情在做時也一樣；前台不用再說", async () => {
  for (const [text, to] of [["下一頁", "next"], ["夥伴，上一頁", "previous"]] as const)
    // The 派工 comes before the words, and also when they come very late.
    for (const lateMs of [100, 1000, 1800]) {
      const w = await inCall([...ONE_THING, ...page(6000, text, "page", lateMs)]);
      await w.to(5000);
      startMember(w, "m1", "打開講義");
      await w.to(12_000);
      assert.deepEqual(w.f.slides.turns, [to]);
      assert.equal(w.agent.prompts.length, 1);
      assert.deepEqual(w.said().filter((s) => s.delegation === "page"), [{ text: "", delegation: "page" }]);
      assert.deepEqual(w.agent.stopped, []);
      await w.buddy.newConversation();
    }
});

test("換頁以後，講課和下一件事照常；組長收到的話裡沒有「下一頁」", async () => {
  const w = await inCall([...page(500), ...teacherSays(3500, ["這一頁講三角形"]), ...teacherSays(6000, ["打開講義"]), ...delegation(7500, "b")]);
  await w.to(5500);
  assert.deepEqual(w.agent.prompts, []);
  await w.to(10_000);
  assert.deepEqual(w.f.slides.turns, ["next"]);
  assert.match(w.agent.prompts[0], /^老師：這一頁講三角形\n老師：打開講義\n【第 1 則。派工/);
});

test("沒有在放映時，「下一頁」是一般的指令：送給組長一次；通話先結束也不會不見", async () => {
  for (const hangUp of [false, true]) {
    const w = await inCall(page(500));
    let answer = (_turned: boolean) => {};
    w.f.slides.answer = () => new Promise((resolve) => (answer = resolve));
    await w.to(4000);
    assert.deepEqual([w.f.slides.turns, w.agent.prompts], [["next"], []]);
    if (hangUp) w.buddy.click();
    answer(false);
    await w.pass(3000);
    assert.equal(w.agent.prompts.length, 1);
    assert.match(w.agent.prompts[0], /^老師：下一頁\n【第 1 則。派工/);
    assert.equal(done(w, "換到下一頁了。"), hangUp ? TEXT.resultKept : TEXT.saidIt);
    if (!hangUp) assert.deepEqual(w.said().at(-1), { text: "結果：換到下一頁了。", delegation: "page" });
  }
});

test("沒有派工的「下一頁」不換頁；「下一頁的標題改成紅色」照樣交給組長", async () => {
  const lecture = await inCall(teacherSays(500, ["下一頁"]));
  await lecture.to(6000);
  const w = await inCall([...teacherSays(500, ["下一頁的標題改成紅色"]), ...delegation(3000, "a")]);
  await w.to(6000);
  assert.deepEqual([...lecture.f.slides.turns, ...lecture.agent.prompts, ...w.f.slides.turns], []);
  assert.match(w.agent.prompts[0], /^老師：下一頁的標題改成紅色\n/);
});

test("PowerPoint 出錯：前台請老師看一下，不交給組長也不再換一次；開新對話以後才回答沒有放映的，也不送", async () => {
  const w = await inCall(page(500));
  w.f.slides.answer = () => Promise.reject(new Error("PowerPoint error 5"));
  await w.to(5000);
  assert.deepEqual(w.said(), [{ text: `沒有做成：${TEXT.pageNotTurned}`, delegation: "page" }]);
  assert.match(w.f.view.bubble!, /PowerPoint 沒有正常回應/);
  assert.deepEqual([w.agent.prompts.length, w.f.slides.turns.length], [0, 1]);
  assert.ok(w.f.logLines.includes("slides: PowerPoint error 5"));

  const old = await inCall(page(500));
  let answer = (_turned: boolean) => {};
  old.f.slides.answer = () => new Promise((resolve) => (answer = resolve));
  await old.to(4000);
  await old.buddy.newConversation();
  answer(false);
  await old.pass(3000);
  assert.deepEqual(old.agent.prompts, []);
});
