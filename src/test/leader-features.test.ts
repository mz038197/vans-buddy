// The things that the 通話 of CallBuddy can do, on the core with a 組長 and its 組員 (VC-657): 隱私模式, English, 換投影片, 聽寫, 指令紀錄 and the end of a 通話.
import { test } from "node:test";
import assert from "node:assert/strict";
import { teamFrontInstructions } from "../core/front";
import { TEXT } from "../core/text";
import { LEAD_RULES } from "../main/team-rules";
import { delegation, frontSays, teacherSays, type TimedEvent } from "./fake-call";
import { atWork, inCall, ONE_THING, OPEN, startThing } from "./fake-team";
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
  assert.equal(w.calls.started[0].reports, 0);
  w.buddy.computerWoke();
  // The router hears at once that the 通話 goes on.
  assert.equal(w.calls.started[0].reports, 1);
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

test("聽寫時做完，而前台還在說前一句話：那不算念過結果", async () => {
  const w = await dictates(frontSays(5600, "講義打開了。"));
  done(w, "講義打開了。", "m1");
  await w.pass(3000);
  await w.paste();
  assert.deepEqual(texts(w), ["結果：講義打開了。"]);
  w.buddy.click();
  assert.deepEqual(w.cues, ["result"]);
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

// 「不要寄了」 and then 「下一頁」: the 派工 of the page must not take the words before it with it.

/** What the teacher said in all messages of the 組長, in their order. */
const toLeader = (w: Words) => w.agent.prompts.flatMap((text) => text.split("\n").filter((line) => line.startsWith("老師：")).map((line) => line.slice(3)));

test("說「不要寄了」又馬上說「下一頁」：組長照樣收到「不要寄了」，停掉組員以後那一步不會做", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["不要寄了"]), ...delegation(7000, "no"), ...page(7500)], (n, buddy) => {
    if (n === 2) buddy.stopMember("m1");
  });
  await w.to(5000);
  startMember(w, "m1", "寄成績單");
  w.buddy.toolGate.registerConsent("m1", ["send"]);
  await w.to(10_000);
  assert.deepEqual(w.f.slides.turns, ["next"]);
  assert.deepEqual(toLeader(w), ["幫我打開講義", "不要寄了"]);
  assert.match(w.agent.prompts[1], /【第 2 則。派工/);
  assert.deepEqual(w.agent.stopped, ["m1"]);
  assert.notEqual(await w.buddy.toolGate.mayRun("send", "mcp__gmail__send_message", "m1", {}), null);
  // The 前台 waits for neither of the two 派工.
  assert.deepEqual([...new Set(w.said().slice(1).map((s) => `${s.delegation}:${s.text}`))].sort().slice(0, 2), ["no:", "page:"]);
});

test("換頁前的話晚到，或連續換兩頁：話照樣送給組長一次，「下一頁」不送", async () => {
  for (const script of [
    // After the words of the page, and also after the page is turned.
    [...teacherSays(500, ["不要寄了"], { lateMs: 1900 }), ...delegation(1500, "no"), ...page(2000, "下一頁", "page", 100)],
    [...teacherSays(500, ["不要寄了"], { lateMs: 2250, blanks: false }), ...delegation(1500, "no"), ...teacherSays(2000, ["下一頁"], { lateMs: 100, blanks: false }), ...delegation(2500, "page")],
    [...teacherSays(500, ["不要寄了"]), ...delegation(1500, "no"), ...page(2000), ...page(3300, "下一頁", "page2")],
  ]) {
    const w = await inCall(script);
    await w.to(12_000);
    assert.equal(w.f.slides.turns.length, script.filter(({ event }) => event.type === "delegation").length - 1);
    assert.deepEqual(toLeader(w), ["不要寄了"]);
  }
});

test("換頁前的話沒有派工，而前台回應過：換頁不會讓它晚送；只是講課時不會因為換頁送出去", async () => {
  const w = await inCall([...teacherSays(500, ["不要寄了"], { lateMs: 300 }), ...frontSays(1500, "好。"), ...page(3000, "下一頁", "page", 100)]);
  await w.to(5600);
  assert.deepEqual(toLeader(w), ["不要寄了"]);
  const lecture = await inCall([...teacherSays(500, ["三角形有三個邊"]), ...page(3000, "下一頁", "page", 100), ...page(6000, "下一頁", "page2", 100)]);
  await lecture.to(15_000);
  assert.deepEqual([lecture.f.slides.turns.length, lecture.agent.prompts], [2, []]);
});

