// 新版（通話）: a 同意 opens the 工具關卡 for one agent and for the kinds that the teacher agreed to (VC-650, ADR 0012).
// The question goes over the real 夥伴 MCP, the 前台 reads it aloud in the 假通話, and the answer comes back with a 派工.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { ToolGate } from "../core/tool-gate";
import { BUDDY_RULES, CALL_RULES } from "../main/workspace";
import type { FakeStep } from "./fake-acp-agent";
import { delegation, frontSays, teacherSays, type TimedEvent } from "./fake-call";
import { atWork } from "./fake-gate";
import { makeFakes } from "./fakes";

const ASK = "mcp__vans__ask_teacher";
const REGISTER = "mcp__vans__register_consent";
const ask = (question: string, action: string, more: object = {}): FakeStep => ({ tool: ASK, input: { question, kind: "confirm", action, ...more } });
const register = (member: string, actions: string[]): FakeStep => ({ tool: REGISTER, input: { member, actions } });
const rm = (file: string): FakeStep => ({ tool: "Bash", input: { command: `rm "${file}"` } });
const SNAPSHOT: FakeStep = {
  tool: "mcp__agent-desktop__desktop_snapshot",
  response: JSON.stringify({ data: { tree: { children: [{ role: "button", name: "傳送", ref_id: "@s1:e5" }, { role: "button", name: "付款", ref_id: "@s1:e6" }] } } }),
};
const click = (ref: string): FakeStep => ({ tool: "mcp__agent-desktop__desktop_click", input: { ref_id: ref } });
const SEND = click("@s1:e5");
const PAY = click("@s1:e6");
const CLOSE: FakeStep = { tool: "mcp__agent-desktop__desktop_close_app", input: { app: "WINWORD.EXE" } };
const inside = (...steps: FakeStep[]): FakeStep => ({ tool: "Agent", inside: steps.map((step) => [step]) });

const A = "D:/教材/甲.docx";
const B = "D:/教材/乙.docx";
const ASK_A = ask("要刪除甲嗎？", "delete");

/** The 前台 reads the question, and then the teacher answers with a 派工. */
const answered = (question: string, words = "可以", at = 5000): TimedEvent[] => {
  const end = at + (question.length + 6) * 150 + 1500;
  return [...frontSays(at, `關於幫我報名，${question}`), ...teacherSays(end, [words]), ...delegation(end + words.length * 150 + 500, `answer-${at}`)];
};
type Options = NonNullable<Parameters<typeof atWork>[2]>;
/** Do each step in its own batch. The teacher hears the first question and answers it. */
async function work(t: TestContext, steps: FakeStep[], options: Options = {}) {
  const question = steps.flatMap((s) => [s, ...(s.inside ?? []).flat()]).find((s) => s.tool === ASK)?.input?.question as string | undefined;
  const w = await atWork(t, steps.map((step) => [step]), { asks: true, ...(question !== undefined && { script: answered(question) }), ...options });
  const questions = () => w.calls.started[0].said.filter((s) => s.text.startsWith("問題："));
  await w.go();
  return { ...w, questions, asked: () => w.until(() => questions().length > 0) };
}
/** All of it: the question, the answer, and what Claude Code does after it. */
async function done(t: TestContext, steps: FakeStep[], options: Options = {}) {
  const w = await work(t, steps, options);
  await w.asked();
  await w.pass(12_000);
  await w.over();
  return w;
}
const count = (list: string[], tool: string) => list.filter((one) => one === tool).length;

/** One plain step of each kind, and the question for it. */
const KINDS = {
  付款: { step: PAY, ask: ask("要付款買 7 號訂單嗎？", "pay") },
  送出: { step: SEND, ask: ask("要送出給王媽媽的信嗎？", "send") },
  刪除: { step: rm(A), ask: ASK_A },
  關閉: { step: CLOSE, ask: ask("要關閉 Word 嗎？", "close") },
};

test("四類步驟沒有同意就做：都被擋，馬上知道是哪一類，要先問老師，或請組長問", async (t) => {
  for (const [kind, { step }] of Object.entries(KINDS)) {
    const w = await work(t, [SNAPSHOT, step]);
    await w.over();
    assert.deepEqual(w.ran(), [SNAPSHOT.tool], kind);
    assert.match(w.told()[0], new RegExp(`${kind}.*老師還沒有同意.*mcp__vans__ask_teacher.*告訴組長`, "s"));
    assert.deepEqual(w.questions(), []);
  }
});

