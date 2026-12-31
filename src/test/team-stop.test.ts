// 「停」 with three 組員 (ADR 0014): which thing stops, what the teacher hears, and that a stopped 組員 takes the next thing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { teacherSays } from "./fake-call";
import { DELETE, inCall, ONE_THING, OPEN, reads, wants } from "./fake-team";

const PRESS = "mcp__agent-desktop__desktop_press";
type Work = Awaited<ReturnType<typeof inCall>>;
const stoppedWords = (w: Work) => w.said().filter((text) => text.startsWith("停掉了："));
const TWO = [...ONE_THING, ...wants(5000, "查明天的天氣")];

test("「停」沒有派工也停：停最近交代的那一件，說出停了哪一件；另一件照樣做", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["停"])]);
  await w.to(9000);
  await w.does("m2");
  await w.to(12_000);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
  assert.deepEqual(stoppedWords(w), ["停掉了：已經停下來了。「查明天的天氣」做到第 1 步。「幫我打開講義」還在做。"]);
  assert.equal(w.jev.asked.length, 1);
  await w.does("m1");
});

test("「停」的時候一步做到一半：老師聽到那一步也算，不是「還沒有做任何一步」", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["停"]), ...teacherSays(16_000, ["停"])]);
  await w.to(9000);
  await w.step("m2", "PowerShell", { command: "long" });
  await w.does("m1");
  await w.step("m1", "PowerShell", { command: "long" });
  await w.to(12_000);
  await w.to(18_000);
  assert.deepEqual(stoppedWords(w), [
    "停掉了：已經停下來了。「查明天的天氣」第 1 步做到一半。「幫我打開講義」還在做。",
    "停掉了：已經停下來了。「幫我打開講義」做了 1 步，第 2 步做到一半。",
  ]);
});

test("「停」的時候只有被擋住或在等的步驟，或組員只是在說話：不算做到一半", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(10_000, ["停"])]);
  await w.to(9000);
  assert.notEqual((await w.step("m1", DELETE.tool, DELETE.input)).answer, null);
  await w.step("m1", "mcp__vans__say", { kind: "started", text: "開始找講義" });
  await w.to(12_000);
  assert.deepEqual(stoppedWords(w), ["停掉了：已經停下來了。「幫我打開講義」還沒有做任何一步。"]);
});

test("有一件正在用畫面：停那一件，不是最近交代的", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["停"])]);
  await w.to(9000);
  const one = await w.step("m1", PRESS, { combo: "right" });
  assert.equal(one.answer, null);
  await w.to(12_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
});

test("都在等老師回答：停最近的那一個，它的問題也沒有了，換下一個問題", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["停"])]);
  await w.to(9000);
  w.buddy.say("m2", { kind: "question", text: "要查哪一個城市？", thing: "查天氣" });
  await w.agent.over("m2");
  w.buddy.say("m1", { kind: "question", text: "要打開哪一份？", thing: "打開講義" });
  await w.agent.over("m1");
  assert.deepEqual(w.said(), ["問題：關於「查天氣」：要查哪一個城市？"]);
  await w.to(12_000);
  assert.deepEqual(w.said().slice(1), ["問題：關於「打開講義」：要打開哪一份？", "停掉了：已經停下來了。「查天氣」還沒有做任何一步。"]);
});

test("「全部停」：在做的、等回答的和排隊的都停；之後的新事照樣做", async () => {
  const w = await inCall([...TWO, ...wants(9000, "把音量調小"), ...wants(13_000, "打開小畫家"), ...teacherSays(18_000, ["全部停"]), ...wants(22_000, "打開計算機")]);
  await w.to(21_000);
  assert.deepEqual([...w.agent.cancelled].sort(), ["m1", "m2", "m3"]);
  assert.equal(w.jev.asked.length, 3);
  assert.equal(w.agent.letters.length, 3);
  assert.deepEqual(w.buddy.history().map(({ error }) => error), ["已取消", "已取消", "已取消", "已取消"]);
  await w.to(26_000);
  assert.equal(w.agent.letters.length, 4);
  assert.match(w.agent.letters[3]!.text, /^【你前面那件「幫我打開講義」老師停掉了。/);
});

