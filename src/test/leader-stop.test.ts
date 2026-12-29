// 「停」, 「全部停」, a stop of the 組長, and 補充 (ADR 0012, VC-654). Everything is fake: the 通話, the 組長, the 組員 and their work.
// Most tests have the real ACP client, 工具關卡 hooks and 夥伴 MCP, because a stop must also reach the tool that a 組員 uses now.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { LEAD_RULES, teamSession } from "../main/team-rules";
import type { FakeStep } from "./fake-acp-agent";
import { delegation, teacherSays } from "./fake-call";
import { ask, atWork, DELETE, inCall, LONG, longWork, ONE_THING, OPEN, permit, register, say, startThing, stopMember, tell } from "./fake-team";

// atWork() is at 6300 in the 通話 when it gives the test its first turn.

/** Longer than the fake work, so that work that was not stopped is done. */
const workTime = () => new Promise((resolve) => setTimeout(resolve, 600));
const stops = (w: Awaited<ReturnType<typeof atWork>>) => w.said().filter((s) => s.text.startsWith("停掉了："));
/** The 組長 gets it at about `startMs` + 3000. */
const order = (startMs: number, text: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + 2000)];
const HANDOUT = startThing("打開講義", "m1", [{ tool: OPEN }], [longWork("講義")], [{ tool: OPEN }]);

// ---- 「停」 and 「全部停」 of the teacher ----

for (const words of ["停", "全部停"]) {
  test(`整句「${words}」：夥伴直接停，組員正在用的工具中斷，工作沒有做完；老師聽到停在哪裡，組長知道停了什麼、做到哪裡`, async (t) => {
    const w = await atWork(t, { prompts: [[[HANDOUT]]] }, [...ONE_THING, ...teacherSays(6500, [words])]);
    await w.until(() => w.started.length === 1);
    await w.pass(3000);
    await w.until(() => w.prompts().length === 2);
    // The 組長 had no part in it.
    assert.deepEqual(stops(w).map((s) => s.text), ["停掉了：已經停下來了。「打開講義」做到第 2 步。"]);
    assert.match(w.prompts()[1], /夥伴通知.*「打開講義」（組員 m1）做到第 2 步.*long_work/);
    await workTime();
    assert.deepEqual(w.work, { done: [], stopped: ["講義"] });
    assert.deepEqual(w.ran(), ["Agent", OPEN, LONG]);
  });
}

// Claude Code lets a subagent start its own subagents (code.claude.com/docs/en/sub-agents). The 夥伴 does not hear of these, so it cannot stop them.
test("組員不能再開幫手：它自己做，所以「停」以後沒有工作還在做", async (t) => {
  const helper = startThing("找圖片", "h1", [longWork("幫手")]);
  const w = await atWork(t, { prompts: [[[startThing("打開講義", "m1", [helper], [longWork("講義")])]]] }, [...ONE_THING, ...teacherSays(6500, ["停"])]);
  await w.until(() => w.started.includes("講義"));
  await w.pass(3000);
  await w.until(() => w.prompts().length === 2);
  assert.deepEqual(w.work.done, []); // The stop came before the end of any work.
  await workTime();
  assert.deepEqual(w.work, { done: [], stopped: ["講義"] });
  assert.deepEqual(w.told(), [TEXT.memberCannotStart]);
  assert.deepEqual(w.ran(), ["Agent", LONG]);
  assert.ok(teamSession().claudeOptions.agents.member.disallowedTools.includes("Agent"));
});

/** A 組員 uses a skill that starts a helper (`context: fork`). `ms`: the time before the first step of the helper. */
const skill = (ms: number, ...inside: FakeStep[][]): FakeStep => ({ tool: "Skill", input: { skill: "find-pictures" }, helper: "h1", inside, ms });
for (const [when, one, before] of [
  ["幫手正在做時", skill(0, [{ tool: "Read", ms: 400 }], [{ tool: "Grep" }]), ["Agent", "Skill", "Read"]],
  ["幫手還沒做第一步時", skill(400, [{ tool: "Read" }], [{ tool: "Grep" }]), ["Agent", "Skill"]],
] as const) {
  test(`組員用技能開了幫手，${when}說「停」：夥伴停那個組員，幫手也停，後面一步都不做`, async (t) => {
    const w = await atWork(t, { prompts: [[[startThing("找圖片", "m1", [one], [{ tool: OPEN }])]]] }, [...ONE_THING, ...teacherSays(6500, ["停"])]);
    await w.until(() => w.ran().length === before.length);
    await w.pass(3000);
    await w.until(() => w.prompts().length === 2);
    assert.ok(w.lines().some((m) => m.method === "session/cancel" && m.params.sessionId === "m1"));
    await workTime();
    assert.deepEqual(w.ran(), before);
  });
}

