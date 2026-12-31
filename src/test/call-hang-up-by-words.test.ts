// 新版（通話）: the teacher ends the 通話 in any words (ADR 0011, VC-770). The 前台 gives a 派工, and a 組員 hangs up with a tool. Everything is fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontInstructions } from "../core/front";
import { TEXT } from "../core/text";
import { MEMBER_RULES } from "../main/team-rules";
import type { FakeStep } from "./fake-acp-agent";
import { delegation, teacherSays } from "./fake-call";
import { atWork, inCall, LONG, longWork, ONE_THING, wants } from "./fake-team";

const HANG_UP: FakeStep = { tool: "mcp__vans__hang_up" };

test("老師用別的說法要掛電話時，夥伴不自己掛：原話交給組員，由組員決定", async () => {
  for (const words of ["那你幫我掛掉一下", "好了，今天就到這裡，掰掰", "幫我掛掉那個程式"]) {
    const w = await inCall([...teacherSays(1000, [words]), ...delegation(3500, "h")]);
    await w.to(9000);
    assert.equal(w.calls.started[0].endCalls, 0, words);
    assert.equal(w.agent.prompts.length, 1, words);
    assert.ok(w.agent.prompts[0].includes(`老師：${words}`), words);
  }
});

test("組員掛斷：通話馬上結束一次，記錄寫出原因；沒有通話時，組員知道不用掛", async () => {
  const answers: string[] = [];
  const w = await inCall([...teacherSays(1000, ["那你幫我掛掉一下"]), ...delegation(3500, "h")], (_, __, buddy) => void answers.push(buddy.hangUp(), buddy.hangUp()));
  await w.to(9000);
  assert.equal(w.calls.started[0].endCalls, 1);
  assert.equal(w.f.view.state, "idle");
  assert.deepEqual(answers, [TEXT.hungUp, TEXT.noCall]);
  assert.deepEqual(w.f.logLines.filter((line) => line.startsWith("call ends:")), ["call ends: a 組員 hung up"]);
});

test("組員用 hang_up 工具掛斷，關卡讓它過；別的組員照樣做完", async (t) => {
  const w = await atWork(t, { m1: [[[longWork("講義", 1500)], [longWork("下一步", 50)]]], m2: [[[HANG_UP]]] }, [...ONE_THING, ...wants(5000, "那你幫我掛掉一下", "h")], { passMs: 5400 });
  w.jev.answer = () => ({ choice: "新的事" });
  await w.until(() => w.ran().includes(LONG));
  await w.pass(5000);
  await w.until(() => w.told().includes(TEXT.hungUp));
  assert.equal(w.calls.started[0].endCalls, 1);
  await w.until(() => w.work.done.includes("下一步"));
  assert.deepEqual(w.work, { done: ["講義", "下一步"], stopped: [] });
});

test("說明：老師想掛電話時前台一定派工，不說做不到；組員用 hang_up 掛斷", () => {
  const front = frontInstructions("zh-TW");
  for (const part of ["老師想掛電話時，不管怎麼說，都一定要派工", "不要說你沒辦法掛"]) assert.ok(front.includes(part), part);
  assert.ok(MEMBER_RULES.includes("老師想結束和夥伴的通話時，用 hang_up"));
});