test("老師同意以後，那一類做很多次也不再問；中間做了別的事也一樣；別的類照樣擋", async (t) => {
  for (const [kind, { step, ask }] of Object.entries(KINDS)) {
    const other = kind === "關閉" ? rm(B) : CLOSE;
    const w = await done(t, [SNAPSHOT, ask, step, { tool: "Write" }, step, step, other], { verdict: "agree" });
    assert.deepEqual(w.ran(), [SNAPSHOT.tool, ASK, step.tool, "Write", step.tool, step.tool], kind);
    assert.match(w.told()[0], /老師同意/);
    assert.match(w.told()[1], /老師還沒有同意/);
    assert.equal(w.questions().length, 1);
  }
});

test("老師同意以後，Gmail 工具可以寄信或刪信；同意寄信不能刪信，同意刪信也不能寄信", async (t) => {
  const mail: FakeStep = { tool: "mcp__claude_ai_Gmail__send_message", input: { to: "a@example.com" } };
  const trash: FakeStep = { tool: "mcp__claude_ai_Gmail__trash_message", input: { messageId: "m1" } };
  for (const [question, step, other] of [[ask("要寄出給王媽媽的信嗎？", "send"), mail, trash], [ask("要刪除王媽媽的信嗎？", "delete"), trash, mail]] as const) {
    const w = await done(t, [step, question, step, other], { verdict: "agree" });
    assert.deepEqual(w.ran(), [ASK, step.tool], step.tool);
  }
});

test("被擋下來以後問老師，老師同意，再做同一步：做得到", async (t) => {
  const w = await done(t, [rm(A), ASK_A, rm(A)], { verdict: "agree" });
  assert.equal(count(w.ran(), "Bash"), 1);
});

test("老師不同意、說不清楚、小模型讀不到回答，或沒有回答：都不做", async (t) => {
  for (const options of [{ verdict: "disagree" }, { verdict: "unclear" }, { failJudge: "router 回應 500" }, { script: [] }] as Options[]) {
    const w = await work(t, [ASK_A, rm(A)], options);
    await w.asked();
    await w.pass(12_000);
    if (options.verdict !== "disagree") {
      assert.deepEqual(w.told(), []); // the question is still open
      await w.pass(600_000);
    }
    await w.over();
    assert.equal(count(w.ran(), "Bash"), 0, JSON.stringify(options));
    assert.match(w.told()[0], /不同意/);
    assert.match(w.told()[1], /老師還沒有同意/);
  }
});

test("問題還沒念完就說「好」：不算；念完以後才說的算", async (t) => {
  const reading = frontSays(5000, "關於幫我報名，要刪除甲嗎？");
  for (const [at, ran] of [[5500, 0], [8500, 1]]) {
    const w = await work(t, [ASK_A, rm(A)], { verdict: "agree", script: [...reading, ...teacherSays(at, ["好"]), ...delegation(at + 650, "b")] });
    await w.asked();
    await w.pass(7000);
    if (!ran) {
      assert.deepEqual(w.told(), []);
      w.buddy.stopAll!();
    }
    await w.over();
    assert.equal(count(w.ran(), "Bash"), ran);
  }
});

test("對學生說的「好」沒有派工：不算同意", async (t) => {
  const w = await work(t, [ASK_A, rm(A)], { verdict: "agree", script: [...frontSays(5000, "關於幫我報名，要刪除甲嗎？"), ...teacherSays(9000, ["好"])] });
  await w.asked();
  await w.pass(12_000);
  assert.deepEqual([w.told(), w.judgeCalls], [[], []]);
  w.buddy.stopAll!();
  await w.over();
  assert.equal(count(w.ran(), "Bash"), 0);
});

test("老師的原話由 router 的小模型判斷，大腦只知道結果", async (t) => {
  const w = await done(t, [ASK_A, rm(A)], { script: answered("要刪除甲嗎？", "沒關係，砍了吧"), verdict: "agree" });
  assert.deepEqual(w.judgeCalls, [{ question: "要刪除甲嗎？", answer: "沒關係，砍了吧" }]);
  assert.doesNotMatch(w.told().join(), /砍/);
  assert.equal(count(w.ran(), "Bash"), 1);
});

test("反問的「可以」不是同意", async (t) => {
  const w = await done(t, [{ tool: ASK, input: { question: "要刪除甲嗎？", kind: "ask_back", action: "delete" } }, rm(A)], { verdict: "agree" });
  assert.match(w.told()[0], /老師回答：「可以」/);
  assert.equal(count(w.ran(), "Bash"), 0);
});

test("確認點沒有填 action：不問老師，大腦馬上知道要改什麼", async (t) => {
  const w = await work(t, [{ tool: ASK, input: { question: "要刪除甲嗎？", kind: "confirm" } }]);
  await w.over();
  assert.deepEqual(w.questions(), []);
  assert.match(w.told()[0], /action/);
});