test("停掉的組員：後面的步驟都被擋，那一輪結束以後就能接下一件", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["停"]), ...wants(8000, "查明天的天氣"), ...wants(12_000, "把音量調小"), ...wants(16_000, "打開小畫家")]);
  w.agent.stopsAtOnce = false;
  await w.to(5000);
  const one = await w.step("m1", OPEN);
  await w.to(7900);
  await one.over(false);
  assert.match((await w.step("m1", "Read")).answer!, /老師停掉了/);
  await w.to(19_500);
  // Its turn is not over, so the others take the next things, and the last one waits.
  assert.deepEqual(w.agent.letters.map(({ member }) => member), ["m1", "m2", "m3"]);
  await w.agent.over("m1");
  assert.deepEqual(w.agent.letters.at(-1)!.member, "m1");
  assert.match(w.agent.letters.at(-1)!.text, /老師停掉了[\s\S]*老師：打開小畫家/);
  await w.does("m1", OPEN);
});

test("Jev 選「要停」：沒有說是哪一件時照同一套停一件；說了就停那一件；全部就全部停", async () => {
  for (const [answer, cancelled] of [[{ choice: "要停" }, ["m2"]], [{ choice: "要停", mentioned: [1] }, ["m1"]], [{ choice: "要停", all: 0.9 }, ["m1", "m2"]]] as const) {
    const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"])]);
    w.jev.answer = (said) => (said === "先不要弄了" ? { ...answer, mentioned: [...("mentioned" in answer ? answer.mentioned : [])] } : { choice: "新的事" });
    await w.to(15_000);
    assert.deepEqual([...w.agent.cancelled].sort(), cancelled);
  }
});

test("停的同一句話又要一件新的事：停了以後做新的", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "先停下來改查天氣")]);
  w.jev.answer = () => ({ choice: "要停", isNew: 0.9 });
  await w.to(11_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
  assert.match(w.agent.letters.at(-1)!.text, /老師：先停下來改查天氣/);
});

test("剛交代的話還在等 Jev 時說「停」：那件不做，已經在做的不停", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "查明天的天氣"), ...teacherSays(7500, ["停"])]);
  let answer = () => {};
  w.jev.answer = () => new Promise((resolve) => (answer = () => resolve({ choice: "新的事" })));
  await w.to(10_000);
  answer();
  await w.pass();
  assert.equal(w.agent.letters.length, 1);
  assert.deepEqual(w.agent.cancelled, []);
  assert.deepEqual(stoppedWords(w), ["停掉了：已經停下來了。還沒有做任何一步。「幫我打開講義」還在做。"]);
});

test("「停」自己有派工，前面還有講課：照樣停下正在做的那一件", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(5000, ["植物需要陽光"]), ...wants(8000, "停").map((one) => (one.event.type === "delegation" ? { ...one, at: 8300 } : one))]);
  w.jev.answer = () => ({ choice: "不是對夥伴說的" });
  await w.to(12_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
  assert.deepEqual(w.calls.started[0]!.said.filter((one) => one.delegation === "w8000"), [{ text: "", delegation: "w8000" }]);
});

test("沒有事在做時說「停」：什麼都不說，也不問 Jev", async () => {
  const w = await inCall(teacherSays(500, ["停"]));
  await w.to(4000);
  assert.deepEqual([w.said(), w.jev.asked.length], [[], 0]);
});

test("好幾件在做而沒有說停哪一件：所有的同意都取消，要再問", async () => {
  const w = await inCall([...TWO, ...reads(9000, "刪名單", "要刪掉舊名單嗎？"), ...wants(13_000, "好"), ...teacherSays(18_000, ["停"])]);
  w.jev.answer = (said) => ({ choice: said === "好" ? 1 : "新的事" });
  await w.to(8900);
  w.buddy.say("m1", { kind: "question", text: "要刪掉舊名單嗎？", thing: "刪名單" });
  await w.agent.over("m1");
  await w.to(17_000);
  assert.match(w.buddy.registerConsent("m1", ["delete"]), /已經登記/);
  await w.to(20_000);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
  assert.match((await w.step("m1", DELETE.tool, DELETE.input)).answer!, /會刪除，而老師還沒有同意/);
});

