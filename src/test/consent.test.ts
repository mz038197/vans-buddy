// 新版（通話）: a 同意 opens the 工具關卡 for one 組員 and for the kinds that the teacher agreed to (VC-650, ADR 0012).
// The 組長 registers it over the real 夥伴 MCP. How the 組長 asks the teacher and reads the answer is in leader-questions.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FakeStep } from "./fake-acp-agent";
import { atWork, plainGate } from "./fake-gate";
import { atWork as teamAtWork, register, start } from "./fake-team";
import { FakeClock } from "./fakes";

const REGISTER = "mcp__vans__register_consent";
const rm = (file: string): FakeStep => ({ tool: "Bash", input: { command: `rm "${file}"` } });
const SNAPSHOT: FakeStep = {
  tool: "mcp__agent-desktop__desktop_snapshot",
  response: JSON.stringify({ data: { tree: { children: [{ role: "button", name: "傳送", ref_id: "@s1:e5" }, { role: "button", name: "付款", ref_id: "@s1:e6" }] } } }),
};
const click = (ref: string): FakeStep => ({ tool: "mcp__agent-desktop__desktop_click", input: { ref_id: ref } });
const SEND = click("@s1:e5");
const PAY = click("@s1:e6");
const CLOSE: FakeStep = { tool: "mcp__agent-desktop__desktop_close_app", input: { app: "WINWORD.EXE" } };

const A = "D:/教材/甲.docx";
const B = "D:/教材/乙.docx";

/** Do each step in its own batch. */
async function done(t: Parameters<typeof atWork>[0], steps: FakeStep[], ...consent: string[]) {
  const w = await atWork(t, steps.map((step) => [step]), consent.length ? { consent } : {});
  await w.go();
  await w.over();
  return w;
}
const count = (list: string[], tool: string) => list.filter((one) => one === tool).length;

/** One plain step of each kind. */
const KINDS = { 付款: ["pay", PAY], 送出: ["send", SEND], 刪除: ["delete", rm(A)], 關閉: ["close", CLOSE] } as const;

test("四類步驟沒有同意就做：都被擋，組員馬上知道是哪一類，要告訴組長", async (t) => {
  for (const [kind, [, step]] of Object.entries(KINDS)) {
    const w = await done(t, [SNAPSHOT, step]);
    assert.deepEqual(w.ran(), [SNAPSHOT.tool], kind);
    assert.match(w.told()[0], new RegExp(`${kind}.*老師還沒有同意.*告訴組長`, "s"));
    assert.doesNotMatch(w.told()[0], /ask_teacher/);
  }
});

test("登記以後，那一類做很多次也不再擋；中間做了別的事也一樣；別的類照樣擋", async (t) => {
  for (const [kind, [action, step]] of Object.entries(KINDS)) {
    const other = kind === "關閉" ? rm(B) : CLOSE;
    const w = await done(t, [SNAPSHOT, step, { tool: "Write" }, step, step, other], action);
    assert.deepEqual(w.ran(), [SNAPSHOT.tool, step.tool, "Write", step.tool, step.tool], kind);
    assert.equal(w.told().length, 1);
    assert.match(w.told()[0], /老師還沒有同意/);
  }
});

test("登記以後，Gmail 工具可以寄信或刪信；同意寄信不能刪信，同意刪信也不能寄信", async (t) => {
  const mail: FakeStep = { tool: "mcp__claude_ai_Gmail__send_message", input: { to: "a@example.com" } };
  const trash: FakeStep = { tool: "mcp__claude_ai_Gmail__trash_message", input: { messageId: "m1" } };
  for (const [action, step, other] of [["send", mail, trash], ["delete", trash, mail]] as const)
    assert.deepEqual((await done(t, [step, other], action)).ran(), [step.tool], step.tool);
});

// ---- 登記的工具（組長用） ----