test("沒有人說「停」時，技能開的幫手做得完，組員接著做", async (t) => {
  const w = await atWork(t, { prompts: [[[startThing("找圖片", "m1", [skill(0, [{ tool: "Read" }], [{ tool: "Grep" }])], [{ tool: OPEN }])]]] });
  await w.until(() => w.ran().includes(OPEN));
  assert.deepEqual(w.ran(), ["Agent", "Skill", "Read", "Grep", OPEN]);
  assert.deepEqual(w.told(), []);
});

// Such a command goes on after its 組員 is done, and then no stop reaches it (tried with the real one, VC-760).
for (const step of [
  { tool: "Bash", input: { command: "npm run watch", run_in_background: true } },
  { tool: "PowerShell", input: { command: "npm run watch", run_in_background: true } },
  { tool: "Monitor", input: { command: "tail -f log.txt", description: "看記錄" } },
]) {
  test(`組員在背景用 ${step.tool} 執行指令：關卡擋住，請它在前景跑；它在前景跑就照做`, async (t) => {
    const shell = step.tool === "PowerShell" ? "PowerShell" : "Bash";
    const front = [[{ tool: shell, input: { command: "npm test" } }], [{ tool: shell, input: { command: "npm test", run_in_background: false } }]];
    const w = await atWork(t, { prompts: [[[startThing("跑測試", "m1", [step], ...front)]]] });
    await w.until(() => w.ran().length === 3);
    assert.deepEqual(w.told(), [TEXT.memberWorksInFront]);
    assert.deepEqual(w.ran(), ["Agent", shell, shell]);
  });
}

test("老師說的話裡有「停」，但不是整句：夥伴不停", async (t) => {
  const w = await atWork(t, { prompts: [[[HANDOUT]]] }, [...ONE_THING, ...teacherSays(6500, ["停車場在哪裡"])]);
  await w.until(() => w.started.length === 1);
  await w.pass(3000);
  await w.until(() => w.work.done.length === 1);
  assert.deepEqual(stops(w), []);
});

test("停掉以後，那個組員後面的步驟都被擋住，它自己沒有停下來時也一樣；組長還能做事，新的組員照樣做得完", async (t) => {
  const deaf: FakeStep = { ...startThing("打開講義", "m1", [longWork("講義")], [{ tool: OPEN }], [{ tool: "Bash" }]), deaf: true };
  const w = await atWork(
    t,
    { prompts: [[[deaf]], [], [[say("start", "正在查天氣", 2)], [startThing("查天氣", "m2", [longWork("天氣", 50)])]]], ends: [[], [[say("done", "明天會下雨", 2)]]] },
    [...ONE_THING, ...teacherSays(6500, ["停"]), ...order(12_000, "查明天的天氣")],
  );
  await w.until(() => w.started.length === 1);
  await w.pass(3000);
  await w.until(() => w.told().filter((text) => text === TEXT.stepsStopped).length === 2);
  await w.pass(6000);
  await w.until(() => w.said().some((s) => s.text === "結果：明天會下雨"));
  assert.deepEqual(w.work, { done: ["天氣"], stopped: ["講義"] });
  assert.ok(!w.ran().includes(OPEN) && !w.ran().includes("Bash"));
});

test("停的時候正在等關卡回答的步驟，也不做", async (t) => {
  const w = await atWork(t, { prompts: [[[startThing("打開講義", "m1", [longWork("講義"), { tool: OPEN, together: true }])]]] }, [...ONE_THING, ...teacherSays(6500, ["停"])]);
  await w.until(() => w.started.length === 1);
  await w.pass(3000);
  await w.until(() => w.told().includes(TEXT.stepsStopped));
  await workTime();
  assert.deepEqual(w.ran(), ["Agent", LONG]);
});

