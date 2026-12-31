// Which 組員 gets the words of the teacher (ADR 0014): the 登記表, each choice of Jev, the queue, words during a step, and a Jev that does not answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TeamBuddy } from "../core/team-buddy";
import type { MemberId } from "../core/things";
import { delegation, frontSays, teacherSays } from "./fake-call";
import { inCall, ONE_THING, OPEN, wants } from "./fake-team";

type Work = Awaited<ReturnType<typeof inCall>>;
/** The words of the teacher in each text, with its 組員. */
const words = (w: Work) => w.agent.letters.map(({ member, text }) => `${member} ${/^老師：(.*)$/m.exec(text)?.[1] ?? "?"}`);
const says = (buddy: TeamBuddy, member: MemberId, kind: "start" | "done" | "question" | "other", text: string, thing?: string) => buddy.say(member, { kind, text, ...(thing && { thing }) });

test("登記表是空的：直接給一個組員，不問 Jev；它收到原話和每個組員在做什麼", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  assert.deepEqual(w.jev.asked, []);
  assert.deepEqual(words(w), ["m1 幫我打開講義"]);
  assert.match(w.agent.prompts[0]!, /【現在】m1（你）：「幫我打開講義」在做；m2：有空；m3：有空/);
});

test("新的事給有空的組員；三個都在忙就排隊，前台告訴老師；有人做完就接著做", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "查明天的天氣"), ...wants(9000, "把音量調小"), ...wants(13_000, "打開小畫家")]);
  await w.to(17_000);
  assert.deepEqual(words(w), ["m1 幫我打開講義", "m2 查明天的天氣", "m3 把音量調小"]);
  assert.deepEqual(w.said(), ["排隊：「打開小畫家」等前面的事做完再做。"]);
  assert.equal(w.jev.asked.length, 3);
  says(w.buddy, "m2", "done", "明天會下雨", "查天氣");
  await w.agent.over("m2");
  assert.equal(words(w).at(-1), "m2 打開小畫家");
  // It learns only what it did not see before, and not its own words.
  assert.match(w.agent.of("m2")[0]!, /【你還沒看過的事】\n老師對 m1：幫我打開講義\n【現在】/);
  assert.match(w.agent.of("m2")[1]!, /【你還沒看過的事】\n老師對 m3：把音量調小\n【現在】/);
});

test("某一件：原話給做那件事的組員，正在想的時候直接插話；原話記進同一件事", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "查明天的天氣"), ...wants(9000, "改成第二章")]);
  w.jev.answer = (said) => ({ choice: said === "改成第二章" ? 1 : "新的事" });
  await w.to(13_000);
  assert.deepEqual(w.agent.letters.map(({ member, steered }) => [member, steered]), [["m1", false], ["m2", false], ["m1", true]]);
  assert.equal(words(w).at(-1), "m1 改成第二章");
  assert.deepEqual(w.buddy.history().map(({ text, additions }) => [text, additions?.map((one) => one.text)]).sort(), [["幫我打開講義", ["改成第二章"]], ["查明天的天氣", undefined]].sort());
});

test("組員正在做一步：等那一步做完才插話，而且它的下一步先看過新的話", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "改成第二章")]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(4000);
  const one = await w.step("m1", OPEN);
  const next = await w.step("m1", "Read");
  await w.to(10_000);
  assert.equal(w.agent.letters.length, 1);
  w.buddy.toolGate.ended(one.id, true);
  await w.pass();
  assert.match(next.answer!, /老師又說了話/);
  assert.equal(w.agent.letters.length, 1);
  await next.over(false);
  assert.deepEqual(w.agent.letters.at(-1), { ...w.agent.letters.at(-1)!, member: "m1", steered: true });
  await w.does("m1", OPEN);
});

test("一句話講到兩件：兩個組員都拿到整句；講到一件又有新的事也一樣", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "查明天的天氣"), ...wants(9000, "兩件都改成英文"), ...wants(13_000, "講義印出來再開計時器")]);
  w.jev.answer = (said) => (said.includes("兩件") ? { choice: 1, mentioned: [1, 2] } : said.includes("計時器") ? { choice: 1, mentioned: [1], isNew: 0.9 } : { choice: "新的事" });
  await w.to(17_000);
  assert.deepEqual(words(w).slice(2), ["m1 兩件都改成英文", "m2 兩件都改成英文", "m1 講義印出來再開計時器", "m3 講義印出來再開計時器"]);
});

