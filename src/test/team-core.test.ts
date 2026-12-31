// The core with its three 組員: how Claude Code starts, the counts in buddy.log, and what each session gets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TeamBuddy } from "../core/team-buddy";
import { loggedAgent } from "../main/logged-agent";
import { MEMBER_RULES } from "../main/team-rules";
import { MEMBER_MODEL, teamAgentOptions } from "../main/team-session";
import { frontInstructions } from "../core/front";
import { TEAM_WORKSPACE_RULES } from "../main/workspace";
import { delegation, makeCallFakes, teacherSays } from "./fake-call";
import { inCall, ONE_THING, wants } from "./fake-team";
import { FakeAgent, flush } from "./fakes";

// ---- 啟動 ----

test("Claude Code 不能啟動：顯示原因，start() 不會丟出錯誤", async () => {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent });
  const started = new TeamBuddy(f.ports).start();
  await flush();
  assert.equal(f.view.state, "starting");
  await agent.failStart("Claude 還沒登入。");
  await started;
  assert.deepEqual({ ...f.view }, { state: "error", bubble: "Claude Code 連線失敗：Claude 還沒登入。" });
});

test("先準備 agent-desktop 再啟動 Claude Code；agent-desktop 不能用時說原因，Claude Code 照樣啟動", async () => {
  const f = makeCallFakes();
  const order: string[] = [];
  f.ports.desktop = { prepare: async () => (order.push("desktop"), Promise.reject(new Error("找不到檔案"))) };
  const start = f.ports.agent.start.bind(f.ports.agent);
  f.ports.agent.start = () => (order.push("agent"), start());
  await new TeamBuddy(f.ports).start();
  assert.deepEqual(order, ["desktop", "agent"]);
  assert.equal(f.view.state, "error");
  assert.match(f.view.bubble!, /找不到檔案/);
});

test("agent-desktop 和 Claude Code 都不能啟動：顯示 Claude Code 的原因", async () => {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent });
  f.ports.desktop = { prepare: () => Promise.reject(new Error("找不到檔案")) };
  const started = new TeamBuddy(f.ports).start();
  await flush();
  await agent.failStart("Claude 還沒登入。");
  await started;
  assert.deepEqual({ ...f.view }, { state: "error", bubble: "Claude Code 連線失敗：Claude 還沒登入。" });
});

// ---- buddy.log 的次數 ----

const LECTURE = "小明的成績是八十分";
const counts = (w: { f: { logLines: string[] } }) => w.f.logLines.filter((line) => line.startsWith("maybe extra words"));

test("記次數：講課和指令一起送出時記一次，寫句數，沒有說話的內容", async () => {
  const w = await inCall([...teacherSays(500, [LECTURE]), ...wants(4000, "幫我打開講義")], (_text, member, buddy) => buddy.say(member, { kind: "done", text: "好了。", thing: "講義" }));
  await w.to(9000);
  assert.deepEqual(counts(w), ["maybe extra words to a 組員: 1 times (2 sentences)"]);
  assert.doesNotMatch(w.f.logLines.join("\n"), /小明|成績|講義/);
});

test("記次數：只有一句，而且組員做了事或說了話：不算；組員什麼都沒做：算；沒有字的派工和講課：不算", async () => {
  const works = await inCall(ONE_THING, (_text, member, buddy) => buddy.say(member, { kind: "start", text: "正在打開。", thing: "講義" }));
  await works.to(5000);
  assert.deepEqual(counts(works), []);
  const ignores = await inCall(ONE_THING, () => {});
  await ignores.to(5000);
  assert.deepEqual(counts(ignores), ["maybe extra words to a 組員: 1 times (1 sentences, nothing done)"]);
  for (const script of [delegation(1000, "a"), teacherSays(500, [LECTURE])]) {
    const w = await inCall(script, () => {});
    await w.to(8000);
    assert.deepEqual([w.agent.letters.length, counts(w)], [0, []]);
  }
});

test("只有派工、沒有字：前台說沒聽清楚", async () => {
  const w = await inCall(delegation(1000, "a"));
  await w.to(5000);
  assert.deepEqual(w.calls.started[0]!.said, [{ text: "我沒聽清楚，請再說一次。", delegation: "a" }]);
});

// ---- 給 Claude Code 的設定 ----

test("規則在 session 裡，不在工作資料夾的 CLAUDE.md；三個組員都用 Sonnet 5.6、推理程度 low", () => {
  assert.match(TEAM_WORKSPACE_RULES, /組員.*照那份規則做/s);
  assert.doesNotMatch(TEAM_WORKSPACE_RULES, /mcp__|組長/);
  const options = teamAgentOptions(() => { throw new Error("not yet"); }, {} as Parameters<typeof teamAgentOptions>[1]);
  assert.equal(options.instructions, MEMBER_RULES);
  assert.deepEqual(MEMBER_MODEL, { ANTHROPIC_MODEL: "claude-sonnet-5-6", CLAUDE_CODE_EFFORT_LEVEL: "low" });
});

test("buddy.log 記哪個組員的哪一步，還有每一輪、插話和停；沒有話的內容", async () => {
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  const steps: string[] = [];
  const buddy = { memberStep: (...step: string[]) => void steps.push(step.join(" ")) } as unknown as TeamBuddy;
  teamAgentOptions(() => buddy, {} as Parameters<typeof teamAgentOptions>[1], log).onStep("m1", "open_file", "mcp__vans__open_file");
  const agent = loggedAgent(log, new FakeAgent(() => {}));
  await agent.prompt("m1", "小明的成績", "zh-TW", () => {});
  await agent.steer("m2", "小明的成績", "zh-TW");
  agent.cancel("m3");
  assert.deepEqual(steps, ["m1 open_file mcp__vans__open_file"]);
  for (const part of ["m1 step mcp__vans__open_file", "agent.prompt m1", "agent.steer m2", "agent.cancel m3"]) assert.ok(lines.some((line) => line.includes(part)), part);
  assert.doesNotMatch(lines.join("\n"), /小明/);
});

test("組員的規則：同意、轉給別人、停自己的事和說話，都說清楚", () => {
  assert.match(MEMBER_RULES, /付款.*送出.*刪除.*關閉未存檔/s);
  assert.match(MEMBER_RULES, /對學生說的「好」「對」「可以」不是回答/);
  assert.match(MEMBER_RULES, /沒有明確同意，就當作不同意/);
  assert.match(MEMBER_RULES, /老師同意以後，先重新讀取視窗/);
  assert.match(MEMBER_RULES, /用 pass_on 轉給那個組員/);
  assert.match(MEMBER_RULES, /不用做你的事了：用 stop_mine/);
  assert.match(MEMBER_RULES, /老師只聽得到你用 say 說的話/);
  assert.doesNotMatch(MEMBER_RULES, /組長|ask_teacher|SendMessage|agentId/);
});

test("前台的規則：只有整句「停」「全部停」不用派工，別種說法的停都要派工；問做到哪了時自己回答", () => {
  const rules = frontInstructions("zh-TW");
  assert.match(rules, /整句只有「停」或「全部停」時，不用派工/);
  assert.match(rules, /別的說法要停、取消或不要做某件事時，一定要派工/);
  assert.match(rules, /問「做到哪了」.*自己回答，不用派工/);
  assert.match(rules, /老師回答問題時，一定要派工/);
});