test("登記過同意的組員停掉以後，刪除照樣被擋", async (t) => {
  const deaf: FakeStep = { ...startThing("刪除舊名單", "m1", [longWork("找名單")], [DELETE]), deaf: true };
  const w = await atWork(t, { prompts: [[[deaf], [register("m1", "delete")]]] }, [...ONE_THING, ...teacherSays(6500, ["停"])]);
  await w.until(() => w.started.length === 1 && w.told().includes(TEXT.consentRegistered(["delete"])));
  await w.pass(3000);
  await w.until(() => w.told().includes(TEXT.stepsStopped));
  assert.ok(!w.ran().includes("Bash"));
});

test("老師交代以後馬上說「停」：組長還沒派組員，所以不做；組長那一輪後面的步驟都被擋", async (t) => {
  const w = await atWork(t, { prompts: [[[{ tool: "ToolSearch", ms: 600 }], [say("start", "正在打開講義")], [HANDOUT]]] }, [...ONE_THING, ...teacherSays(6500, ["停"])]);
  await w.until(() => w.ran().includes("ToolSearch"));
  await w.pass(3000);
  await w.until(() => w.prompts().length === 2 && w.order().includes("over"));
  assert.deepEqual(w.told(), [TEXT.leaderStopped, TEXT.leaderStopped]);
  assert.deepEqual(w.ran(), ["ToolSearch"]);
  assert.deepEqual(w.said().filter((s) => s.text).map((s) => s.text), ["停掉了：已經停下來了。還沒有做任何一步。"]);
});

for (const words of ["停", "全部停"]) {
  test(`一件做完，組長自己開始下一輪、還沒派下一件時說「${words}」：那一輪後面的步驟都不做，老師和組長都知道；之後說的新事照樣做`, async (t) => {
    const w = await atWork(
      t,
      {
        prompts: [[[startThing("打開講義", "m1", [{ tool: OPEN }])]], [], [[startThing("找照片", "m3", [longWork("照片", 50)])]]],
        ends: [[[{ tool: "ToolSearch", ms: 600 }], [startThing("查天氣", "m2", [longWork("天氣", 50)])]]],
      },
      [...ONE_THING, ...teacherSays(6500, [words]), ...order(12_000, "找校慶的照片")],
    );
    await w.until(() => w.ran().includes("ToolSearch"));
    await w.pass(3000);
    // The fake 組長 does not hear the cancellation, so only the gate holds that turn back.
    await w.until(() => w.order().filter((x) => x === "over").length === 2);
    assert.deepEqual(w.told(), [TEXT.leaderStopped]);
    assert.deepEqual(w.work.done, []);
    assert.deepEqual(stops(w).map((s) => s.text), ["停掉了：已經停下來了。"]);
    assert.match(w.prompts()[1], /老師說停.*還沒做的事.*都停了/);
    await w.pass(6000);
    await w.until(() => w.work.done.length === 1);
    assert.deepEqual(w.work.done, ["照片"]);
  });
}

for (const second of ["停", "全部停"]) {
  test(`說「停」以後，組長還沒讀到通知又說「${second}」：組長照樣知道停了什麼、做到哪裡，也知道全部都停了；它自己開始的那一輪不再派下一件`, async (t) => {
    const w = await atWork(
      t,
      {
        // The 組長 is still in its first turn, so it cannot read the first notice yet.
        prompts: [[[HANDOUT], [{ tool: "ToolSearch", ms: 1200 }]]],
        ends: [[[startThing("查天氣", "m2", [longWork("天氣", 50)])]]],
      },
      [...ONE_THING, ...teacherSays(6500, ["停"]), ...teacherSays(9500, [second])],
    );
    await w.until(() => w.started.length === 1);
    await w.pass(2500);
    await w.until(() => w.work.stopped.length === 1);
    await w.pass(3500);
    await w.until(() => w.prompts().length === 3 && w.order().filter((x) => x === "over").length === 3);
    assert.deepEqual(w.told(), [TEXT.leaderStopped]);
    assert.deepEqual(w.work, { done: [], stopped: ["講義"] });
    assert.match(w.prompts()[2], /老師說停.*「打開講義」（組員 m1）做到第 2 步.*long_work.*還沒做的事.*都停了/);
    assert.equal(stops(w).filter((s) => s.text.includes("打開講義")).length, 1);
  });
}

