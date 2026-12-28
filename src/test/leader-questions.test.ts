// The 反問 and 確認點 of the 組長 (ADR 0012, VC-653). Everything is fake: the 通話, the 組長 and the 組員.
// The first part needs only the words of the 通話. The second part has the real ACP client, 工具關卡 hooks and 夥伴 MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { delegation, frontSays, teacherSays } from "./fake-call";
import { atWork, DELETE, inCall, OPEN, register, say, start } from "./fake-team";

const MAIL = [...teacherSays(500, ["把成績單寄給家長"]), ...delegation(2900, "a")];
/** The 組長 gets it at about `startMs` + 3000. */
const answer = (startMs: number, text: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + 2000)];
const question = (text: string, about = 1) => ({ kind: "question" as const, text, about });

// ---- only the words ----

test("問題先說是哪一件事；上一句晚到的後半也算在裡面", async () => {
  const w = await inCall(MAIL);
  await w.to(5000);
  assert.equal(w.buddy.say(question("要寄給 30 位家長嗎？")), TEXT.questionAsked);
  assert.equal(w.said().at(-1)?.text, "問題：關於「把成績單寄給家長」：要寄給 30 位家長嗎？");
  const late = await inCall([...teacherSays(500, ["幫我把燈箱"]), ...delegation(2600), ...teacherSays(1800, ["關掉"], { lateMs: 2500 })]);
  await late.to(6000);
  late.buddy.say(question("哪一個燈箱？", 2));
  assert.equal(late.said().at(-1)?.text, "問題：關於「幫我把燈箱關掉」：哪一個燈箱？");
});

test("一次只問一個：老師還沒回答時，同一題和別件事的問題都不念；夥伴自己也不重念", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "再查天氣"), ...frontSays(12_000, "好。")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  assert.equal(w.buddy.say(question("要寄嗎？")), TEXT.questionWaits("要寄給 30 位家長嗎？", 1));
  await w.to(10_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.equal(w.buddy.say(question("哪裡的天氣？", 2)), TEXT.questionWaits("要寄給 30 位家長嗎？", 1));
  await w.to(100_000);
  assert.equal(w.said().filter((s) => s.text.startsWith("問題：")).length, 1);
});

test("老師回答以後，組長說了那件事，就可以問下一題；回答不清楚時，組長可以再問同一件事", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "嗯那個"), ...answer(12_000, "不要寄")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(10_000);
  assert.equal(w.buddy.say(question("要寄還是不寄？")), TEXT.questionAsked);
  await w.to(16_000);
  w.buddy.say({ kind: "done", text: "沒有寄出", about: 1 });
  assert.equal(w.buddy.say(question("要存成草稿嗎？", 3)), TEXT.questionAsked);
});

test("後半句晚到時，問題先不念，組長看完再決定；連續最多擋 2 次，之後會念", async () => {
  const LATE = [...teacherSays(500, ["幫我把燈箱"]), ...delegation(2600), ...teacherSays(1800, ["關掉"], { lateMs: 2500 })];
  const w = await inCall(LATE);
  // The words came at 4600, and the 組長 gets them at 5200.
  await w.to(4800);
  assert.equal(w.buddy.say(question("燈箱要怎麼樣？")), TEXT.questionHeld);
  await w.to(6000);
  assert.equal(w.agent.prompts.length, 2);
  assert.deepEqual(w.said().filter((s) => s.text), []);
  assert.equal(w.buddy.say(question("哪一個燈箱？")), TEXT.questionAsked);

  const again = await inCall(LATE);
  await again.to(4800);
  const answers = [1, 2, 3].map(() => again.buddy.say(question("燈箱要怎麼樣？")));
  assert.deepEqual(answers, [TEXT.questionHeld, TEXT.questionHeld, TEXT.questionAsked]);
});

test("新的話已經送出、組長還在忙前一則時，問題也先不念", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "不對，先不要寄")]);
  w.agent.prompt = () => new Promise(() => {});
  await w.to(10_000);
  assert.equal(w.buddy.say(question("要寄給 30 位家長嗎？")), TEXT.questionHeld);
});

test("老師回去對學生講課：那些話不會送給組長，所以問題照念", async () => {
  const w = await inCall([...MAIL, ...teacherSays(5000, ["同學們翻到第三頁"])]);
  await w.to(8000);
  assert.equal(w.buddy.say(question("要寄給 30 位家長嗎？")), TEXT.questionAsked);
});

