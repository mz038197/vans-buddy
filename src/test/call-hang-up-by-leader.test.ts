// 新版（通話）: the teacher ends the 通話 in any words (ADR 0011, VC-770). The 前台 gives a 派工, and the 組長 hangs up with a tool. Everything is fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontInstructions } from "../core/front";
import { TEXT } from "../core/text";
import { LEAD_RULES, teamSession } from "../main/team-rules";
import type { FakeStep } from "./fake-acp-agent";
import { delegation, teacherSays } from "./fake-call";
import { atWork, inCall, longWork, ONE_THING, OPEN, start, staysOn } from "./fake-team";

const HANG_UP: FakeStep = { tool: "mcp__vans__hang_up" };

test("老師用別的說法要掛電話時，夥伴不自己掛：原話交給組長，由組長決定", async () => {
  for (const words of ["那你幫我掛掉一下", "好了，今天就到這裡，掰掰", "幫我掛掉那個程式"]) {
    const w = await inCall([...teacherSays(1000, [words]), ...delegation(3500, "h"), ...staysOn(60_000)]);
    await w.to(9000);
    assert.equal(w.calls.started[0].endCalls, 0, words);
    assert.equal(w.agent.prompts.length, 1, words);
    assert.ok(w.agent.prompts[0].includes(`老師：${words}`), words);
  }
});

test("組長掛斷：通話馬上結束一次，記錄寫出原因；沒有通話時，組長知道不用掛", async () => {
  const answers: string[] = [];
  const w = await inCall([...teacherSays(1000, ["那你幫我掛掉一下"]), ...delegation(3500, "h"), ...staysOn(60_000)], (_, buddy) => void answers.push(buddy.hangUp(), buddy.hangUp()));
  await w.to(9000);
  assert.equal(w.calls.started[0].endCalls, 1);
  assert.equal(w.f.view.state, "idle");
  assert.deepEqual(answers, [TEXT.hungUp, TEXT.noCall]);
  assert.deepEqual(w.f.logLines.filter((line) => line.startsWith("call ends:")), ["call ends: the 組長 hung up"]);
});

test("組長用 hang_up 工具掛斷，關卡讓它過，組員照樣做完；組員不能用這個工具", async (t) => {
  const w = await atWork(t, { prompts: [[[start("m1", [HANG_UP], [longWork("講義", 1500)], [longWork("下一步", 50)])]], [[HANG_UP]]] }, [...ONE_THING, ...teacherSays(8000, ["那你幫我掛掉一下"]), ...delegation(10_500, "h"), ...staysOn(60_000)]);
  await w.until(() => w.told().includes(TEXT.memberCannotHangUp));
  assert.equal(w.calls.started[0].endCalls, 0);
  await w.until(() => w.started.includes("講義"));
  await w.pass(5000);
  await w.until(() => w.told().includes(TEXT.hungUp));
  assert.equal(w.calls.started[0].endCalls, 1);
  await w.until(() => w.work.done.includes("下一步"));
  assert.deepEqual(w.work, { done: ["講義", "下一步"], stopped: [] });
  assert.ok(teamSession().claudeOptions.agents.member.disallowedTools.includes("mcp__vans__hang_up"));
});

test("說要掛電話以後馬上說「停」，組長讀停的通知時用 hang_up：照樣掛斷；其他工具照舊被擋", async (t) => {
  const prompts: FakeStep[][][] = [[[{ tool: "ToolSearch", ms: 600 }]], [[HANG_UP], [start("m1", [{ tool: OPEN }])]]];
  const w = await atWork(t, { prompts }, [...teacherSays(5500, ["那你幫我掛掉一下"]), ...delegation(8000, "h"), ...teacherSays(9500, ["停"]), ...staysOn(60_000)]);
  await w.pass(2500);
  await w.until(() => w.ran().includes("ToolSearch"));
  await w.pass(3000);
  await w.until(() => w.order().filter((x) => x === "over").length === 2);
  assert.match(w.prompts()[1], /老師說停/);
  assert.deepEqual(w.told(), [TEXT.hungUp, TEXT.leaderStopped]);
  assert.equal(w.calls.started[0].endCalls, 1);
});

test("說明：老師想掛電話時前台一定派工，不說做不到；組長用 hang_up 掛斷", () => {
  const front = frontInstructions("zh-TW");
  for (const part of ["老師想掛電話時，不管怎麼說，都一定要派工", "不要說你沒辦法掛"]) assert.ok(front.includes(part), part);
  assert.ok(LEAD_RULES.includes("老師想結束和夥伴的通話時，用 hang_up 掛斷"));
});