test("第一個「停」的通知讀過了，停掉的組員讓組長開始的那一輪還沒完：再說「停」時照樣擋住，也告訴組長", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6500, ["停"]), ...teacherSays(12_000, ["停"])]);
  await w.to(5000);
  w.buddy.memberChanged("m1", true);
  await w.to(10_000);
  w.buddy.memberChanged("m1", false, true);
  w.agent.hold();
  await w.to(15_000);
  assert.equal(w.agent.prompts.length, 3);
  assert.match(w.agent.prompts[2], /還沒做的事.*都停了/);
  assert.equal(await w.buddy.toolGate.mayRun("a1", "Agent"), TEXT.leaderStopped);
});

test("組長還在讀停的通知時，步驟都被擋；老師說的新事等它讀完才送，所以不會被擋", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6500, ["全部停"]), ...order(9000, "查天氣")]);
  await w.to(5000);
  w.buddy.memberChanged("m1", true);
  w.agent.hold();
  await w.to(14_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.equal(await w.buddy.toolGate.mayRun("a1", "Agent"), TEXT.leaderStopped);
  w.buddy.toolGate.batchOver(["a1"]);
  w.agent.release();
  await w.to(14_100);
  assert.match(w.agent.prompts[2], /老師：查天氣/);
  assert.equal(await w.buddy.toolGate.mayRun("a2", "Agent"), null);
});