test("先說「不要寄了」再說「下一頁」，而沒有在放映：兩句都送給組長，各一次", async () => {
  const w = await inCall([...teacherSays(500, ["不要寄了"]), ...delegation(1500, "no"), ...page(2000)]);
  w.f.slides.answer = async () => false;
  await w.to(12_000);
  assert.deepEqual([w.f.slides.turns, toLeader(w)], [["next"], ["不要寄了", "下一頁"]]);
});

test("同一句話的第二個派工以後換頁：組長不會收到沒有新字的派工", async () => {
  const w = await inCall([...ONE_THING, ...delegation(3300, "again"), ...page(4400, "下一頁", "page", 300)]);
  await w.to(12_000);
  assert.deepEqual([w.f.slides.turns, w.agent.prompts.length], [["next"], 1]);
});

// The words before 「下一頁」 come after the page is turned. The break between the two is short, so they are one sentence then.

/** The teacher says `text`, and 300 ms later 「下一頁」. The page is turned before `text` comes at 3500. */
const lateBefore = (text: string) => [...teacherSays(1700 - text.length * 150, [text], { lateMs: 1800, blanks: false }), ...page(2000, "下一頁", "page", 100)];

test("講課的字在換頁以後才到，黏到「下一頁」：只換一頁，組長只收到講課那句", async () => {
  // The 前台 answers, or gives one more 派工.
  for (const next of [frontSays(3800, "好。"), delegation(3800, "again")]) {
    const w = await inCall([...lateBefore("三角形有三個邊"), ...next]);
    await w.to(3400);
    assert.deepEqual([w.f.slides.turns, w.agent.prompts], [["next"], []]);
    await w.to(12_000);
    assert.deepEqual([w.f.slides.turns, toLeader(w)], [["next"], ["三角形有三個邊"]]);
  }
});

test("「不要寄了」在換頁以後才到，黏到「下一頁」：組長收到「不要寄了」一次，沒有「下一頁」", async () => {
  const w = await inCall([...lateBefore("不要寄了"), ...frontSays(3800, "好。")]);
  await w.to(12_000);
  assert.deepEqual([w.f.slides.turns, toLeader(w)], [["next"], ["不要寄了"]]);
});

test("沒有在放映，而且又派工一次，講課的字才到：「下一頁」只送給組長一次", async () => {
  const w = await inCall([...lateBefore("三角形有三個邊"), ...delegation(3000, "again")]);
  w.f.slides.answer = async () => false;
  await w.to(12_000);
  assert.deepEqual([w.f.slides.turns, toLeader(w)], [["next"], ["下一頁", "三角形有三個邊"]]);
});

test("換頁以後，「下一頁」後面才到「的標題改成紅色」：是另一個指令，整句送給組長", async () => {
  const w = await inCall([
    ...teacherSays(2000, ["下一頁"], { lateMs: 100, blanks: false }),
    ...delegation(2700, "page"),
    ...teacherSays(2450, ["的標題改成紅色"], { lateMs: 300, blanks: false }),
    ...delegation(3900, "again"),
  ]);
  await w.to(12_000);
  assert.deepEqual([w.f.slides.turns, toLeader(w)], [["next"], ["下一頁的標題改成紅色"]]);
});

test("有派工時，「掛斷」前面的字比「掛斷」晚到，但通話還沒結束：照樣送給組長一次", async () => {
  const script = (hangUpMs: number, lateMs: number) => [
    ...teacherSays(500, ["不要寄給小明"], { lateMs, blanks: false }),
    ...delegation(1500, "no"),
    ...teacherSays(hangUpMs, ["掛斷"], { lateMs: 100, blanks: false }),
  ];
  const apart = await inCall(script(2200, 1600));
  await apart.to(12_000);
  assert.deepEqual([apart.calls.started[0].endCalls, toLeader(apart)], [1, ["不要寄給小明"]]);
  // With a short break, the two are one sentence, and that is not 「掛斷」.
  const together = await inCall(script(1700, 1200));
  await together.to(12_000);
  assert.deepEqual(toLeader(together), ["不要寄給小明掛斷"]);
});

