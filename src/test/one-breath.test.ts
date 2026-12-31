// A teacher who thinks makes pauses (VC-812, ADR 0014): the parts go to Jev as one text and to a 組員 one time. The shapes are from a real 通話; the sentences are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { delegation, frontSays, teacherSays } from "./fake-call";
import { inCall, ONE_THING, reads, wants } from "./fake-team";

type Work = Awaited<ReturnType<typeof inCall>>;
const asked = (w: Work) => w.jev.asked.map((one) => one.老師剛說的話);
const words = (w: Work) => w.agent.letters.slice(1).map(({ member, text }) => `${member} ${/^老師：(.*)$/m.exec(text)![1]}`);

test("三段話一個派工：一段單獨看像「要停」，接成一句只問一次，不會停掉剛交代的事", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(7000, ["然後標題的部分"]), ...teacherSays(9500, ["等一下喔 我想一下"]), ...teacherSays(12_300, ["就改成比較可愛的字"]), ...delegation(14_500)]);
  // The real Jev took the middle part alone for a stop.
  w.jev.answer = (said) => ({ choice: said === "等一下喔 我想一下" ? "要停" : 1 });
  await w.to(5000);
  w.buddy.say("m1", { kind: "done", text: "打開了", thing: "打開講義" });
  await w.agent.over("m1");
  await w.to(18_000);
  assert.deepEqual(w.agent.cancelled, []);
  assert.deepEqual(asked(w), ["然後標題的部分 等一下喔 我想一下 就改成比較可愛的字"]);
  assert.deepEqual(words(w), ["m1 然後標題的部分 等一下喔 我想一下 就改成比較可愛的字"]);
});

test("真的要停，講一半又重複：接成一句照樣停", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(7000, ["欸等一下等一下"]), ...teacherSays(9200, ["先不要 先不要弄了"]), ...delegation(11_300)]);
  w.jev.answer = () => ({ choice: "要停" });
  await w.to(14_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
  assert.equal(asked(w).length, 1);
});

test("有事在做時邊想邊說，派工最後才來：只問一次，只給一個組員一次", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["幫我找到水果的那一篇"]), ...teacherSays(8900, ["最早"]), ...teacherSays(10_400, ["做的那一個"]), ...delegation(11_900)]);
  w.jev.answer = (said) => (said === "幫我找到水果的那一篇" ? { choice: 1, mentioned: [1], isNew: 0.9 } : { choice: 1 });
  await w.to(18_000);
  assert.deepEqual(words(w), ["m1 幫我找到水果的那一篇 最早 做的那一個"]);
  assert.equal(asked(w).length, 1);
});

test("沒有派工：等 2 秒沒有新的字才問，等到的話接成一句；派工晚到不會再送一次", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["那個標題"]), ...teacherSays(8000, ["改大一點"]), ...delegation(12_500)]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(11_000);
  assert.deepEqual(asked(w), []);
  await w.to(12_300);
  assert.deepEqual(words(w), ["m1 那個標題 改大一點"]);
  await w.to(17_000);
  assert.equal(asked(w).length, 1);
  assert.equal(words(w).length, 1);
});

test("前一句已經照做，隔一下又說一句：只問和只送新的那一句", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["標題改大"]), ...wants(9400, "顏色改成藍的")]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(14_000);
  assert.deepEqual(asked(w), ["標題改大", "顏色改成藍的"]);
  assert.deepEqual(words(w), ["m1 標題改大", "m1 顏色改成藍的"]);
});

test("沒有派工又一直說，沒有停 2 秒：每三句接成一句，後面的「先不要弄了」也問得到", async () => {
  const says = ["第一句講課", "第二句講課", "第三句講課", "第四句講課", "先不要弄了"];
  const w = await inCall([...ONE_THING, ...says.flatMap((text, i) => teacherSays(6000 + i * 1800, [text]))]);
  w.jev.answer = (said) => ({ choice: said.includes("先不要弄了") ? "要停" : "不是對夥伴說的" });
  await w.to(20_000);
  assert.deepEqual(asked(w), ["第一句講課 第二句講課", "第三句講課 第四句講課 先不要弄了"]);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
});

test("前台念完問題以前說的話，不和之後的回答接在一起", async () => {
  const question = "要刪掉舊名單嗎？";
  const w = await inCall([...ONE_THING, ...reads(6000, "刪名單", question), ...teacherSays(7500, ["刪掉"]), ...wants(9600, "嗯我看一下")]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(5000);
  w.buddy.say("m1", { kind: "question", text: question, thing: "刪名單" });
  await w.agent.over("m1");
  await w.to(14_000);
  assert.equal(asked(w).at(-1), "嗯我看一下");
  assert.match(w.agent.of("m1").at(-1)!, /老師：嗯我看一下\n.*可能是回答/);
});

test("接起來很長時，最後的「先不要弄了」還是問得到", async () => {
  const lecture = Array.from({ length: 15 }, () => "植物需要陽光啊");
  const w = await inCall([...ONE_THING, ...teacherSays(6000, lecture), ...teacherSays(22_600, lecture), ...teacherSays(39_200, ["先不要弄了"])]);
  w.jev.answer = (said) => ({ choice: said.endsWith("先不要弄了") ? "要停" : "不是對夥伴說的" });
  await w.to(45_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
});

test("沒有派工時只等老師停 2 秒：前台一直在說話也不會更慢", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["先不要弄了"]), ...[7000, 8500, 10_000, 11_500].flatMap((at) => frontSays(at, "我接著看"))]);
  w.jev.answer = () => ({ choice: "要停" });
  await w.to(10_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
});

test("問題快念完時說「先不要弄了」，念完以後又說一句：停的那句照樣問 Jev", async () => {
  const question = "要刪掉舊名單嗎？";
  const w = await inCall([...ONE_THING, ...wants(3500, "查明天的天氣"), ...reads(8000, "刪名單", question), ...teacherSays(9200, ["先不要弄了"], { lateMs: 200 }), ...teacherSays(10_700, ["嗯我看一下"], { lateMs: 200 }), ...delegation(11_700)]);
  w.jev.answer = (said) => ({ choice: said === "先不要弄了" ? "要停" : said === "嗯我看一下" ? 1 : "新的事" });
  await w.to(7500);
  w.buddy.say("m1", { kind: "question", text: question, thing: "刪名單" });
  await w.agent.over("m1");
  await w.to(17_000);
  assert.deepEqual(asked(w).slice(1), ["先不要弄了", "嗯我看一下"]);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("這句話已經開了一件新的事：另一個組員再轉成新的事時，沒有第三個組員做", async () => {
  const w = await inCall([...ONE_THING, ...wants(6000, "你找的時候另外一個幫我畫小狗")]);
  w.jev.answer = () => ({ choice: 1, mentioned: [1], isNew: 0.9 });
  await w.to(10_000);
  assert.deepEqual(w.agent.letters.map(({ member }) => member), ["m1", "m1", "m2"]);
  w.buddy.passOn("m1", "new");
  await w.pass(100);
  assert.deepEqual(w.agent.of("m3"), []);
});

test("這句話還沒開新的事：組員轉成新的事時，照樣有人做", async () => {
  const w = await inCall([...ONE_THING, ...wants(6000, "幫我畫小狗")]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(10_000);
  w.buddy.passOn("m1", "new");
  await w.pass(100);
  assert.match(w.agent.of("m2").join(), /老師：幫我畫小狗/);
});