test("組長讀過做完的事以後，沒有事在做：說「停」時夥伴不說話", async () => {
  const w = await inCall([...ONE_THING, ...order(6000, "謝謝"), ...teacherSays(12_000, ["停"])]);
  await w.to(5000);
  w.buddy.memberChanged("m1", true);
  w.buddy.memberChanged("m1", false);
  await w.to(16_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.ok(!w.said().some((s) => s.text.startsWith("停掉了：")));
  assert.equal(await w.buddy.toolGate.mayRun("a1", "Agent"), null);
});

test("「停」來的時候組員正要開始：它一出現就停，第一步也不做；之後可以派新的", async (t) => {
  const w = await atWork(t, { prompts: [[[{ tool: "ToolSearch" }]]] }, [...ONE_THING, ...teacherSays(6500, ["停"])]);
  await w.until(() => w.order().includes("over"));
  const { toolGate } = w.buddy;
  assert.equal(await toolGate.mayRun("a1", "Agent", "", { description: "打開講義" }), null);
  await w.pass(3000);
  assert.deepEqual(stops(w).map((s) => s.text), ["停掉了：已經停下來了。「打開講義」還沒有做任何一步。"]);
  assert.equal(await toolGate.mayRun("s1", OPEN, "m1"), TEXT.stepsStopped);
  w.buddy.memberChanged("m1", true);
  toolGate.ended("a1", true);
  await w.until(() => w.lines().some((m) => m.method === "session/cancel" && m.params.sessionId === "m1"));
  assert.equal(await toolGate.mayRun("s2", OPEN, "m1"), TEXT.stepsStopped);
  assert.equal(await toolGate.mayRun("a2", "Agent", "", { description: "查天氣" }), null);
  w.buddy.memberChanged("m2", true);
  assert.equal(await toolGate.mayRun("s3", OPEN, "m2"), null);
});

test("同一句「停」又多了字時，只停一次；掛斷以前最後說的「停」也算", async () => {
  const w = await inCall([...teacherSays(6000, ["停"]), ...teacherSays(6200, ["吧"], { lateMs: 2500 })]);
  w.buddy.memberChanged("m1", true);
  await w.to(12_000);
  assert.deepEqual(w.agent.stopped, ["m1"]);
  assert.equal(w.said().length, 1);
  const last = await inCall(teacherSays(6000, ["停"]));
  last.buddy.memberChanged("m1", true);
  await last.to(7300);
  assert.deepEqual(last.agent.stopped, []);
  last.buddy.click();
  assert.deepEqual(last.agent.stopped, ["m1"]);
});

test("沒有事在做時說「停」：不告訴老師停掉了什麼，也不打擾組長", async () => {
  const w = await inCall(teacherSays(6000, ["停"]));
  await w.to(9000);
  assert.deepEqual(w.said(), []);
  assert.deepEqual(w.agent.prompts, []);
});

test("「全部停」：剛剛說的、還沒送給組長的事也不做；之後說的照樣送", async () => {
  const script = [...teacherSays(500, ["幫我打開講義"], { lateMs: 1500 }), ...delegation(3500, "a"), ...teacherSays(2500, ["全部停"], { lateMs: 200 }), ...order(9000, "查天氣")];
  const w = await inCall(script);
  await w.to(8000);
  assert.deepEqual(w.said().map((s) => s.text), ["", "停掉了：已經停下來了。還沒有做任何一步。"]);
  assert.ok(!w.agent.prompts.some((text) => text.includes("打開講義")), w.agent.prompts.join("\n"));
  await w.to(13_000);
  assert.match(w.agent.prompts.at(-1)!, /老師：查天氣/);
  assert.doesNotMatch(w.agent.prompts.at(-1)!, /打開講義/);
});

// ---- the 組長 stops ----

test("「天氣不用查了」：組長停那個組員，效果和夥伴停的一樣", async (t) => {
  const weather: FakeStep = { ...startThing("查天氣", "m1", [longWork("天氣")], [DELETE]), deaf: true };
  const w = await atWork(t, { prompts: [[[weather], [register("m1", "delete")]], [[stopMember("m1")]]] }, [...ONE_THING, ...order(6500, "天氣不用查了")]);
  await w.until(() => w.started.length === 1 && w.told().length === 1);
  await w.pass(4500);
  await w.until(() => w.told().includes(TEXT.stepsStopped));
  await workTime();
  assert.deepEqual(w.work, { done: [], stopped: ["天氣"] });
  assert.ok(!w.ran().includes("Bash"));
  assert.deepEqual(stops(w).map((s) => s.text), ["停掉了：已經停下來了。「查天氣」做到第 1 步。"]);
  assert.ok(w.told().some((text) => /^已經停掉：「查天氣」（組員 m1）做到第 1 步/.test(text)));
  // The answer of the tool told the 組長 all of it.
  assert.equal(w.prompts().length, 2);
  // Claude Code gets the stop too, not only the 夥伴 tool.
  assert.ok(w.lines().some((m) => m.method === "session/cancel" && m.params.sessionId === "m1"));
});

test("「天氣不用查了」，但那個組員正停下來等老師回答：組長停它時，也照樣擋住、問題失效、老師聽到停在哪裡", async (t) => {
  const question: FakeStep = { ...ask("查天氣", "哪裡的天氣？"), input: { ...ask("查天氣", "哪裡的天氣？").input, member: "m1" } };
  const w = await atWork(
    t,
    { prompts: [[[startThing("查天氣", "m1", [{ tool: "Read" }])]], [[stopMember("m1")], [ask("印講義", "要印幾份？", 2)]]], ends: [[[register("m1", "delete")], [question]]] },
    [...ONE_THING, ...order(6500, "天氣不用查了")],
  );
  await w.until(() => w.said().some((s) => s.text.endsWith("哪裡的天氣？")));
  await w.pass(4500);
  await w.until(() => w.said().some((s) => s.text.endsWith("要印幾份？")));
  assert.deepEqual(stops(w).map((s) => s.text), ["停掉了：已經停下來了。「查天氣」做到第 1 步。"]);
  assert.equal(await w.buddy.toolGate.mayRun("s1", "Bash", "m1", DELETE.input), TEXT.stepsStopped);
  assert.ok(w.told().some((text) => /^已經停掉：「查天氣」（組員 m1）/.test(text)));
});

test("組長停已經做完、不認得或停過的組員：組長會知道沒有停，老師不會聽到，做完的也還能再叫回來", async () => {
  const w = await inCall([]);
  w.buddy.memberChanged("m1", true);
  w.buddy.memberChanged("m1", false);
  assert.equal(w.buddy.stopMember("m1"), TEXT.memberIsDone);
  assert.equal(w.buddy.stopMember("m9"), TEXT.noSuchMember("m9"));
  w.buddy.memberChanged("m2", true);
  assert.match(w.buddy.stopMember("m2"), /^已經停掉/);
  assert.equal(w.buddy.stopMember("m2"), TEXT.memberStoppedBefore);
  assert.deepEqual(w.agent.stopped, ["m2"]);
  assert.deepEqual(w.said(), []);
  assert.deepEqual(w.agent.prompts, []);
  assert.equal(await w.buddy.toolGate.mayRun("s2", "SendMessage", "", { to: "m1" }), null);
});

test("組長用 TaskStop 時，關卡告訴它改用 stop_member，組員還在做；組員不能用 stop_member", async (t) => {
  const w = await atWork(t, { prompts: [[[startThing("打開講義", "m1", [longWork("講義")], [stopMember("m1")])], [{ tool: "TaskStop", input: { task_id: "m1" } }]]] });
  await w.until(() => w.told().includes(TEXT.memberCannotStop));
  assert.ok(w.told().includes(TEXT.useStopMember));
  assert.deepEqual(w.work, { done: ["講義"], stopped: [] });
  assert.deepEqual(w.ran(), ["Agent", LONG]);
  assert.ok(teamSession().claudeOptions.agents.member.disallowedTools.includes("mcp__vans__stop_member"));
});

test("不是夥伴停的，Claude Code 回報組員停掉時，工具照樣中斷，老師也聽到", async (t) => {
  const w = await atWork(t, { prompts: [[[HANDOUT]]] });
  await w.until(() => w.started.length === 1);
  w.buddy.memberChanged("m1", false, true);
  await w.until(() => w.work.stopped.length === 1);
  assert.equal(stops(w).length, 1);
});

test("停掉的組員不能再叫回來，組長會知道要開新的", async (t) => {
  const w = await atWork(t, { prompts: [[[HANDOUT]], [], [[tell("m1", [{ tool: "Read" }])], [startThing("打開講義", "m2", [{ tool: "Read" }])]]] }, [
    ...ONE_THING, ...teacherSays(6500, ["停"]), ...order(12_000, "繼續打開講義"),
  ]);
  await w.until(() => w.started.length === 1);
  await w.pass(3000);
  await w.until(() => w.prompts().length === 2);
  await w.pass(6000);
  await w.until(() => w.ran().includes("Read"));
  assert.deepEqual(w.told(), [TEXT.memberStopped]);
  assert.deepEqual(w.ran(), ["Agent", OPEN, LONG, "Agent", "Read"]);
});

// ---- a question of a 組員 that is stopped ----

test("組員等權限時停掉它：請求不允許，那一步沒有做，為它問的問題也失效", async (t) => {
  const w = await atWork(
    t,
    { prompts: [[[startThing("查日期", "m1", [{ tool: "Bash", permission: true }])]], [[ask("查日期", "要允許它執行指令嗎？")]], [[permit(1, true)], [ask("查天氣", "哪裡的天氣？")]]] },
    [...ONE_THING, ...teacherSays(6500, ["停"])],
  );
  await w.until(() => w.said().some((s) => s.text.endsWith("要允許它執行指令嗎？")));
  await w.pass(3000);
  await w.until(() => w.lines().some((m) => m.result?.outcome?.outcome === "cancelled"));
  // The next turn is the notice, which this 組長 uses for its next try.
  await w.until(() => w.told().includes(TEXT.permissionGone(1)));
  assert.ok(!w.ran().includes("Bash"));
  await w.until(() => w.said().some((s) => s.text.endsWith("哪裡的天氣？")));
});

test("組員停下來等老師回答時說「停」：問題失效，10 分鐘後不再通知，那個組員也不能再做", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(9000, ["停"])]);
  await w.to(5000);
  w.buddy.memberChanged("m1", true);
  w.buddy.memberChanged("m1", false);
  w.buddy.say({ kind: "question", text: "哪一份講義？", about: 1, thing: "打開講義", read: 1, member: "m1" });
  w.buddy.toolGate.registerConsent("m1", ["delete"]);
  await w.to(12_000);
  assert.match(w.agent.prompts[1], /還在等的問題也都停了/);
  assert.equal(await w.buddy.toolGate.mayRun("s1", OPEN, "m1"), TEXT.stepsStopped);
  assert.equal(w.buddy.say({ kind: "question", text: "哪裡的天氣？", about: 1, thing: "查天氣", read: 1 }), TEXT.questionAsked);
  w.buddy.stopAll();
  await w.to(12_000 + 11 * 60_000);
  assert.ok(!w.agent.prompts.some((text) => text.includes("過了 10 分鐘")));
});