test("分不出來：前台問是哪一件；老師回答以後，原來那句和回答一起給組員，Jev 只收到回答", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "查明天的天氣"), ...wants(9000, "把那個改大"), ...wants(14_000, "講義那個")]);
  w.jev.answer = (said) => ({ choice: said === "把那個改大" ? "分不出來" : said === "講義那個" ? 1 : "新的事" });
  await w.to(13_000);
  assert.deepEqual(w.said(), ["問題：你說的是哪一件？「幫我打開講義」、「查明天的天氣」，還是新的事？"]);
  await w.to(18_000);
  assert.equal(words(w).at(-1), "m1 把那個改大（夥伴問是哪一件，老師回答：講義那個）");
  assert.equal(w.jev.asked.at(-1)!.老師剛說的話, "講義那個");
});

test("不是對夥伴說的：什麼都不做，前台不用再等", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "同學看這一題", "b")]);
  w.jev.answer = () => ({ choice: "不是對夥伴說的" });
  await w.to(9000);
  assert.equal(w.agent.letters.length, 1);
  assert.deepEqual(w.calls.started[0]!.said, [{ text: "", delegation: "b" }]);
});

test("沒有派工：沒有事在做時不問 Jev；有事在做時照樣問，但是只做「某一件」和「要停」", async () => {
  const w = await inCall([...teacherSays(500, ["今天教光合作用"]), ...wants(5000, "幫我打開講義"), ...teacherSays(10_000, ["改成第二章"]), ...teacherSays(14_000, ["植物需要陽光"]), ...teacherSays(18_000, ["那個啊"])]);
  w.jev.answer = (said) => ({ choice: { 改成第二章: 1, 植物需要陽光: "新的事" }[said] ?? "分不出來" });
  await w.to(4500);
  assert.equal(w.jev.asked.length, 0);
  await w.to(22_000);
  assert.deepEqual(w.jev.asked.map((one) => one.老師剛說的話), ["改成第二章", "植物需要陽光", "那個啊"]);
  assert.deepEqual(words(w), ["m1 幫我打開講義", "m1 改成第二章"]);
  assert.deepEqual(w.said(), []);
});

test("派工晚到：用同一個答案，不問第二次，也不送第二次", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "改成第二章").map((one) => (one.event.type === "delegation" ? { ...one, at: 9500 } : one))]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(12_000);
  assert.equal(w.jev.asked.length, 1);
  assert.deepEqual(words(w), ["m1 幫我打開講義", "m1 改成第二章"]);
});

test("派工晚到的新事：派工來了才做，而且 Jev 只問一次", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(5000, ["查明天的天氣"]), ...wants(5000, "查明天的天氣").filter(({ event }) => event.type === "delegation").map((one) => ({ ...one, at: 9500 }))]);
  await w.to(9000);
  assert.equal(w.agent.letters.length, 1);
  await w.to(12_000);
  assert.deepEqual(words(w), ["m1 幫我打開講義", "m2 查明天的天氣"]);
  assert.equal(w.jev.asked.length, 1);
});

test("前面沒有送出去的講課：下一次派工時當作前面的對話給組員", async () => {
  const w = await inCall([...teacherSays(500, ["今天教光合作用"]), ...frontSays(3000, "嗯。"), ...wants(5000, "幫我打開講義")]);
  await w.to(9000);
  assert.match(w.agent.prompts[0]!, /老師（在這之前說的，不一定是對夥伴說的）：今天教光合作用\n前台：嗯。\n老師：幫我打開講義/);
});

test("晚到的後半：給拿到前半的組員，不問 Jev", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(1400, ["第二章"], { blanks: false, lateMs: 3000 })]);
  await w.to(8000);
  assert.deepEqual(w.jev.asked, []);
  assert.deepEqual(words(w), ["m1 幫我打開講義", "m1 第二章"]);
  assert.equal(w.buddy.history()[0]!.text, "幫我打開講義第二章");
});

