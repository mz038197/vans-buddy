// Claude Code ends, the 通話 ends, or a new 對話 starts while the 組員 work (ADR 0012 and 0014).
import { test } from "node:test";
import assert from "node:assert/strict";
import { teacherSays } from "./fake-call";
import { inCall, ONE_THING, OPEN, wants } from "./fake-team";

const TWO = [...ONE_THING, ...wants(5000, "查明天的天氣")];
const LOST = /Claude Code 中斷了，不確定做到哪裡，請先看一下結果/;

test("一個組員的 Claude Code 自己結束：只中斷它那一件，老師聽到一次，不重做；下一件事才重新啟動", async () => {
  const w = await inCall([...TWO, ...wants(12_000, "把音量調小")]);
  await w.to(9000);
  await w.does("m1", OPEN);
  w.buddy.membersEnded(["m1"]);
  await w.agent.breaks("process exited unexpectedly", "m1");
  await w.pass(500);
  assert.equal(w.said().filter((text) => LOST.test(text)).length, 1);
  assert.match(w.said().at(-1)!, /關於「幫我打開講義」/);
  assert.equal(w.agent.startCalls, 1);
  await w.does("m2");
  await w.to(16_000);
  await w.agent.ready();
  assert.equal(w.agent.startCalls, 2);
  assert.match(w.agent.of("m1").at(-1)!, /^【夥伴通知。Claude Code 剛才中斷了[\s\S]*「幫我打開講義」[\s\S]*老師：把音量調小/);
});

test("連線程式結束：三件都中斷，老師聽到一句，說出每一件", async () => {
  const w = await inCall(TWO);
  await w.to(9000);
  await w.does("m1");
  await w.does("m2");
  w.buddy.membersEnded(["m1", "m2", "m3"]);
  await w.agent.breaks("Claude Code 已結束", "m1");
  await w.agent.breaks("Claude Code 已結束", "m2");
  await w.pass(500);
  assert.deepEqual(w.said().map((text) => text.replace(LOST, "…")), ["關於「幫我打開講義、查明天的天氣」：…。"]);
  assert.deepEqual(w.buddy.history().map(({ error }) => LOST.test(error ?? "")), [true, true]);
});

test("Claude Code 早就結束了，這時老師才交代：新的那一個收到同一句話，老師不會聽到中斷", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  // The connection tells it in this order.
  const text = w.agent.of("m1")[0]!;
  const original = w.agent.breaks("Claude Code 沒有在執行", "m1", true);
  w.buddy.membersEnded(["m1"]);
  await original;
  await w.agent.ready();
  await w.pass(200);
  assert.equal(w.agent.of("m1").length, 2);
  assert.match(w.agent.of("m1")[1]!, new RegExp(/^老師：.*$/m.exec(text)![0]));
  assert.deepEqual(w.said(), []);
});

test("Claude Code 出錯：老師聽到原因，那個組員能接下一件", async () => {
  const w = await inCall([...ONE_THING, ...wants(6000, "把音量調小")]);
  await w.to(5000);
  await w.agent.breaks("額度用完了", "m1");
  assert.match(w.said().at(-1)!, /^沒有做成：.*額度用完了/);
  await w.to(10_000);
  assert.equal(w.agent.letters.length, 2);
});

test("掛斷以後：最後的話還沒有組員讀完時，三個組員的下一步先等", async () => {
  const w = await inCall([...TWO, ...teacherSays(9000, ["改成第二章"], { lateMs: 200 })]);
  let answer = () => {};
  w.jev.answer = (said) => (said === "改成第二章" ? new Promise((resolve) => (answer = () => resolve({ choice: 1 }))) : { choice: "新的事" });
  await w.to(11_500);
  w.buddy.click();
  await w.pass(300);
  const other = await w.step("m2", "Read");
  assert.equal(other.answer, undefined);
  answer();
  await w.pass(100);
  assert.match(w.agent.of("m1").at(-1)!, /老師：改成第二章/);
  assert.equal(other.answer, undefined);
  await w.step("m1", "Read");
  await w.pass(100);
  assert.equal(other.answer, null);
});

test("掛斷以後做完：響一聲、顯示結果，下次通話先念", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  w.buddy.click();
  await w.pass(500);
  assert.match(w.buddy.say("m1", { kind: "done", text: "講義打開了", thing: "打開講義" }), /現在沒有通話/);
  await w.agent.over("m1");
  assert.deepEqual(w.cues, ["result"]);
  assert.match(w.bubble()!, /講義打開了/);
  assert.match((await w.callAgain()).setup.opening ?? "", /待回報：\n1\. 結果：關於「打開講義」：講義打開了/);
});

test("開新對話：三個都換新，登記表清空，舊的工具不能再說話；之後的事從頭開始", async () => {
  const w = await inCall(TWO);
  await w.to(9000);
  await w.buddy.newConversation();
  assert.equal(w.agent.newConversationCalls, 1);
  assert.deepEqual([...w.agent.cancelled].sort(), ["m1", "m2"]);
  assert.match(w.buddy.say("m1", { kind: "done", text: "好了" }), /沒有念/);
  await w.callAgain(ONE_THING);
  await w.pass(4000);
  assert.equal(w.jev.asked.length, 1);
  assert.equal(w.agent.letters.length, 3);
  assert.doesNotMatch(w.agent.letters.at(-1)!.text, /停掉了|還沒看過的事|天氣/);
});