test("停一個組員時，別件事的問題還在等", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(9000, ["停"])]);
  await w.to(5000);
  w.buddy.memberChanged("m1", true);
  w.buddy.say({ kind: "question", text: "哪裡的天氣？", about: 1, thing: "查天氣", read: 1 });
  await w.to(12_000);
  assert.deepEqual(w.agent.stopped, ["m1"]);
  assert.equal(w.buddy.say({ kind: "question", text: "要印嗎？", about: 1, thing: "印講義", read: 1 }), TEXT.questionWaits("哪裡的天氣？", 1));
});

// ---- 「全部停止」 in the menu ----

test("右鍵選單的「全部停止」：沒有通話時也真的停", async (t) => {
  const w = await atWork(t, { prompts: [[[HANDOUT]]] });
  await w.until(() => w.started.length === 1);
  w.buddy.click();
  w.buddy.stopAll();
  await w.until(() => w.work.stopped.length === 1);
  await workTime();
  assert.deepEqual(w.work, { done: [], stopped: ["講義"] });
  assert.deepEqual(stops(w), []);
  await w.until(() => w.prompts().length === 2);
  assert.doesNotMatch(w.prompts()[1], /已經告訴老師/);
});

test("「全部停止」不用網路：組長收不到通知時，組員照樣停", async () => {
  const w = await inCall([], () => {
    throw new Error("沒有網路");
  });
  w.buddy.memberChanged("m1", true);
  w.buddy.click();
  w.buddy.stopAll();
  assert.deepEqual(w.agent.stopped, ["m1"]);
  assert.equal(await w.buddy.toolGate.mayRun("s1", OPEN, "m1"), TEXT.stepsStopped);
});