// ---- 誰的同意 ----

test("同意只給問的那個 subagent：別的 subagent 和主要的大腦都不能用，它自己可以", async (t) => {
  for (const [steps, ran] of [
    [[inside(ASK_A), inside(rm(A)), rm(A)], 0],
    [[ASK_A, inside(rm(A))], 0],
    [[inside(ASK_A, rm(A))], 1],
  ] as const) {
    const w = await done(t, [...steps], { verdict: "agree" });
    assert.equal(count(w.ran(), "Bash"), ran, JSON.stringify(steps));
  }
});

test("大腦自己寫的編號不算，關卡寫的才算", async (t) => {
  const w = await done(t, [inside(ask("要刪除甲嗎？", "delete", { asker: "" })), rm(A)], { verdict: "agree" });
  assert.equal(count(w.ran(), "Bash"), 0);
});

test("指令結束以後，沒有用掉的同意不會留給下一個指令", async (t) => {
  const w = await done(t, [ASK_A], { verdict: "agree" });
  w.reader.answer = async () => ({ kind: "command", text: JSON.stringify([[rm(A)]]) });
  const now = w.clock.now() - 1700;
  for (const { at, event } of [...teacherSays(now + 500, ["再刪一次"]), ...delegation(now + 1500, "next")]) w.clock.setTimeout(() => w.calls.started[0].emit(event), Math.max(0, at - now));
  await w.pass(6000);
  await w.until(() => w.buddy.history().length === 2 && w.buddy.history().every((one) => one.finishedAt !== undefined));
  assert.equal(count(w.ran(), "Bash"), 0);
  assert.match(w.told().at(-1)!, /老師還沒有同意/);
});

// ---- 登記的工具（組長用） ----

/** The fake Claude Code names the subagent of its second step so. */
const MEMBER = "agent-of-toolu_1001";

test("組長用工具登記：那個組員的那幾類放行；別的組員、組長自己和別的類照樣擋", async (t) => {
  const w = await work(t, [register(MEMBER, ["delete", "close"]), inside(rm(A), CLOSE, rm(B), SNAPSHOT, SEND), inside(rm(A)), rm(A)]);
  await w.over();
  assert.deepEqual(w.ran(), [REGISTER, "Agent", "Bash", CLOSE.tool, "Bash", SNAPSHOT.tool, "Agent"]);
  assert.match(w.told()[0], /登記/);
  assert.equal(w.told().filter((text) => /老師還沒有同意/.test(text)).length, 3);
});

test("組員不能自己登記，也不能幫別人登記；組長可以", async (t) => {
  const w = await work(t, [{ tool: "Read" }, inside(register(MEMBER, ["delete"]), rm(A), register("other", ["delete"]))]);
  await w.over();
  assert.deepEqual(w.ran(), ["Read", "Agent"]);
  for (const i of [0, 2]) assert.match(w.told()[i], /組員不能登記同意.*告訴組長/s);
});

test("登記要有組員的編號和至少一類，不然就沒有登記", async (t) => {
  for (const wrong of [register(" ", ["delete"]), register("", ["delete"]), register(MEMBER, []), register(MEMBER, ["other"])]) {
    const w = await work(t, [wrong, inside(rm(A)), rm(A)]);
    await w.over();
    assert.equal(count(w.ran(), "Bash"), 0, JSON.stringify(wrong));
  }
});

// ---- 登記和刪掉 ----

function aGate() {
  const { clock } = makeFakes();
  const gate = new ToolGate(clock, { working: () => true, dictating: () => false });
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

test("新版的規則：夥伴判斷同意，問題要填動作，同一件事只問一次；舊版的規則不變", () => {
  assert.doesNotMatch(CALL_RULES, /由你判斷老師同不同意|再問一次，不要猜|targets|other/);
  for (const words of [/夥伴判斷老師同不同意/, /action（pay 付款、send 送出、delete 刪除、close 關閉）/, /被擋下來時，先問老師/, /不用再問/]) assert.match(CALL_RULES, words);
  assert.match(BUDDY_RULES, /由你判斷老師同不同意/);
});

test("同意和登記的紀錄也只有工具名稱和結果", async (t) => {
  const w = await done(t, [ASK_A, rm(A), inside(register("x", ["send"]))], { verdict: "agree" });
  assert.deepEqual(w.logLines.filter((line) => line.startsWith("gate ")), [`gate ${ASK}: runs`, "gate Bash: consent", "gate Agent: runs", `gate ${REGISTER}: not the leader`]);
  assert.doesNotMatch(w.logLines.join("\n"), /甲|可以/);
});