// ---- 指令紀錄 ----

/** The records without their times, oldest first. */
const history = (w: Pick<Words, "buddy">) =>
  w.buddy.history().reverse().map(({ text, entries, additions, result, error, finishedAt }) => ({
    text,
    steps: entries.map((e) => (e.kind === "step" ? e.title : e.text)),
    ...(additions && { additions: additions.map((a) => a.text) }),
    end: result ?? error ?? null,
    over: finishedAt !== undefined,
  }));
/** The 組長 gives `text` to 組員 `id` with SendMessage. */
async function tells(w: Words, id: string, step: string) {
  assert.equal(await w.buddy.toolGate.mayRun(step, "SendMessage", "", { to: id }), null);
  w.buddy.toolGate.ended(step, true);
  w.buddy.toolGate.batchOver([step]);
}
const saysLater = (startMs: number, text: string, id: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + 1500, id)];

test("指令紀錄：三件事同時做，每件有老師說的話、自己的步驟和結果；掛斷後的步驟和結果也在", async () => {
  const w = await inCall([...ONE_THING, ...saysLater(4000, "再查天氣", "b"), ...saysLater(8000, "把成績算一下", "c")], (n, buddy) => {
    if (n === 1) return;
    buddy.say({ kind: "start", text: "正在做", about: n });
  });
  await w.to(4000);
  startMember(w, "m1", "打開講義");
  await w.to(7500);
  startMember(w, "m2", "查天氣");
  await w.to(12_000);
  startMember(w, "m3", "算成績");
  w.buddy.memberStep("m2", "搜尋天氣");
  w.buddy.memberStep("m1", "打開檔案");
  w.buddy.memberStep("m3", "讀成績");
  w.buddy.click();
  w.buddy.memberStep("m1", "看視窗");
  w.buddy.memberChanged("m1", false);
  done(w, "講義打開了。", "m1");
  w.buddy.memberChanged("m3", false);
  w.buddy.say({ kind: "done", text: "找不到成績", about: 3, member: "m3", failed: true });
  assert.deepEqual(history(w), [
    { text: "幫我打開講義", steps: ["打開檔案", "看視窗"], end: "講義打開了。", over: true },
    { text: "再查天氣", steps: ["搜尋天氣"], end: null, over: false },
    { text: "把成績算一下", steps: ["讀成績"], end: "找不到成績", over: true },
  ]);
  assert.equal(w.buddy.history()[0].error, "找不到成績");
});

test("指令紀錄：補充記在原來的指令裡，再叫一次的組員接著記；問題的回答不是補充", async () => {
  const w = await inCall([...ONE_THING, ...saysLater(6000, "改成第二章", "b"), ...saysLater(12_000, "可以", "c"), ...frontSays(10_000, ASKED)]);
  await w.to(4000);
  startMember(w, "m1", "打開講義");
  w.buddy.memberStep("m1", "打開檔案");
  w.buddy.memberChanged("m1", false);
  done(w, "講義打開了。", "m1");
  // The turn of the 組長 for the next message goes on.
  w.agent.hold();
  await w.to(9000);
  await tells(w, "m1", "s1");
  w.buddy.memberChanged("m1", true);
  assert.deepEqual(history(w), [{ text: "幫我打開講義", steps: ["打開檔案"], additions: ["改成第二章"], end: null, over: false }]);
  w.buddy.memberStep("m1", "翻頁");
  w.agent.release();
  await w.pass();
  w.buddy.memberChanged("m1", false);
  w.buddy.say({ kind: "question", text: "要寄給 30 位家長嗎？", about: 1, read: 2, thing: "寄成績單", member: "m1" });
  w.agent.hold();
  await w.to(16_000);
  assert.equal(w.agent.prompts.length, 3);
  await tells(w, "m1", "s2");
  w.buddy.memberChanged("m1", true);
  w.buddy.memberStep("m1", "寄出");
  w.buddy.memberChanged("m1", false);
  done(w, "寄出了。", "m1");
  assert.deepEqual(history(w), [{ text: "幫我打開講義", steps: ["打開檔案", "翻頁", "寄出"], additions: ["改成第二章"], end: "寄出了。", over: true }]);
});

