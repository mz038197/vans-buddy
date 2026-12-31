// 新版（通話）: a 同意 opens the 工具關卡 for one 組員 and for the kinds that the teacher agreed to (VC-650, ADR 0012).
// How a 組員 asks the teacher and registers the answer is in team-questions.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FakeStep } from "./fake-acp-agent";
import type { ConfirmedAction } from "../core/teacher-question";
import { atWork, plainGate } from "./fake-gate";
import { register } from "./fake-team";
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
async function done(t: Parameters<typeof atWork>[0], steps: FakeStep[], ...consent: ConfirmedAction[]) {
  const w = await atWork(t, steps.map((step) => [step]), consent.length ? { consent } : {});
  await w.go();
  await w.over();
  return w;
}

/** One plain step of each kind. */
const KINDS = { 付款: ["pay", PAY], 送出: ["send", SEND], 刪除: ["delete", rm(A)], 關閉: ["close", CLOSE] } as const;

test("四類步驟沒有同意就做：都被擋，組員馬上知道是哪一類，要先問老師", async (t) => {
  for (const [kind, [, step]] of Object.entries(KINDS)) {
    const w = await done(t, [SNAPSHOT, step]);
    assert.deepEqual(w.ran(), [SNAPSHOT.tool], kind);
    assert.match(w.told()[0], new RegExp(`${kind}.*老師還沒有同意.*先用 say（question）問老師`, "s"));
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

// ---- 登記的工具 ----

test("沒有問過老師就登記：夥伴不登記；種類不對或沒有填，也沒有登記", async (t) => {
  for (const wrong of [register("delete"), register(), register("other")]) {
    const w = await done(t, [wrong, rm(A), { tool: "Read" }]);
    assert.deepEqual(w.ran(), [REGISTER, "Read"], JSON.stringify(wrong));
    if (wrong.input!.actions === undefined) continue;
    assert.match(w.told().at(-1)!, /老師還沒有同意/);
  }
  assert.match((await done(t, [register("delete")])).told()[0]!, /你還沒有問老師/);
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
  const w = await done(t, [rm(A), register("send")], "delete");
  assert.deepEqual(w.logLines.filter((line) => line.startsWith("gate ")), ["gate Bash: consent", `gate ${REGISTER}: runs`]);
  assert.doesNotMatch(w.logLines.join("\n"), /甲/);
});
