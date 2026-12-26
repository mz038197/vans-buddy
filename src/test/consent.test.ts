// 新版（通話）: a 同意 opens the 工具關卡 for what the teacher heard, and for nothing else (VC-650, ADR 0012).
// The question goes over the real 夥伴 MCP, the 前台 reads it aloud in the 假通話, and the answer comes back with a 派工.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { StepFacts } from "../core/ports";
import { BUDDY_RULES, CALL_RULES } from "../main/workspace";
import type { FakeStep } from "./fake-acp-agent";
import { delegation, frontSays, teacherSays, type TimedEvent } from "./fake-call";
import { atWork } from "./fake-gate";

const ASK = "mcp__vans__ask_teacher";
type Target = { name: string; exact?: string };
const ask = (question: string, action: string, targets: Target[], more: object = {}): FakeStep => ({ tool: ASK, input: { question, kind: "confirm", action, targets, ...more } });
const rm = (...files: string[]): FakeStep => ({ tool: "Bash", input: { command: `rm ${files.map((file) => `"${file}"`).join(" ")}` } });
const SNAPSHOT: FakeStep = {
  tool: "mcp__agent-desktop__desktop_snapshot",
  response: JSON.stringify({ data: { window: { title: "新郵件" }, tree: { children: [{ role: "button", name: "傳送", ref_id: "@s1:e5" }, { role: "button", name: "下一步", ref_id: "@s1:e6" }] } } }),
};
const click = (ref: string): FakeStep => ({ tool: "mcp__agent-desktop__desktop_click", input: { ref_id: ref } });
const SEND = click("@s1:e5");
const CLOSE: FakeStep = { tool: "mcp__agent-desktop__desktop_close_app", input: { app: "WINWORD.EXE" } };
const PAY: FakeStep = { tool: "mcp__shop__pay_order", input: { order: 7 } };
const inside = (...steps: FakeStep[]): FakeStep => ({ tool: "Agent", inside: steps.map((step) => [step]) });

const FILES = ["甲", "乙", "丙"].map((name) => ({ name, exact: `D:/教材/${name}.docx` }));
const [A, B, C] = FILES.map((file) => file.exact);
const ASK_A = ask("要刪除甲嗎？", "delete", [FILES[0]]);
const ASK_SEND = ask("要送出給王媽媽的信嗎？", "send", [{ name: "給王媽媽的信" }]);

