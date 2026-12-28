// The 組長 gives one 組員 one thing to do, and tells the result (ADR 0012, VC-652). Everything is fake: the 通話, the 組長 and the 組員.
// The first part has the real ACP client, 工具關卡 hooks and 夥伴 MCP between them. The second part needs only the words of the 通話.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { teamFrontInstructions } from "../core/front";
import { TeamBuddy } from "../core/team-buddy";
import { TEXT } from "../core/text";
import { AcpAgent } from "../main/acp";
import { startBuddyMcp } from "../main/buddy-mcp";
import { registerConsentTool, sayTool } from "../main/teacher-tools";
import { LEAD_RULES, MEMBER_RULES, teamSession } from "../main/team-rules";
import { ToolGateHook } from "../main/tool-gate-hook";
import type { FakeStep, LeadScript } from "./fake-acp-agent";
import { delegation, FakeCalls, frontSays, frontSaysWithEcho, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, FakeClock, flush } from "./fakes";

// ---- with a fake Claude Code ----

const say = (kind: string, text: string, about = 1): FakeStep => ({ tool: "mcp__vans__say", input: { kind, text, about } });
const register = (member: string, ...actions: string[]): FakeStep => ({ tool: "mcp__vans__register_consent", input: { member, actions } });
const start = (member: string, ...inside: FakeStep[][]): FakeStep => ({ tool: "Agent", member, inside });
const OPEN = "mcp__vans__open_file";
const DELETE: FakeStep = { tool: "Bash", input: { command: "rm 舊名單.txt" } };
const ONE_THING = [...teacherSays(500, ["幫我打開講義"]), ...delegation(2600, "a")];