test("指令紀錄：停掉的是「已取消」；開新對話以後舊的還在，晚到的步驟不會記到新的", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  startMember(w, "m1", "打開講義");
  startMember(w, "m2", "查天氣");
  // Its work is over, but the 組長 did not tell the result yet.
  w.buddy.memberChanged("m2", false);
  w.buddy.stopMember("m1");
  w.buddy.memberStep("m1", "晚到");
  assert.deepEqual(history(w).map(({ end }) => end), [TEXT.cancelled, "完成了。"]);
  await w.buddy.newConversation();
  w.buddy.memberStep("m2", "晚到");
  await w.callAgain([...teacherSays(500, ["做新的事"]), ...delegation(2000, "b")]);
  await w.pass(4000);
  startMember(w, "n1", "新的事");
  w.buddy.memberStep("m2", "晚到");
  w.buddy.memberStep("n1", "新的步驟");
  assert.deepEqual(history(w), [
    { text: "幫我打開講義", steps: [], end: TEXT.cancelled, over: true },
    { text: "幫我打開講義", steps: [], end: "完成了。", over: true },
    { text: "做新的事", steps: ["新的步驟"], end: null, over: false },
  ]);
});

/** 組員 m1 of message 1 did its work, and the 組長 said nothing about it yet. */
async function silent(script: TimedEvent[] = ONE_THING) {
  const w = await inCall(script);
  await w.to(4000);
  startMember(w, "m1", "移動滑鼠");
  w.buddy.memberChanged("m1", false);
  return w;
}
const ends = (w: Words) => history(w).map(({ end }) => end);

test("指令紀錄：組員做完而組長沒說話，也算完成，老師聽不到也看不到；晚一點說的結果和失敗照樣記進去", async () => {
  const w = await silent();
  assert.deepEqual(history(w), [{ text: "幫我打開講義", steps: [], end: "完成了。", over: true }]);
  assert.deepEqual([texts(w), w.f.view.bubble], [[], "通話中 0:04"]);
  done(w, "移好了。", "m1");
  assert.deepEqual(ends(w), ["移好了。"]);
  for (const member of ["m1", undefined]) {
    const failed = await silent();
    failed.buddy.click();
    failed.buddy.say({ kind: "done", text: "找不到講義", about: 1, member, failed: true });
    assert.deepEqual(failed.buddy.history().map(({ result, error }) => [result, error]), [[undefined, "找不到講義"]]);
  }
});

test("指令紀錄：一句話兩件事，一個沒寫是誰的結果只記一件，另一件也算完成；組長先說結果時留著那個結果", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  startMember(w, "m1", "打開講義");
  startMember(w, "m2", "查天氣");
  w.buddy.memberChanged("m1", false);
  w.buddy.memberChanged("m2", false);
  done(w, "都做好了。");
  assert.deepEqual(ends(w), ["都做好了。", "完成了。"]);
  done(w, "天氣晴。");
  assert.deepEqual(ends(w), ["都做好了。", "天氣晴。"]);
  startMember(w, "m3", "印考卷");
  done(w, "印好了。", "m3");
  w.buddy.memberChanged("m3", false);
  assert.equal(ends(w)[2], "印好了。");
});

test("指令紀錄：組員停下來問老師時還沒完，問題比結束早或晚都一樣；叫回來做完才算完成", async () => {
  for (const asksFirst of [false, true]) {
    const w = await inCall([...ONE_THING, ...frontSays(5000, ASKED), ...saysLater(12_000, "可以", "b")]);
    await w.to(4000);
    startMember(w, "m1", "寄成績單");
    const question = () => w.buddy.say({ kind: "question", text: "要寄給 30 位家長嗎？", about: 1, read: 1, thing: "寄成績單", member: "m1" });
    if (asksFirst) question();
    w.buddy.memberChanged("m1", false);
    if (!asksFirst) question();
    assert.deepEqual(history(w)[0], { text: "幫我打開講義", steps: [], end: null, over: false });
    await w.to(16_000);
    assert.equal(history(w)[0].over, false);
    await tells(w, "m1", "s1");
    w.buddy.memberChanged("m1", true);
    assert.equal(history(w)[0].over, false);
    w.buddy.memberChanged("m1", false);
    assert.deepEqual(ends(w), ["完成了。"]);
  }
});