const MINUTES_10 = 10 * 60_000;

test("10 分鐘沒有回答：告訴組長當作不同意，之後可以問別的", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "再查天氣")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(4900 + MINUTES_10);
  assert.equal(w.agent.prompts.length, 2);
  await w.to(5100 + MINUTES_10);
  assert.deepEqual(w.agent.prompts.slice(2), [TEXT.questionTimeout("要寄給 30 位家長嗎？", 1)]);
  assert.equal(w.buddy.say(question("哪裡的天氣？", 2)), TEXT.questionAsked);
});

test("老師回答過而組長接著做的問題，10 分鐘後不會再說沒有回答；掛斷後沒有回答的照樣會", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "好，寄吧")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(10_000);
  w.buddy.say({ kind: "start", text: "正在寄出成績單", about: 1 });
  await w.to(10_000 + MINUTES_10);
  assert.equal(w.agent.prompts.length, 2);
  const over = await inCall(MAIL);
  await over.to(5000);
  over.buddy.say(question("要寄給 30 位家長嗎？"));
  over.buddy.click();
  await over.to(5100 + MINUTES_10);
  assert.deepEqual(over.agent.prompts.slice(1), [TEXT.questionTimeout("要寄給 30 位家長嗎？", 1)]);
});

test("問題還沒念完時說的話，組長看得出來；念完以後說的沒有這個記號", async () => {
  const read = "關於把成績單寄給家長，要寄給 30 位家長嗎？";
  const w = await inCall([...MAIL, ...frontSays(5500, read), ...answer(6500, "好了同學們"), ...answer(12_000, "可以寄")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(16_000);
  assert.ok(w.agent.prompts[1].startsWith(`前台：${read}\n老師（前台還在說話時）：好了同學們\n`), w.agent.prompts[1]);
  assert.ok(w.agent.prompts[2].startsWith("老師：可以寄\n"), w.agent.prompts[2]);
});

// ---- with a fake Claude Code ----

const CLEAN = [...teacherSays(500, ["把舊名單刪掉"]), ...delegation(2600, "a")];
const ASK = say("question", "要刪除舊名單嗎？");

test("老師同意，組長登記以後，組員才刪得掉；老師不同意時，那一步還是被擋，老師聽到沒有做", async (t) => {
  const yes = await atWork(t, {
    prompts: [[[ASK]], [[say("start", "正在刪除舊名單")], [start("m1", [{ tool: OPEN, ms: 400 }], [DELETE])], [register("m1", "delete")]]],
  }, [...CLEAN, ...answer(9000, "好，刪掉")]);
  await yes.until(() => yes.said().some((s) => s.text === "問題：關於「把舊名單刪掉」：要刪除舊名單嗎？"));
  assert.ok(!yes.ran().includes("Bash"));
  await yes.pass(6000);
  await yes.until(() => yes.ran().includes("Bash"));

  // This 組長 starts the 組員 all the same.
  const no = await atWork(t, { prompts: [[[ASK]], [[start("m1", [DELETE])]]], ends: [[[say("done", "沒有刪除舊名單")]]] }, [...CLEAN, ...answer(9000, "不要刪")]);
  await no.until(() => no.said().some((s) => s.text.startsWith("問題：")));
  await no.pass(6000);
  await no.until(() => no.said().some((s) => s.text === "結果：沒有刪除舊名單"));
  assert.ok(no.told().includes(TEXT.needsConsent(["delete"])));
  assert.ok(!no.ran().includes("Bash"));
});

test("組員做到一半的反問：組長把回答傳給同一個組員以後，就可以問別的事", async (t) => {
  const w = await atWork(t, {
    prompts: [[[say("start", "正在打開講義")], [start("m1", [{ tool: OPEN }])]], [[{ tool: "SendMessage", member: "m1", inside: [[{ tool: OPEN, ms: 100 }]] }], [say("question", "哪裡的天氣？", 2)]]],
    ends: [[[say("question", "哪一份講義？")]]],
  }, [...teacherSays(500, ["幫我打開講義"]), ...delegation(2600, "a"), ...answer(9000, "第一份，再查天氣")]);
  await w.until(() => w.said().some((s) => s.text.endsWith("哪一份講義？")));
  await w.pass(6000);
  await w.until(() => w.said().some((s) => s.text.endsWith("哪裡的天氣？")));
});