// ---- 補充 ----

test("補充送給原來的組員：手上那一步做完才讀到，不停也不重開，登記也還在", async (t) => {
  const w = await atWork(
    t,
    { prompts: [[[startThing("整理名單", "m1", [longWork("名單", 600)])], [register("m1", "delete")]], [[tell("m1", [DELETE])]]] },
    [...ONE_THING, ...order(6500, "舊的也刪掉")],
  );
  await w.until(() => w.started.length === 1);
  await w.pass(4500);
  await w.until(() => w.ran().includes("SendMessage"));
  assert.deepEqual(w.work, { done: [], stopped: [] });
  await w.until(() => w.ran().includes("Bash"));
  assert.deepEqual(w.work, { done: ["名單"], stopped: [] });
  assert.equal(w.ran().filter((tool) => tool === "Agent").length, 1);
});

test("剛做完的組員也能接著做；它接著做時說「停」，也真的停", async (t) => {
  const w = await atWork(
    t,
    { prompts: [[[startThing("打開講義", "m1", [{ tool: OPEN }])]], [[tell("m1", [longWork("放大")])]]], ends: [[[say("done", "講義打開了")]]] },
    [...ONE_THING, ...order(6500, "再放大"), ...teacherSays(11_000, ["停"])],
  );
  await w.until(() => w.said().some((s) => s.text === "結果：講義打開了"));
  await w.pass(4500);
  await w.until(() => w.started.length === 1);
  await w.pass(5500);
  await workTime();
  assert.deepEqual(w.work, { done: [], stopped: ["放大"] });
  assert.deepEqual(stops(w).map((s) => s.text), ["停掉了：已經停下來了。「打開講義」做到第 2 步。"]);
});

test("組員做了幾步、問完又被叫回來時說「停」：步數接著算，不會說還沒有做任何一步", async () => {
  const w = await inCall(teacherSays(6500, ["停"]));
  await w.to(5000);
  const { toolGate } = w.buddy;
  w.buddy.memberChanged("m1", true);
  for (const id of ["s1", "s2"]) {
    assert.equal(await toolGate.mayRun(id, OPEN, "m1"), null);
    toolGate.ended(id, true);
  }
  w.buddy.memberChanged("m1", false);
  assert.equal(await toolGate.mayRun("c1", "SendMessage", "", { to: "m1" }), null);
  w.buddy.memberChanged("m1", true);
  await w.to(10_000);
  assert.deepEqual(w.said().map((s) => s.text), ["停掉了：已經停下來了。做到第 2 步。"]);
});

// ---- the instructions ----

test("組長的說明：補充交給原來的組員，用 stop_member 停一件，不重停夥伴停掉的，也不說已經復原", () => {
  for (const part of [
    "用 SendMessage 交給原來的組員，不要停掉它，也不要重開",
    "用 stop_member 停那個組員，member 填它的 agentId",
    "老師只說「停」或「全部停」時，夥伴已經自己停了",
    "停掉的組員不能再叫回來",
    "不要說已經復原",
    "member 填它的 agentId",
  ]) assert.ok(LEAD_RULES.includes(part), part);
});