test("指令紀錄：問老師時組員還在做：拿到回答才停下來是做完；還沒回答時收到別的話，或又問了一次，都還沒完", async () => {
  for (const [answered, asksAgain, end] of [[true, false, "完成了。"], [false, false, null], [true, true, null]] as const) {
    const w = await inCall([...ONE_THING, ...frontSays(5000, ASKED), ...saysLater(12_000, "可以", "b")]);
    await w.to(4000);
    startMember(w, "m1", "寄成績單");
    const question = (read: number) => w.buddy.say({ kind: "question", text: "要寄給 30 位家長嗎？", about: 1, read, thing: "寄成績單", member: "m1" });
    question(1);
    await w.to(answered ? 16_000 : 9000);
    await tells(w, "m1", "s1");
    if (asksAgain) assert.equal(question(2), TEXT.questionAsked);
    w.buddy.memberChanged("m1", false);
    assert.deepEqual(ends(w), [end]);
  }
});

test("指令紀錄：組長說了結果才問老師下一步，那個結果還在", async () => {
  const w = await silent();
  done(w, "找到名單了。", "m1");
  w.buddy.say({ kind: "question", text: "要寄出嗎？", about: 1, read: 1, thing: "名單", member: "m1" });
  assert.deepEqual(ends(w), ["找到名單了。"]);
});

test("指令紀錄：同意了權限但那一步要再做一次時，組員停下來還沒完", async () => {
  const w = await inCall([...ONE_THING, ...frontSays(5000, "問題：關於「寄成績單」：可以操作視窗嗎？"), ...saysLater(12_000, "可以", "b")]);
  await w.to(4000);
  startMember(w, "m1", "寄成績單");
  const options = [{ optionId: "yes", name: "Yes", kind: "allow_once" as const }, { optionId: "no", name: "No", kind: "reject_once" as const }];
  const answer = w.buddy.permissionRequest({ tool: "mcp__agent-desktop__desktop_click", title: "click", options } as Parameters<typeof w.buddy.permissionRequest>[0], "m1");
  w.buddy.say({ kind: "question", text: "可以操作視窗嗎？", about: 1, read: 1, thing: "寄成績單", member: "m1" });
  await w.to(16_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionLater("m1"));
  assert.equal(await answer, "no");
  w.buddy.memberChanged("m1", false);
  assert.equal(history(w)[0].over, false);
  await tells(w, "m1", "s1");
  w.buddy.memberChanged("m1", true);
  w.buddy.memberChanged("m1", false);
  assert.deepEqual(ends(w), ["完成了。"]);
});

test("指令紀錄：補充叫回做完的組員時又是還沒完；停掉的還是「已取消」，問老師時停掉也是；掛斷後做完也算完成", async () => {
  const w = await silent([...ONE_THING, ...saysLater(6000, "再往右一點", "b")]);
  w.agent.hold();
  await w.to(9000);
  await tells(w, "m1", "s1");
  w.buddy.memberChanged("m1", true);
  assert.deepEqual(history(w), [{ text: "幫我打開講義", steps: [], additions: ["再往右一點"], end: null, over: false }]);
  w.buddy.click();
  w.buddy.memberChanged("m1", false);
  assert.deepEqual(ends(w), ["完成了。"]);
  const stopped = await silent();
  stopped.buddy.say({ kind: "question", text: "移到哪裡？", about: 1, read: 1, thing: "移動滑鼠", member: "m1" });
  startMember(stopped, "m2", "查天氣");
  stopped.buddy.stopAll();
  stopped.buddy.memberChanged("m2", false, true);
  assert.deepEqual(ends(stopped), [TEXT.cancelled, TEXT.cancelled]);
});

