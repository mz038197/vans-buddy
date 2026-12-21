// 新版（通話）: the 工具關卡 (VC-349). The fake ACP agent asks over the real HTTP hooks, as Claude Code did in VC-337.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBuddy } from "../core/buddy-core";
import { AcpAgent } from "../main/acp";
import { ToolGateHook } from "../main/tool-gate-hook";
import { delegation, makeCallFakes, teacherSays } from "./fake-call";
import type { FakeStep } from "./fake-acp-agent";
import { audio, flush } from "./fakes";

const FILL = "mcp__claude-in-chrome__form_input";
const SUBMIT = "mcp__claude-in-chrome__computer";
const CLICK = "mcp__agent-desktop__desktop_click";
const FIND = "mcp__vans__find_files";
const ASK = "mcp__vans__ask_teacher";

/** The 新版 in a 通話. The teacher gives one 指令, and the fake Claude Code does `batches` for it. */
async function atWork(t: TestContext, batches: FakeStep[][], { answerLimitS = 600, gateGone = false, saysStop = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "tool-gate-"));
  const log = path.join(dir, "sent.jsonl");
  const gate = new ToolGateHook(() => buddy.toolGate!);
  await gate.start();
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_LOG: log },
    cwd: dir,
    ...gate.agentOptions,
    claudeOptions: () => {
      const options = gate.agentOptions.claudeOptions();
      for (const [{ hooks }] of Object.values(options.settings.hooks)) for (const hook of hooks) hook.timeout = answerLimitS;
      return options;
    },
  });
  t.after(() => {
    agent.close();
    gate.close();
    // The fake agent needs a moment to leave the folder.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const script = [...teacherSays(500, ["幫我報名"]), ...delegation(1500, "a"), ...(saysStop ? teacherSays(4000, ["停"]) : [])];
  const f = makeCallFakes({ transcript: "今天教三角形。", call: { connectMs: 1700, script } });
  f.reader.answer = async () => ({ kind: "command", text: JSON.stringify(batches) });
  const buddy = createBuddy(true, { ...f.ports, agent });
  await buddy.start();
  if (gateGone) gate.close();
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const ran = (): string[] => lines().flatMap((line) => line.ran ?? []);
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  /** Real time, for the process of the fake Claude Code. */
  const until = async (done: () => boolean) => {
    for (let i = 0; !done(); i++) {
      assert.ok(i < 500, "it took too long");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const over = () => until(() => buddy.history()[0]?.finishedAt !== undefined);
  buddy.click();
  return { ...f, buddy, gate, lines, ran, pass, until, over, /** The 指令 starts. */ go: () => pass(5200) };
}
/** Long enough for a step that nothing holds back. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 150));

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

test("subagent 的步驟不等叫它的那一步；它裡面失敗的步驟，不擋外面的步驟", async (t) => {
  const inside: FakeStep[][] = [[{ tool: FILL, how: "fails" }, { tool: SUBMIT }], [{ tool: FIND }]];
  const w = await atWork(t, [[{ tool: "Agent", inside }, { tool: "Read" }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), ["Agent", FILL, FIND, "Read"]);
});

test("同一批問老師以後的步驟都不做，大腦先讀老師的回答；前面的步驟和下一批照做", async (t) => {
  const w = await atWork(t, [[{ tool: FIND }, { tool: ASK }, { tool: SUBMIT }, { tool: FIND }], [{ tool: SUBMIT }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), [FIND, ASK, SUBMIT]);
});

test("老師還沒回答時，同時送出的後一步也不做", async (t) => {
  const w = await atWork(t, [[{ tool: ASK, ms: 300 }, { tool: SUBMIT, together: true }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), [ASK]);
});

test("subagent 問老師：擋它自己後面的步驟，不擋外面的步驟", async (t) => {
  const inside: FakeStep[][] = [[{ tool: ASK }, { tool: SUBMIT }], [{ tool: FIND }]];
  const w = await atWork(t, [[{ tool: "Agent", inside }, { tool: "Read" }]]);
  await w.go();
  await w.over();
  assert.deepEqual(w.ran(), ["Agent", ASK, FIND, "Read"]);
});

test("聽寫時：不用畫面的步驟照做，用畫面的步驟等；貼上以後才繼續", async (t) => {
  for (const tool of [CLICK, "mcp__vans__show_buddy_tab", "mcp__vans__open_url"]) {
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
    if (stop === "menu") w.buddy.stopAll!();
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
  assert.deepEqual(w.ran(), []);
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
  const gate = new ToolGateHook(() => { throw new Error("no core"); });
  assert.throws(() => gate.agentOptions.claudeOptions(), /工具關卡沒有啟動/);
  await gate.start();
  t.after(() => gate.close());
  const { PreToolUse } = gate.agentOptions.claudeOptions().settings.hooks;
  const [{ url, headers }] = PreToolUse[0].hooks;
  const post = async (body: string, auth: Record<string, string> = headers) => (await fetch(url, { method: "POST", headers: auth, body })).status;
  const step = JSON.stringify({ hook_event_name: "PreToolUse", tool_use_id: "a", tool_name: FIND });
  assert.equal(await post(step, {}), 401);
  assert.equal(await post(step), 500);
  assert.equal(await post("not JSON"), 500);
});

test("新版停用 browser_batch，每一個 hook 失敗時都要擋", async (t) => {
  const w = await atWork(t, []);
  const { options } = w.lines().find((line) => line.method === "session/new").params._meta.claudeCode;
  assert.deepEqual(options.disallowedTools, ["mcp__claude-in-chrome__browser_batch"]);
  assert.deepEqual(Object.keys(options.settings.hooks), ["PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch"]);
  for (const [{ hooks }] of Object.values(options.settings.hooks) as { hooks: { onFailure: string }[] }[][]) assert.deepEqual(hooks.map((h) => h.onFailure), ["block"]);
});

test("舊版沒有工具關卡", () => {
  assert.equal(createBuddy(false, makeCallFakes().ports).toolGate, undefined);
});