test("剛做完的事留在登記表上，到那個組員接下一件為止；老師再說到它時，同一個組員接著做", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "剛剛那個印出來")]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(4000);
  await w.does("m1", OPEN);
  says(w.buddy, "m1", "done", "講義打開了", "打開講義");
  await w.agent.over("m1");
  await w.to(9000);
  assert.deepEqual(w.jev.asked[0]!.登記表.map((one) => [one.名稱, one.現在做到哪一步]), [["打開講義", "剛做完"]]);
  assert.match(w.agent.of("m1")[1]!, /老師：剛剛那個印出來\n（夥伴：這句話和你剛做完的「打開講義」有關。）/);
});

test("給錯人：組員轉過去，對的組員收到原話，轉的人不說話；轉回來會被擋，不會一直轉", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "查明天的天氣"), ...wants(9000, "改成後天")]);
  w.jev.answer = (said) => ({ choice: said === "改成後天" ? 1 : "新的事" });
  await w.to(13_000);
  assert.match(w.buddy.passOn("m1", "m2"), /已經轉過去/);
  await w.pass();
  assert.equal(words(w).at(-1), "m2 改成後天");
  assert.match(w.agent.letters.at(-1)!.text, /【m1 轉給你/);
  assert.match(w.buddy.passOn("m2", "m1"), /就是它轉給你的/);
  assert.match(w.buddy.passOn("m1", "m3"), /m3 現在沒有事/);
  assert.equal(w.buddy.history().find((one) => one.text === "幫我打開講義")!.additions?.length ?? 0, 0);
});

test("Jev 沒有回答：有派工就給有空的組員，它自己做或轉過去；原來的假列不留下", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "改成第二章")]);
  w.jev.answer = () => Promise.reject(new Error("no network"));
  await w.to(9000);
  assert.match(w.agent.of("m2")[0]!, /老師：改成第二章\n（夥伴：這次不知道這句話是哪一件事/);
  w.buddy.passOn("m2", "m1");
  await w.agent.over("m2");
  assert.equal(words(w).at(-1), "m1 改成第二章");
  assert.deepEqual(w.buddy.history().map(({ text }) => text), ["幫我打開講義"]);
});

test("Jev 沒有回答，也沒有人有空：前台請老師再說一次；沒有派工時不做事", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "查明天的天氣"), ...wants(9000, "把音量調小"), ...wants(13_000, "打開小畫家"), ...teacherSays(18_000, ["先不要弄了"])]);
  w.jev.answer = (said) => (said === "打開小畫家" || said === "先不要弄了" ? Promise.reject(new Error("no")) : { choice: "新的事" });
  await w.to(22_000);
  assert.equal(w.agent.letters.length, 3);
  assert.deepEqual(w.said(), ["我不確定你說的是哪一件事，請再說一次。"]);
  assert.doesNotMatch(w.f.logLines.join("\n"), /講義|天氣|音量|小畫家/);
});

test("什麼都沒做也沒說就結束：那不是一件事，登記表和指令紀錄都不留", async () => {
  const w = await inCall(ONE_THING, () => {});
  await w.to(5000);
  assert.deepEqual(w.buddy.history(), []);
  assert.deepEqual(w.calls.started[0]!.said, [{ text: "", delegation: "a" }]);
});

test("前台安靜地收到每件事做到哪裡；隱私模式不寫名稱", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  says(w.buddy, "m1", "start", "正在打開講義", "打開講義");
  await w.does("m1", OPEN);
  await w.pass(4000);
  assert.match(w.calls.started[0]!.told.at(-1)!, /現在的事：\n1\. 「打開講義」正在打開檔案（做了 1 步）/);
  const long = await w.step("m1", "PowerShell", { command: "long" });
  await w.pass(4000);
  assert.match(w.calls.started[0]!.told.at(-1)!, /現在的事：\n1\. 「打開講義」正在執行指令（做了 1 步，第 2 步做到一半）/);
  await long.over();
  w.buddy.settingsChanged({ privacyMode: true });
  await w.does("m1", "Read");
  await w.pass(4000);
  assert.match(w.calls.started[0]!.told.at(-1)!, /現在的事：\n1\. 正在讀檔案（做了 3 步）/);
});