test("指令紀錄：沒有派組員就有結果，或 Claude Code 出錯，也有一筆；聊天、換頁和聽寫沒有；排隊的事記得是哪一句", async () => {
  const w = await inCall([...ONE_THING, ...saysLater(5000, "再查天氣", "b"), ...page(9000), ...saysLater(12_000, "印考卷", "c")]);
  await w.to(4000);
  for (const [id, thing] of [["m1", "打開講義"], ["m2", "開網頁"], ["m3", "開音樂"]]) startMember(w, id, thing);
  w.agent.hold();
  await w.to(8500);
  assert.equal(await w.buddy.toolGate.mayRun("full", "Agent", "", { description: "查天氣" }), TEXT.membersFull);
  w.buddy.toolGate.batchOver(["full"]);
  w.buddy.say({ kind: "other", text: "等一下", about: 2 });
  w.agent.release();
  await w.pass();
  w.agent.prompt = async () => {
    throw new Error("斷線");
  };
  await w.to(16_000);
  w.buddy.wakeKeyDown();
  await w.pass(1000);
  w.buddy.wakeKeyUp();
  await w.buddy.recorded(audio());
  w.buddy.memberChanged("m1", false);
  done(w, "講義打開了。", "m1");
  startMember(w, "m4", "查天氣");
  assert.deepEqual(history(w).map(({ text, end }) => [text, end]), [
    ["幫我打開講義", "講義打開了。"], ["幫我打開講義", null], ["幫我打開講義", null], ["印考卷", "斷線"], ["再查天氣", null],
  ]);
  const no = await inCall(ONE_THING);
  await no.to(4000);
  no.buddy.say({ kind: "done", text: "信沒有寄出", about: 1, failed: true });
  assert.deepEqual(history(no), [{ text: "幫我打開講義", steps: [], end: "信沒有寄出", over: true }]);
});

test("真的連線：組員的每一步記在自己的指令裡，組長的工具和找工具不算", async (t) => {
  const w = await atWork(t, {
    prompts: [[[startThing("打開講義", "m1", [{ tool: "ToolSearch" }], [{ tool: OPEN }]), startThing("查天氣", "m2", [{ tool: "WebSearch" }])]]],
    ends: [[[{ tool: "mcp__vans__say", input: { kind: "done", text: "做好了", about: 1, member: "m1" } }]]],
  });
  await w.until(() => history(w).some(({ over }) => over) && w.ran().includes("WebSearch"));
  assert.deepEqual(history(w).map(({ text, steps }) => [text, steps]), [["幫我打開講義", [OPEN]], ["幫我打開講義", ["WebSearch"]]]);
});

// ---- buddy.log ----

test("buddy.log 沒有老師說的話、組長的話和事情的名稱，出錯的原因裡也沒有", async () => {
  const w = await inCall([...ONE_THING, ...saysLater(4500, "再查天氣", "b"), ...page(9000), ...teacherSays(13_000, ["停"])]);
  w.f.slides.answer = async () => false;
  await w.to(4000);
  w.buddy.say({ kind: "start", text: "正在打開講義", about: 1 });
  startMember(w, "m1", "打開講義");
  startMember(w, "m2", "查天氣");
  w.buddy.memberStep("m1", "講義.pptx");
  asksTeacher(w);
  assert.notEqual(await w.buddy.toolGate.mayRun("d1", "Bash", "m1", { command: "rm 講義.pptx" }), null);
  w.buddy.toolGate.batchOver(["d1"], "m1");
  w.agent.prompt = async () => {
    throw new Error("不能讀：講義、天氣、下一頁、停");
  };
  await w.to(16_000);
  w.f.ports.paste.paste = async () => {
    throw new Error("貼不上");
  };
  w.buddy.dictate();
  await w.pass(1000);
  w.buddy.speechEnded();
  await w.buddy.recorded(audio());
  done(w, "講義打開了。", "m1");
  w.buddy.click();
  await w.buddy.newConversation();
  await w.pass(1000);
  const lines = w.f.logLines.join("\n");
  assert.match(lines, /the 組長 did not get a notice/);
  assert.match(lines, /gate Bash/);
  assert.doesNotMatch(lines, /講義|天氣|下一頁|停|家長|成績|交作業/);
});