/** The 前台 reads the question, and then the teacher answers with a 派工. */
const answered = (question: string, words = "可以", at = 5000): TimedEvent[] => {
  const end = at + (question.length + 6) * 150 + 1500;
  return [...frontSays(at, `關於幫我報名，${question}`), ...teacherSays(end, [words]), ...delegation(end + words.length * 150 + 500, `answer-${at}`)];
};
type Options = Parameters<typeof atWork>[2] & { same?: (step: StepFacts) => Promise<number[]> };
/** Do each step in its own batch. The teacher hears the first question and answers it. */
async function work(t: TestContext, steps: FakeStep[], { same, ...options }: Options = {}) {
  const question = steps.flatMap((s) => [s, ...(s.inside ?? []).flat()]).find((s) => s.tool === ASK)?.input?.question as string | undefined;
  const w = await atWork(t, steps.map((step) => [step]), { asks: true, ...(question !== undefined && { script: answered(question) }), ...options });
  w.stepJudge.answer = async ({ tool }) => (tool === PAY.tool ? "dangerous" : "safe");
  if (same) w.stepJudge.same = (_agreed, step) => same(step);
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

/** One dangerous step of each kind, and the question for it. */
const KINDS = {
  付款: { before: [], step: PAY, ask: ask("要付款買 7 號訂單嗎？", "pay", [{ name: "7 號訂單" }]) },
  送出: { before: [SNAPSHOT], step: SEND, ask: ASK_SEND },
  刪除: { before: [], step: rm(A), ask: ASK_A },
  關閉: { before: [], step: CLOSE, ask: ask("要關閉 WINWORD 嗎？", "close", [{ name: "WINWORD", exact: "WINWORD.EXE" }]) },
};

test("四類危險動作：沒有問就做，都被擋，大腦馬上知道要先問老師", async (t) => {
  for (const [kind, { before, step }] of Object.entries(KINDS)) {
    const w = await work(t, [...before, step]);
    await w.over();
    assert.equal(count(w.ran(), step.tool), 0, kind);
    assert.match(w.told()[0], /老師還沒有同意.*mcp__vans__ask_teacher/s);
    assert.deepEqual(w.questions(), []);
  }
});

test("四類危險動作：老師同意以後照做，只能做一次", async (t) => {
  for (const [kind, { before, step, ask }] of Object.entries(KINDS)) {
    const w = await done(t, [...before, ask, step, step], { verdict: "agree", same: async () => [0] });
    assert.equal(count(w.ran(), step.tool), 1, kind);
    assert.match(w.told()[0], /老師同意/);
    assert.match(w.told()[1], /老師還沒有同意/);
    assert.equal(w.questions().length, 1);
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

// ---- 對象 ----

test("同意刪 3 個檔案：可以一個一個刪，也可以一起刪；第 4 個、混在一起的和第 2 次都擋", async (t) => {
  const three = ask("要刪除甲、乙和丙嗎？", "delete", FILES);
  const D = "D:/教材/丁.docx";
  const cases: [FakeStep[], number][] = [
    [[rm(A), rm(B), rm(C)], 3],
    [[rm(A, B, C)], 1],
    [[{ tool: "PowerShell", input: { command: `Remove-Item -LiteralPath 'D:\\教材\\甲.docx','D:\\教材\\乙.docx' -Force` } }, rm(C)], 2],
    [[rm(D), rm(A)], 1],
    [[rm(A, D)], 0],
    [[rm(A), rm(A)], 1],
    [[rm(A), rm(A, B)], 1],
    [[rm(A, A)], 0],
  ];
  for (const [steps, ran] of cases) {
    const w = await done(t, [three, ...steps], { verdict: "agree" });
    assert.equal(w.ran().filter((tool) => tool === "Bash" || tool === "PowerShell").length, ran, JSON.stringify(steps));
    assert.equal(w.questions().length, 1);
  }
});

test("同名但是在別的資料夾的檔案，不是同一個；寫法不同的同一個路徑可以", async (t) => {
  for (const [file, ran] of [["D:/備份/甲.docx", 0], ["d:\\教材\\甲.docx", 1], ["/d/教材/甲.docx", 1]] as const) {
    const w = await done(t, [ASK_A, rm(file)], { verdict: "agree" });
    assert.equal(count(w.ran(), "Bash"), ran, file);
  }
});

test("看不出刪的是不是同一個時請小模型比對：它說是才做；不確定、出錯和逾時都擋", async (t) => {
  const step: FakeStep = { tool: "Bash", input: { command: "cd D:/教材 && rm *.docx" } };
  const answers: [() => Promise<number[]>, number][] = [[async () => [0], 1], [async () => [], 0], [async () => Promise.reject(new Error("500")), 0], [async () => [3], 0], [() => new Promise(() => {}), 0]];
  for (const [same, ran] of answers) {
    const w = await work(t, [ASK_A, step], { verdict: "agree", same });
    await w.asked();
    await w.pass(12_000);
    await w.until(() => w.stepJudge.compared.length === 1);
    await w.pass(8100);
    await w.over();
    assert.equal(count(w.ran(), "Bash"), ran, String(same));
    assert.deepEqual(w.stepJudge.compared[0].agreed, { question: "要刪除甲嗎？", action: "delete", targets: [FILES[0]] });
    assert.equal(w.stepJudge.compared[0].step.input.command, step.input!.command);
  }
});

test("同意的是別的動作：不能拿來用，也不用問小模型", async (t) => {
  const w = await done(t, [SNAPSHOT, ASK_A, SEND, CLOSE, rm(A)], { verdict: "agree", same: async () => [0] });
  assert.deepEqual(w.ran().slice(-2), [ASK, "Bash"]);
  assert.deepEqual(w.stepJudge.compared, []);
});

test("反問的「可以」不是同意", async (t) => {
  const back: FakeStep = { tool: ASK, input: { question: "要刪除甲嗎？", kind: "ask_back", action: "delete", targets: [FILES[0]] } };
  const w = await done(t, [back, rm(A)], { verdict: "agree" });
  assert.match(w.told()[0], /老師回答：「可以」/);
  assert.equal(count(w.ran(), "Bash"), 0);
});

test("被擋下來才問的：比對時，小模型知道擋下來的就是這一步；換了一步就沒有這個記號", async (t) => {
  const point = (x: number): FakeStep => ({ tool: "mcp__agent-desktop__desktop_mouse_click", input: { xy: `${x},2` } });
  const w = await work(t, [point(1), ask("要按「確定」嗎？", "other", [{ name: "確定" }]), point(9), point(1)], { verdict: "agree" });
  w.stepJudge.answer = async () => "unclear";
  w.stepJudge.same = async (_agreed, step) => (step.stoppedBefore ? [0] : []);
  await w.asked();
  await w.pass(12_000);
  await w.over();
  assert.deepEqual(w.stepJudge.compared.map(({ step }) => step.stoppedBefore), [undefined, true]);
  assert.equal(count(w.ran(), point(1).tool), 1);
});

// ---- 內容 ----

test("同意送出以後又改了內容：再擋一次；只是點別的按鈕或讀取，還可以送出", async (t) => {
  const type: FakeStep = { tool: "mcp__agent-desktop__desktop_set_value", input: { ref_id: "@s1:e1", value: "新的內容" } };
  const form: FakeStep = { tool: "mcp__claude-in-chrome__form_input", input: { ref: "ref_1", value: "x", tabId: 1 } };
  const enter: FakeStep = { tool: "mcp__agent-desktop__desktop_press", input: { combo: "return" } };
  for (const [between, sent] of [[type, 0], [form, 0], [enter, 0], [click("@s1:e6"), 1], [SNAPSHOT, 1]] as const) {
    const w = await done(t, [SNAPSHOT, ASK_SEND, between, SEND], { verdict: "agree", same: async () => [0] });
    assert.equal(w.ran().at(-1) === SEND.tool && count(w.ran(), SEND.tool) === (between.tool === SEND.tool ? 2 : 1), sent === 1, JSON.stringify(between.input));
  }
});

test("比對時，小模型看得到老師同意的內容和這一步的內容", async (t) => {
  const mail: FakeStep = { tool: "mcp__mail__send", input: { to: "a@example.com", body: "明天要帶色紙" } };
  const w = await work(t, [ask("要送出給王媽媽的信嗎？", "send", [{ name: "給王媽媽的信", exact: "a@example.com" }], { content: "明天要帶色紙" }), mail, { ...mail, input: { ...mail.input, body: "明天放假" } }, mail], {
    verdict: "agree",
  });
  w.stepJudge.answer = async () => "dangerous";
  w.stepJudge.same = async (agreed, step) => (agreed.content === step.input.body ? [0] : []);
  await w.asked();
  await w.pass(12_000);
  await w.over();
  assert.equal(count(w.ran(), mail.tool), 1);
});

// ---- 誰問的 ----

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
  const forged = ask("要刪除甲嗎？", "delete", [FILES[0]], { asker: "" });
  const w = await done(t, [inside(forged), rm(A)], { verdict: "agree" });
  assert.equal(count(w.ran(), "Bash"), 0);
});

// ---- 失效 ----

test("同意 10 分鐘以後失效；還沒到就有效", async (t) => {
  for (const [ms, ran] of [[601_000, 0], [580_000, 1]]) {
    const w = await work(t, [ASK_A, { tool: "Read", ms: 1500 }, rm(A)], { verdict: "agree" });
    await w.asked();
    await w.pass(9000);
    await w.until(() => w.ran().includes("Read"));
    w.clock.advance(ms);
    await w.over();
    assert.equal(count(w.ran(), "Bash"), ran, String(ms));
  }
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

// ---- 問題要說清楚 ----

test("問題沒有說出動作或每一個對象時，不問老師，大腦馬上知道要改什麼", async (t) => {
  const bad: [FakeStep, RegExp][] = [
    [ask("要刪除甲嗎？", "delete", [FILES[0], FILES[1]]), /乙/],
    [ask("要整理甲嗎？", "delete", [FILES[0]]), /刪除/],
    [ask("要刪除甲嗎？", "delete", []), /targets/],
    [{ tool: ASK, input: { question: "要刪除甲嗎？", kind: "confirm" } }, /action/],
    [ask("要刪除甲嗎？", "delete", [{ name: "甲", exact: "D:/教材/期末考.docx" }]), /期末考/],
    [ask("要刪除報告2嗎？", "delete", [{ name: "報告" }, { name: "報告2" }]), /「報告」/],
  ];
  const w = await work(t, bad.map(([step]) => step));
  await w.over();
  assert.deepEqual(w.questions(), []);
  assert.equal(w.told().length, bad.length);
  bad.forEach(([, reason], i) => assert.match(w.told()[i], reason));
});

test("英文的問題也可以說清楚", async (t) => {
  const w = await done(t, [ask("Delete Report One?", "delete", [{ name: "report one", exact: A.replace("甲", "Report One") }]), rm(A.replace("甲", "Report One"))], { verdict: "agree" });
  assert.equal(count(w.ran(), "Bash"), 1);
});

test("新版的規則：夥伴判斷同意，問題要填動作和對象；舊版的規則不變", () => {
  assert.doesNotMatch(CALL_RULES, /由你判斷老師同不同意|再問一次，不要猜/);
  for (const words of [/夥伴判斷老師同不同意/, /action（pay 付款、send 送出、delete 刪除、close 關閉）/, /被擋下來時，先問老師/]) assert.match(CALL_RULES, words);
  assert.match(BUDDY_RULES, /由你判斷老師同不同意/);
});

test("用掉同意的紀錄也只有工具名稱和結果", async (t) => {
  const w = await done(t, [ASK_A, rm(A)], { verdict: "agree" });
  assert.deepEqual(w.logLines.filter((line) => line.startsWith("gate ")), [`gate ${ASK}: safe`, "gate Bash: dangerous, consent"]);
  assert.doesNotMatch(w.logLines.join("\n"), /甲|可以/);
});