test("組員自己停（stop_mine）：不用中斷它那一輪，老師聽到停在哪裡，後面的步驟不做", async () => {
  const w = await inCall([...ONE_THING, ...wants(5000, "講義不用開了")]);
  w.jev.answer = () => ({ choice: 1 });
  await w.to(9000);
  assert.match(w.buddy.stopMine("m1"), /已經停掉/);
  assert.deepEqual(w.agent.cancelled, []);
  assert.deepEqual(stoppedWords(w), ["停掉了：已經停下來了。「幫我打開講義」還沒有做任何一步。"]);
  assert.match((await w.step("m1", OPEN)).answer!, /老師停掉了/);
  assert.match(w.buddy.stopMine("m1"), /沒有在做的事/);
});

test("選單的「全部停止」：沒有通話時也真的停", async () => {
  const w = await inCall(TWO);
  await w.to(9000);
  w.buddy.click();
  await w.pass(500);
  w.buddy.stopAll();
  await w.pass();
  assert.deepEqual([...w.agent.cancelled].sort(), ["m1", "m2"]);
});

test("停掉排隊的事：它不會再開始", async () => {
  const w = await inCall([...TWO, ...wants(9000, "把音量調小"), ...wants(13_000, "打開小畫家"), ...wants(18_000, "小畫家不用了")]);
  w.jev.answer = (said) => (said === "小畫家不用了" ? { choice: "要停", mentioned: [4] } : { choice: "新的事" });
  await w.to(24_000);
  assert.deepEqual(w.agent.cancelled, []);
  await w.agent.over("m1");
  assert.equal(w.agent.letters.length, 3);
});

test("老師回答以後，那個組員又在做了：「停」停正在用畫面的它，不是另一件", async () => {
  const w = await inCall([...TWO, ...reads(9500, "打開講義", "要打開哪一份？"), ...wants(13_000, "第二份"), ...teacherSays(19_000, ["停"])]);
  w.jev.answer = (said) => ({ choice: said === "第二份" ? 1 : "新的事" });
  await w.to(9000);
  w.buddy.say("m1", { kind: "question", text: "要打開哪一份？", thing: "打開講義" });
  await w.agent.over("m1");
  await w.to(17_000);
  await w.does("m1", "mcp__agent-desktop__desktop_snapshot");
  assert.equal((await w.step("m1", PRESS, { combo: "right" })).answer, null);
  await w.to(22_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
});

test("別種說法的停晚到一個字：不會再停下一件", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄", "了"], { blanks: false }).map((one, i) => (i ? { ...one, at: one.at + 3500 } : one))]);
  w.jev.answer = (said) => ({ choice: said.startsWith("先不要弄") ? "要停" : "新的事" });
  await w.to(18_000);
  assert.ok(w.jev.asked.some((one) => one.老師剛說的話 === "先不要弄了"));
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("停的後面晚到一個字，Jev 說是另一件：另一件照樣做，也不會收到那句話", async () => {
  for (const late of [{ choice: 1 }, { choice: "要停", mentioned: [1] }]) {
    const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄", "了"], { blanks: false }).map((one, i) => (i ? { ...one, at: one.at + 3500 } : one))]);
    w.jev.answer = (said) => (said === "先不要弄" ? { choice: "要停" } : said === "先不要弄了" ? late : { choice: "新的事" });
    await w.to(18_000);
    assert.deepEqual(w.agent.cancelled, ["m2"]);
    assert.equal(w.agent.of("m1").length, 1);
  }
});

test("停的那句話後面還有別的交代：用整句判斷，兩個組員都拿到整句，各做自己的部分", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要查", "講義改成第二章"], { blanks: false }).map((one, i) => (i ? { ...one, at: one.at + 1500 } : one))]);
  w.jev.answer = (said) => ({ choice: said === "先不要查" ? "要停" : said.startsWith("先不要查") ? 1 : "新的事", mentioned: said.startsWith("先不要查講義") ? [1, 2] : [] });
  await w.to(17_000);
  assert.deepEqual(w.agent.cancelled, []);
  for (const member of ["m1", "m2"] as const) assert.match(w.agent.of(member).at(-1)!, /老師：先不要查講義改成第二章/);
});