test("「把植物的那個網頁關掉」：Jev 有點覺得也是新的事時，只給做過植物的組員，老師只被問一次", async () => {
  const w = await inCall([...ONE_THING, ...wants(6000, "把植物的那個網頁關掉")]);
  w.jev.answer = () => ({ choice: 1, mentioned: [1], isNew: 0.6 });
  await w.to(4000);
  says(w.buddy, "m1", "done", "打開了", "搜尋玫瑰");
  await w.agent.over("m1");
  await w.to(10_000);
  assert.deepEqual(w.agent.letters.map(({ member }) => member), ["m1", "m1"]);
});

test("兩句連著交代、只有一個派工：兩件都做；中間的講課不做", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["放音樂"]), ...teacherSays(7600, ["植物需要陽光"]), ...teacherSays(9600, ["查明天的天氣"]), ...delegation(11_000, "b")]);
  w.jev.answer = (said) => ({ choice: said === "植物需要陽光" ? "不是對夥伴說的" : "新的事" });
  await w.to(14_000);
  assert.deepEqual(w.jev.asked.map((one) => one.老師剛說的話).sort(), ["放音樂", "植物需要陽光", "查明天的天氣"].sort());
  assert.match(w.agent.of("m2").join(), /老師：放音樂/);
  assert.match(w.agent.of("m3").join(), /老師：查明天的天氣/);
  assert.equal(w.agent.letters.length, 3);
});

test("登記表是空的，兩句連著交代：同一個組員兩句都收到，知道前一句沒有別人做；更早的講課只是背景", async () => {
  const w = await inCall([...teacherSays(500, ["植物需要陽光"]), ...teacherSays(8000, ["放音樂"]), ...teacherSays(9500, ["查明天的天氣"]), ...delegation(11_000, "b")]);
  await w.to(14_000);
  assert.equal(w.agent.letters.length, 1);
  assert.match(w.agent.letters[0]!.text, /不一定是對夥伴說的）：植物需要陽光\n老師（剛剛也說了，沒有交給別人）：放音樂\n老師：查明天的天氣/);
});

test("同一句話晚到幾個字：同一個組員只收到多出來的字", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["字改大", "一點"], { blanks: false }).map((one, i) => (i ? { ...one, at: one.at + 1500 } : one))]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(12_000);
  const got = w.agent.of("m1").slice(1).map((text) => /老師：(.*)/.exec(text)![1]);
  assert.deepEqual(got, ["字改大", "一點"]);
});

test("Jev 沒有回答：有空的組員看得到別人那件事的原話、做到哪裡和問題", async () => {
  const w = await inCall([...ONE_THING, ...wants(6000, "第二份")]);
  w.jev.answer = () => Promise.reject(new Error("no answer"));
  await w.to(5000);
  says(w.buddy, "m1", "question", "要打開哪一份？", "打開講義");
  await w.agent.over("m1");
  await w.to(10_000);
  assert.match(w.agent.of("m2")[0]!, /m1：「打開講義」在等老師回答，老師交代時說「幫我打開講義」，問了老師「要打開哪一份？」/);
});

test("通話中打開隱私模式：前台馬上收到沒有名稱的登記表", async () => {
  const w = await inCall(ONE_THING);
  await w.to(8000);
  w.buddy.settingsChanged({ privacyMode: true });
  await w.pass(100);
  assert.doesNotMatch(w.calls.started[0]!.told.at(-1)!, /講義/);
});

test("講了很久才交代一件事：只有緊接在前面的兩句也問 Jev，其他的講課不送", async () => {
  const lecture = Array.from({ length: 12 }, (_, i) => teacherSays(8000 + i * 3000, [`植物需要陽光${"一二三四五六七八九十上下"[i]}`])).flat();
  const w = await inCall([...ONE_THING, ...lecture, ...wants(44_000, "查明天的天氣")], (_text, member, buddy) => says(buddy, member, "done", "好了", "講義"));
  w.jev.answer = (said) => ({ choice: said.startsWith("植物") ? "不是對夥伴說的" : "新的事" });
  await w.to(50_000);
  assert.deepEqual(w.jev.asked.map((one) => one.老師剛說的話), ["植物需要陽光上", "植物需要陽光下", "查明天的天氣"]);
  assert.equal(w.agent.letters.length, 2);
});