async function atWork(t: TestContext, lead: LeadScript, script: TimedEvent[] = ONE_THING) {
  const dir = mkdtempSync(path.join(tmpdir(), "leader-work-"));
  const log = path.join(dir, "sent.jsonl");
  const clock = new FakeClock();
  const calls = new FakeCalls(clock, { script });
  const gate = new ToolGateHook(() => buddy.toolGate);
  await gate.start();
  const mcp = await startBuddyMcp([sayTool(() => buddy), registerConsentTool(() => buddy.toolGate)]);
  const agent = new AcpAgent({
    command: process.execPath,
    args: [path.join(__dirname, "fake-acp-agent.js")],
    env: { ...process.env, FAKE_ACP_LOG: log, FAKE_ACP_LEAD: JSON.stringify(lead) },
    cwd: dir,
    mcpServers: () => [mcp.entry()],
    ...gate.agentOptions,
    onMember: (member, working) => buddy.memberChanged(member, working),
  });
  t.after(() => {
    agent.close();
    gate.close();
    void mcp.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const buddy: TeamBuddy = new TeamBuddy({ clock, call: calls, agent });
  await buddy.start();
  buddy.click();
  for (let ms = 0; ms < 8000; ms += 100) {
    clock.advance(100);
    await flush();
  }
  const lines = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const ran = (): string[] => lines().flatMap((line) => line.ran ?? []);
  const told = (): string[] => lines().flatMap((line) => line.told ?? []);
  const said = () => calls.started[0].said;
  /** Real time, for the process of the fake Claude Code. */
  const until = async (done: () => boolean) => {
    for (let i = 0; !done(); i++) {
      assert.ok(i < 500, `it took too long: ${JSON.stringify({ ran: ran(), told: told(), said: said() })}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  /** What ran, and "over" for the end of a prompt, in their order. */
  const order = (): string[] => lines().flatMap((line) => line.ran ?? (line.promptOver ? "over" : []));
  return { ran, told, said, until, order };
}

test("說一件事：前台收到「正在…」；組員做完才收到結果；組長寫的其他文字不會送給前台", async (t) => {
  const w = await atWork(t, {
    prompts: [[[{ ...say("start", "正在打開講義"), writes: "老師要打開講義。" }], [{ ...start("m1", [{ tool: OPEN, ms: 150, writes: "我來打開。" }]), writes: "派給組員。" }]]],
    ends: [[[{ ...say("done", "講義打開了"), writes: "組員做完了。" }]]],
  });
  await w.until(() => w.ran().includes("Agent"));
  assert.deepEqual(w.said(), [{ text: "還在做：正在打開講義", delegation: "a" }]);
  await w.until(() => w.said().length === 2);
  assert.deepEqual(w.said()[1], { text: "結果：講義打開了", delegation: "a" });
  assert.deepEqual(w.ran(), ["mcp__vans__say", "Agent", OPEN, "mcp__vans__say"]);
});

test("做不到時，前台收到原因和它找的名稱", async (t) => {
  const w = await atWork(t, {
    prompts: [[[say("start", "正在找雷尼")], [start("m1", [{ tool: OPEN, how: "fails" }])]]],
    ends: [[[say("done", "找不到「雷尼」這個檔案")]]],
  });
  await w.until(() => w.said().length === 2);
  assert.equal(w.said()[1].text, "結果：找不到「雷尼」這個檔案");
});

test("一句話說兩件事：第一件還在做時，第二個組員被擋；第一件做完後派第二個，兩件都做", async (t) => {
  const second = start("m2", [{ tool: "mcp__vans__web_search" }]);
  const w = await atWork(t, {
    prompts: [[[say("start", "正在打開講義，再查天氣")], [start("m1", [{ tool: OPEN, ms: 150 }]), second]]],
    ends: [[[say("done", "講義打開了")], [second]], [[say("done", "明天會下雨")]]],
  });
  await w.until(() => w.said().length === 3);
  assert.deepEqual(w.told().filter((text) => text === TEXT.oneMemberOnly), [TEXT.oneMemberOnly]);
  assert.deepEqual(w.ran().filter((tool) => tool !== "mcp__vans__say"), ["Agent", OPEN, "Agent", "mcp__vans__web_search"]);
  assert.deepEqual(w.said().map((s) => s.text), ["還在做：正在打開講義，再查天氣", "結果：講義打開了", "結果：明天會下雨"]);
});

test("開組員失敗時，可以再開一個", async (t) => {
  const w = await atWork(t, { prompts: [[[{ tool: "Agent", how: "fails" }], [start("m1", [{ tool: OPEN }])]]] });
  await w.until(() => w.ran().includes(OPEN));
  assert.deepEqual(w.told(), []);
});

test("組長那一輪結束後，組員的步驟照樣做，登記也還在；做完以後登記就沒有了", async (t) => {
  const w = await atWork(t, {
    prompts: [[[start("m1", [{ tool: OPEN, ms: 400 }], [DELETE], [DELETE])], [register("m1", "delete")]]],
    // The 組長 calls the same 組員 again.
    ends: [[[{ tool: "SendMessage", member: "m1", inside: [[DELETE]] }]]],
  });
  await w.until(() => w.told().includes(TEXT.needsConsent(["delete"])));
  assert.deepEqual(w.order(), ["Agent", OPEN, "mcp__vans__register_consent", "over", "Bash", "Bash", "SendMessage"]);
});

test("沒有登記時，關卡擋住組員刪除；組長登記後，同一個組員做得到", async (t) => {
  const w = await atWork(t, {
    prompts: [[[start("m1", [DELETE])]]],
    ends: [[[register("m1", "delete")], [{ tool: "SendMessage", member: "m1", inside: [[DELETE]] }]]],
  });
  await w.until(() => w.ran().includes("Bash"));
  assert.deepEqual(w.told(), [TEXT.needsConsent(["delete"]), TEXT.consentRegistered(["delete"])]);
  assert.deepEqual(w.ran(), ["Agent", "mcp__vans__register_consent", "SendMessage", "Bash"]);
});

test("組長不能操作電腦；組員不能說話，也不能登記同意", async (t) => {
  const w = await atWork(t, {
    prompts: [[[{ tool: "mcp__agent-desktop__desktop_click" }], [{ tool: "Read" }], [start("m1", [say("other", "嗨")], [register("m1", "delete")], [{ tool: "Read" }])]]],
  });
  await w.until(() => w.ran().includes("Read"));
  assert.deepEqual(w.told(), [TEXT.onlyMembersWork, TEXT.onlyMembersWork, TEXT.memberCannotSpeak, TEXT.onlyLeaderRegisters]);
  assert.deepEqual(w.ran(), ["Agent", "Read"]);
  assert.deepEqual(w.said().filter((s) => s.text), []);
});

// ---- only the words ----

/** `lead`: what the 組長 does when it gets message `n`. */
async function inCall(script: TimedEvent[], lead: (n: number, buddy: TeamBuddy) => void = () => {}) {
  const clock = new FakeClock();
  const calls = new FakeCalls(clock, { script });
  let n = 0;
  const agent = new FakeAgent(() => (lead(++n, buddy), "組長寫的文字"));
  const buddy: TeamBuddy = new TeamBuddy({ clock, call: calls, agent });
  await buddy.start();
  buddy.click();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      clock.advance(100);
      await flush();
    }
  };
  /** Until `ms` in the 通話, which connects after 1700. */
  let at = -1700;
  const to = async (ms: number) => {
    await pass(ms - at);
    at = ms;
  };
  return { buddy, agent, to, said: () => calls.started[0].said };
}
const DISPATCH = "派工：前台認為現在有事要做";

test("派工後 0.6 秒沒有新的字才送；每一則有編號；沒有說話就結束時，前台不用再等", async () => {
  const w = await inCall(ONE_THING);
  await w.to(3100);
  assert.deepEqual(w.agent.prompts, []);
  await w.to(3300);
  assert.deepEqual(w.agent.prompts, [`老師：幫我打開講義\n【第 1 則。${DISPATCH}】`]);
  assert.deepEqual(w.said(), [{ text: "", delegation: "a" }]);
});

test("字一直來時，派工後最多等 2 秒；晚到的後半接著送，而且只送新的字", async () => {
  const w = await inCall([...teacherSays(500, ["幫我把", "燈箱", "關掉", "再打開", "講義"], { lateMs: 1500 }), ...delegation(2000)]);
  await w.to(4100);
  assert.deepEqual(w.agent.prompts, [`老師：幫我把燈箱關掉再打開講義\n【第 1 則。${DISPATCH}】`]);
  const late = await inCall([...teacherSays(500, ["幫我把燈箱"]), ...delegation(2600), ...teacherSays(1800, ["關掉"], { lateMs: 2500 })]);
  await late.to(6000);
  assert.deepEqual(late.agent.prompts, [`老師：幫我把燈箱\n【第 1 則。${DISPATCH}】`, "老師：關掉\n【第 2 則。上一句晚到的後半】"]);
});

test("同一句話有兩個派工：只送一則，前台不用等第一個", async () => {
  const w = await inCall([...ONE_THING, ...delegation(2900, "b")], (_n, buddy) => void buddy.say({ kind: "start", text: "正在打開講義", about: 1 }));
  await w.to(6000);
  assert.equal(w.agent.prompts.length, 1);
  assert.deepEqual(w.said(), [{ text: "", delegation: "a" }, { text: "還在做：正在打開講義", delegation: "b" }]);
});

test("有派工但是沒有新的字：2 秒後照樣通知組長", async () => {
  const w = await inCall(delegation(1000));
  await w.to(2900);
  assert.deepEqual(w.agent.prompts, []);
  await w.to(3100);
  assert.deepEqual(w.agent.prompts, [`【第 1 則。${DISPATCH}，但是老師沒有新的字】`]);
});

test("前台回應了老師但沒有派工：2.5 秒後送；前台的回音不算老師的話", async () => {
  const w = await inCall([...teacherSays(500, ["夥伴你好"]), ...frontSaysWithEcho(2300, "老師好，今天上什麼？")]);
  await w.to(6200);
  assert.deepEqual(w.agent.prompts, []);
  await w.to(6700);
  assert.deepEqual(w.agent.prompts, ["老師：夥伴你好\n前台：老師好，今天上什麼？\n【第 1 則。沒有派工：前台回應了老師】"]);
});

test("對學生講課：什麼都不送。之後有派工時，只送最近 2 分鐘，送過的不再送", async () => {
  const lecture = [10, 60, 130, 170].flatMap((s) => teacherSays(s * 1000, [`第${s}秒的講課`]));
  const w = await inCall([...lecture, ...teacherSays(200_000, ["幫我打開講義"]), ...delegation(202_000), ...teacherSays(210_000, ["放大"]), ...delegation(212_000)]);
  await w.to(199_900);
  assert.deepEqual(w.agent.prompts, []);
  await w.to(215_000);
  assert.deepEqual(w.agent.prompts, [
    `老師：第130秒的講課\n老師：第170秒的講課\n老師：幫我打開講義\n【第 1 則。${DISPATCH}】`,
    `老師：放大\n【第 2 則。${DISPATCH}】`,
  ]);
});

test("對學生講課時，前台念組長的話：講課的話不送；老師再跟前台說話、前台自己回應時才送", async () => {
  const w = await inCall([
    ...ONE_THING,
    ...teacherSays(4000, ["同學們翻到第三頁"]), ...frontSays(6500, "正在打開講義。"),
    ...teacherSays(9000, ["小明你來念第一題"]), ...frontSays(12_500, "講義打開了。"), ...frontSays(14_500, "可以看了喔。"),
    ...teacherSays(20_000, ["夥伴你好"]), ...frontSays(22_000, "老師好。"),
  ]);
  await w.to(5000);
  w.buddy.say({ kind: "start", text: "正在打開講義", about: 1 });
  await w.to(12_000);
  w.buddy.say({ kind: "done", text: "講義打開了", about: 1 });
  await w.to(21_900);
  assert.equal(w.agent.prompts.length, 1);
  await w.to(26_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.match(w.agent.prompts[1], /老師：夥伴你好\n前台：老師好。\n【第 2 則。沒有派工/);
});

test("Claude Code 失敗時，前台念出原因也不算回應：講課的話不送", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(4000, ["同學們翻到第三頁"]), ...frontSays(6500, "大腦沒有回應。")], () => {
    throw new Error("壞了");
  });
  await w.to(12_000);
  assert.match(w.said()[0].text, /壞了/);
  assert.equal(w.agent.prompts.length, 1);
});

test("講課一直沒有停頓：也只送最近 2 分鐘的字", async () => {
  const words = Array.from({ length: 200 }, (_, i) => `字${i}，`);
  const w = await inCall([...teacherSays(500, words, { blanks: false }), ...delegation(140_000)]);
  await w.to(143_000);
  assert.equal(w.agent.prompts.length, 1);
  assert.doesNotMatch(w.agent.prompts[0], /字0，|字10，/);
  assert.match(w.agent.prompts[0], /字199，/);
});

test("同一件事的第二個「開始」不念；別的事照念", async () => {
  const answers: string[] = [];
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["再查天氣"]), ...delegation(8000, "b")], (n, buddy) => {
    answers.push(buddy.say({ kind: "start", text: `正在做第 ${n} 件`, about: n }));
    if (n === 2) answers.push(buddy.say({ kind: "start", text: "正在打開第一章", about: 1 }));
  });
  await w.to(10_000);
  assert.deepEqual(w.said(), [{ text: "還在做：正在做第 1 件", delegation: "a" }, { text: "還在做：正在做第 2 件", delegation: "b" }]);
  assert.deepEqual(answers, [TEXT.saidIt, TEXT.saidIt, TEXT.startSaidBefore]);
});

test("前台已經回答過的聊天，組長的回答不念，並告訴它前台說了什麼", async () => {
  let answer = "";
  const w = await inCall([...teacherSays(500, ["今天星期幾"]), ...delegation(2600, "a"), ...frontSays(2700, "今天星期一喔。")], (_n, buddy) => {
    answer = buddy.say({ kind: "other", text: "今天是星期一", about: 1 });
  });
  await w.to(5000);
  assert.equal(answer, TEXT.frontAnswered("今天星期一喔。"));
  assert.deepEqual(w.said(), [{ text: "", delegation: "a" }]);
});

test("前台只說了「好」，或只是轉告組長的話，不算回答過", async () => {
  const w = await inCall([...teacherSays(500, ["講義開好了沒"]), ...delegation(2600, "a"), ...frontSays(2700, "好。"), ...frontSays(5000, "還在打開。")], (n, buddy) => {
    buddy.say({ kind: "other", text: "還在打開", about: n });
  });
  await w.to(5500);
  w.buddy.say({ kind: "other", text: "快好了", about: 1 });
  assert.deepEqual(w.said().map((s) => s.text), ["還在打開", "快好了"]);
});

test("沒有這一則，或通話結束了：不念，並告訴組長", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  assert.equal(w.buddy.say({ kind: "done", text: "好了", about: 2 }), TEXT.noSuchMessage(2, 1));
  w.buddy.click();
  assert.equal(w.buddy.say({ kind: "done", text: "好了", about: 1 }), TEXT.callIsOver);
  assert.deepEqual(w.said(), [{ text: "", delegation: "a" }]);
});

test("Claude Code 出錯時，前台收到原因", async () => {
  const w = await inCall(ONE_THING, () => {
    throw new Error("Claude Code 已結束（代碼 4）");
  });
  await w.to(4000);
  assert.deepEqual(w.said(), [{ text: "沒有做成：Claude Code 已結束（代碼 4）", delegation: "a" }]);
});

// ---- the instructions ----

test("前台的說明：自然地回應，不說還沒確定的事，以組長說的為準；沒有固定的回應句子", () => {
  const text = teamFrontInstructions("zh-TW");
  for (const part of ["用你自己的話自然地回應", "也可以繼續聊天", "不說還沒確定的事，例如已經做好了，或一定會做", "有沒有開始、要問什麼、有沒有做完，以大腦說的為準"]) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /先說一聲|收到了/);
});

test("組長的說明：危險的事派工以前先問，只問一次，同意就登記，把限制告訴組員", () => {
  for (const part of [
    "付款、送出、刪除和關閉未存檔的內容，派工以前先問清楚",
    "同一件事只問一次。對象或內容變了才再問",
    "老師同意，就用 register_consent 登記",
    "把限制也告訴組員",
  ]) assert.ok(LEAD_RULES.includes(part), part);
});

test("組員的說明：不自己問老師，告訴組長；直接改原檔，沒把握時先複製或先問；沒有留下 ask_teacher 和旁白", () => {
  for (const part of [
    "要問老師，或被關卡擋下時，停下來告訴組長。不要自己問老師",
    "直接改原本的檔案",
    "會改掉一大半，或沒有把握時，自己先複製一份舊的，或先請組長問老師",
    "## 網頁（Claude in Chrome）",
  ]) assert.ok(MEMBER_RULES.includes(part), part);
  assert.doesNotMatch(MEMBER_RULES, /ask_teacher|旁白|先問老師|你是「夥伴」/);
});

test("組長的說明只給組長，組員的說明只給背景組員", () => {
  const { instructions, claudeOptions } = teamSession();
  assert.equal(instructions, LEAD_RULES);
  assert.equal(claudeOptions.agents.member.prompt, MEMBER_RULES);
  assert.equal(claudeOptions.agents.member.background, true);
  assert.ok(LEAD_RULES.includes("subagent_type: member"));
});