test("組長用工具登記：那個組員的那幾類放行；別的組員和別的類照樣擋", async (t) => {
  const w = await teamAtWork(t, { prompts: [[
    [register("m1", "delete", "close")],
    [start("m1", [rm(A)], [CLOSE], [rm(B)], [{ tool: "Read" }], [{ tool: "mcp__claude_ai_Gmail__send_message" }])],
    [start("m2", [rm(A)])],
  ]] });
  await w.until(() => w.told().filter((text) => /老師還沒有同意/.test(text)).length === 2 && w.ran().includes("Read"));
  assert.equal(count(w.ran(), "Bash"), 2);
  assert.equal(count(w.ran(), CLOSE.tool), 1);
  assert.equal(count(w.ran(), "mcp__claude_ai_Gmail__send_message"), 0);
  assert.match(w.told()[0], /登記/);
});

test("組員不能自己登記，也不能幫別人登記", async (t) => {
  const w = await done(t, [register("m1", "delete"), rm(A), register("other", "delete")]);
  assert.deepEqual(w.ran(), []);
  for (const i of [0, 2]) assert.match(w.told()[i], /組員不能登記同意.*告訴組長/s);
});

test("登記要有組員的編號和至少一類，不然就沒有登記", async (t) => {
  for (const wrong of [register(" ", "delete"), register("", "delete"), register("m1"), register("m1", "other")]) {
    const w = await teamAtWork(t, { prompts: [[[wrong], [start("m1", [rm(A)], [{ tool: "Read" }])]]] });
    await w.until(() => w.ran().includes("Read"));
    assert.equal(count(w.ran(), "Bash"), 0, JSON.stringify(wrong));
  }
});

// ---- 登記和刪掉 ----

function aGate() {
  const clock = new FakeClock();
  const gate = plainGate({}, clock);
  let id = 0;
  /** What the gate says to each command, each in its own batch. */
  const each = async (by: string, ...commands: string[]) => {
    const answers: (string | null)[] = [];
    for (const command of commands) {
      answers.push(await gate.mayRun(`step-${id++}`, "Bash", by, { command }));
      gate.batchOver([], by);
    }
    return answers;
  };
  const runs = async (by: string, ...commands: string[]) => (await each(by, ...commands)).map((answer) => answer === null);
  return { gate, clock, each, runs };
}

test("登記刪掉以後，同一類又被擋；別的組員的登記還在", async () => {
  const { gate, runs } = aGate();
  gate.registerConsent("甲", ["delete"]);
  gate.registerConsent("乙", ["delete"]);
  assert.deepEqual([await runs("甲", "rm a"), await runs("乙", "rm a")], [[true], [true]]);
  gate.dropConsent("甲");
  assert.deepEqual([await runs("甲", "rm a", "ls a"), await runs("乙", "rm a")], [[false, true], [true]]);
});

test("一個指令有兩類時，兩類都要登記；再登記一類，原來的還在；擋下來時只說還缺的那一類", async () => {
  const { gate, each, runs } = aGate();
  const both = "rm a; taskkill /im x";
  assert.match((await each("甲", both))[0]!, /刪除、關閉/);
  gate.registerConsent("甲", ["delete"]);
  const [missing] = await each("甲", both);
  assert.match(missing!, /關閉/);
  assert.doesNotMatch(missing!, /刪除/);
  gate.registerConsent("甲", ["close"]);
  assert.deepEqual(await runs("甲", both, "rm a"), [true, true]);
});

test("同意沒有時間限制", async () => {
  const { gate, clock, runs } = aGate();
  gate.registerConsent("甲", ["delete"]);
  clock.advance(60 * 60_000);
  assert.deepEqual(await runs("甲", "rm a"), [true]);
});

test("同意和登記的紀錄也只有工具名稱和結果", async (t) => {
  const w = await done(t, [rm(A), register("x", "send")], "delete");
  assert.deepEqual(w.logLines.filter((line) => line.startsWith("gate ")), [`gate ${REGISTER}: runs`, "gate Agent: runs", "gate Bash: consent", `gate ${REGISTER}: not the leader`]);
  assert.doesNotMatch(w.logLines.join("\n"), /甲/);
});
