// 新版（通話）: the 工具關卡 (VC-349). The fake ACP agent asks over the real HTTP hooks, as Claude Code did in VC-337.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ToolGateHook } from "../main/tool-gate-hook";
import type { FakeStep } from "./fake-acp-agent";
import { aMoment, atWork, plainGate } from "./fake-gate";
import { TEXT } from "../core/text";
import { audio } from "./fakes";

const FILL = "mcp__agent-desktop__desktop_set_value";
const SUBMIT = "mcp__agent-desktop__desktop_press";
const CLICK = "mcp__agent-desktop__desktop_click";
const FIND = "mcp__vans__find_files";

test("同一批的前一步失敗：後面的步驟都不做，下一批照做", async (t) => {
  const w = await atWork(t, [[{ tool: FILL, how: "fails" }, { tool: SUBMIT }, { tool: FIND }], [{ tool: FIND }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), [FILL, FIND]);
});

test("前一步成功：後一步照做", async (t) => {
  const w = await atWork(t, [[{ tool: FILL }, { tool: SUBMIT }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), [FILL, SUBMIT]);
});

test("前一步被 Claude Code 自己擋掉，也算沒有做成", async (t) => {
  for (const how of ["refused", "invalid"] as const) {
    const w = await atWork(t, [[{ tool: FILL, how }, { tool: SUBMIT }], [{ tool: FIND }]]);
    await w.go();
    await w.over();
    assert.deepEqual(w.ran(), [FIND], how);
  }
});

test("同時開始的步驟：後一步等前一步的結果", async (t) => {
  const w = await atWork(t, [[{ tool: FILL, how: "fails", ms: 100 }, { tool: FIND, together: true }], [{ tool: FILL, ms: 100 }, { tool: FIND, together: true }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), [FILL, FILL, FIND]);
});

test("前一步不見了，沒有人問它也沒有結果：5 秒後擋住後一步，不會卡住", async (t) => {
  const w = await atWork(t, [[{ tool: FILL, how: "lost" }, { tool: SUBMIT }], [{ tool: FIND }]]);
  await w.go();
  await aMoment();
  assert.deepEqual(w.ran(), []);
  await w.pass(5000);
  await w.over();
  assert.deepEqual(w.ran(), [FIND]);
});

// A 組員 cannot use Agent. A skill can start a helper (context: fork).
test("技能開的幫手：它的步驟不等叫它的那一步；它裡面失敗的步驟，不擋外面的步驟", async (t) => {
  const inside: FakeStep[][] = [[{ tool: FILL, how: "fails" }, { tool: SUBMIT }], [{ tool: FIND }]];
  const w = await atWork(t, [[{ tool: "Skill", inside }, { tool: "Read" }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), ["Skill", FILL, FIND, "Read"]);
});

test("聽寫時：不用畫面的步驟照做，用畫面的步驟等；貼上以後才繼續", async (t) => {
  for (const tool of [CLICK, "mcp__vans__show_page", "mcp__vans__open_page"]) {
    const w = await atWork(t, [[{ tool: FIND }, { tool }]]);
    await w.pass(3500);
    w.buddy.wakeKeyDown();
    await w.pass(1700);
    await w.until(() => w.ran().length === 1);
    await aMoment();
    assert.deepEqual(w.ran(), [FIND]);
    w.buddy.wakeKeyUp();
    await aMoment();
    assert.deepEqual(w.ran(), [FIND]); // the text is not pasted yet
    await w.buddy.recorded(audio());
    assert.equal(w.pasted.length, 1);
    await w.over();
    assert.deepEqual(w.ran(), [FIND, tool]);
  }
});

test("已經開始的步驟不會被聽寫打斷", async (t) => {
  const w = await atWork(t, [[{ tool: CLICK, ms: 200 }]]);
  await w.go();
  await w.until(() => w.ran().length === 1);
  w.buddy.wakeKeyDown();
  await w.over();
  assert.equal(w.buddy.history()[0].error, undefined);
});

test("「停」和選單的「全部停止」以後，等待中的和後面的步驟都不做，聽寫結束也一樣", async (t) => {
  for (const stop of ["停", "menu"]) {
    const w = await atWork(t, [[{ tool: CLICK }], [{ tool: FIND }]], { saysStop: stop === "停" });
    await w.pass(3500);
    w.buddy.wakeKeyDown();
    await w.pass(1700);
    await aMoment();
    if (stop === "menu") w.buddy.stopAll();
    else await w.pass(3000);
    await w.over();
    w.buddy.wakeKeyUp();
    await w.buddy.recorded(audio());
    await aMoment();
    assert.deepEqual(w.ran(), [], stop);
    assert.equal(w.buddy.history()[0].error, "已取消");
  }
});

test("關卡連不上：步驟不做", async (t) => {
  const w = await atWork(t, [[{ tool: FIND }]], { gateGone: true });
  await w.go();
  await w.over();
  assert.ok(!w.lines().some((line) => line.ran));
});

test("關卡太久沒有回答：步驟不做，後面的也不做，聽寫結束也一樣", async (t) => {
  const w = await atWork(t, [[{ tool: CLICK }, { tool: FIND }]], { answerLimitS: 0.2 });
  await w.pass(3500);
  w.buddy.wakeKeyDown();
  await w.pass(1700);
  await w.over();
  w.buddy.wakeKeyUp();
  await w.buddy.recorded(audio());
  await aMoment();
  assert.deepEqual(w.ran(), []);
});

test("關卡看不懂或不認識來的人：回應錯誤，Claude Code 就擋住步驟", async (t) => {
  const gate = new ToolGateHook(() => { throw new Error("no core"); }, async () => {});
  assert.throws(() => gate.agentOptions.claudeOptions("m1"), /工具關卡沒有啟動/);
  await gate.start();
  t.after(() => gate.close());
  const { PreToolUse } = gate.agentOptions.claudeOptions("m1").settings.hooks;
  const [{ url, headers }] = PreToolUse[0].hooks;
  const post = async (body: string, auth: Record<string, string> = headers, to = url) => (await fetch(to, { method: "POST", headers: auth, body })).status;
  const step = JSON.stringify({ hook_event_name: "PreToolUse", tool_use_id: "a", tool_name: FIND });
  assert.equal(await post(step, {}), 401);
  assert.equal(await post(step), 500);
  assert.equal(await post("not JSON"), 500);
  assert.equal(await post(step, headers, url.replace("/m1", "/m4")), 404);
});

test("停用 desktop_batch 和 Agent，每一個 hook 失敗時都要擋", async (t) => {
  const w = await atWork(t, []);
  const { options } = w.lines().find((line) => line.method === "session/new").params._meta.claudeCode;
  assert.deepEqual(options.disallowedTools, ["mcp__agent-desktop__desktop_batch", "Agent"]);
  assert.deepEqual(Object.keys(options.settings.hooks), ["PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch"]);
  for (const [{ hooks }] of Object.values(options.settings.hooks) as { hooks: { onFailure: string }[] }[][]) assert.deepEqual(hooks.map((h) => h.onFailure), ["block"]);
});

test("夥伴核心可以再擋一種步驟：說出原因，只擋那一個", async () => {
  const gate = plainGate({ refuse: (tool, by) => (tool === "Bash" && by === "m2" ? "不行" : null) });
  assert.equal(await gate.mayRun("1", "Bash", "m2"), "不行");
  assert.equal(await gate.mayRun("2", "Bash", "m1"), null);
});

test("放行過的步驟做完或失敗時，告訴夥伴核心一次；被擋的不說", async () => {
  const over: string[] = [];
  const gate = plainGate({ refuse: (tool) => (tool === "Bash" ? "不行" : null), over: (tool, by, ok) => over.push(`${tool} ${by} ${ok}`) });
  await gate.mayRun("1", "Edit", "m3");
  gate.ended("1", false);
  gate.ended("1", false);
  await gate.mayRun("2", "Read", "m1");
  gate.ended("2", true);
  await gate.mayRun("3", "Bash", "m2");
  gate.ended("3", false);
  assert.deepEqual(over, ["Edit m3 false", "Read m1 true"]);
});

test("登記只給那個組員、那一類；dropConsent 以後就擋", async () => {
  const gate = plainGate();
  const remove = (id: string, by: string) => gate.mayRun(id, "Bash", by, { command: "rm 舊名單.txt" });
  assert.equal(await remove("1", "m1"), TEXT.needsConsent(["delete"]));
  gate.batchOver(["1"], "m1");
  gate.registerConsent("m1", ["delete"]);
  assert.equal(await remove("2", "m1"), null);
  assert.equal(await remove("3", "m2"), TEXT.needsConsent(["delete"]));
  gate.ended("2", true);
  gate.dropConsent("m1");
  assert.equal(await remove("4", "m1"), TEXT.needsConsent(["delete"]));
});

test("那一輪結束以後：舊的步驟不會跑進下一輪，停過的組員也能再做事；別的組員不受影響", async () => {
  const gate = plainGate();
  assert.equal(await gate.mayRun("other", "Read", "m2"), null);
  assert.equal(await gate.mayRun("old", "Read", "m1"), null);
  gate.stop("m1");
  assert.equal(gate.stopSignal("old")!.aborted, true);
  assert.equal(await gate.mayRun("next", "Read", "m1"), TEXT.stepsStopped);
  gate.turnOver("m1");
  assert.equal(gate.busy("m1"), false);
  // Its tool can come to the 夥伴 only now.
  assert.equal(gate.stopSignal("old")!.aborted, true);
  gate.ended("old", false);
  assert.equal(await gate.mayRun("old", "Read", "m1"), TEXT.stepTooLate);
  assert.equal(await gate.mayRun("new", "Read", "m1"), null);
  gate.batchOver(["old"], "m1");
  assert.equal(gate.busy("m1"), true);
  assert.equal(gate.busy("m2"), true);
});

test("幫手用它的組員的同意；組員停掉時，幫手的步驟也停", async () => {
  const gate = plainGate();
  gate.registerConsent("m1", ["delete"]);
  assert.equal(await gate.mayRun("1", "Bash", "m1", { command: "rm a" }, "helper"), null);
  assert.equal(await gate.mayRun("2", "Read", "m1"), null);
  gate.stop("m1");
  assert.equal(gate.stopSignal("1")!.aborted, true);
  assert.equal(await gate.mayRun("3", "Read", "m1", {}, "helper"), TEXT.stepsStopped);
});
