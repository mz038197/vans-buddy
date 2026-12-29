// The core with a 組長 and its 組員 (VC-658): how Claude Code starts, the 權限開關, and the counts in buddy.log.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentProgress } from "../core/ports";
import { TeamBuddy } from "../core/team-buddy";
import { loggedAgent } from "../main/logged-agent";
import { LEAD_RULES, MEMBER_RULES } from "../main/team-rules";
import { teamAgentOptions } from "../main/team-session";
import { TEAM_WORKSPACE_RULES } from "../main/workspace";
import { delegation, frontSays, makeCallFakes, teacherSays } from "./fake-call";
import { inCall, ONE_THING } from "./fake-team";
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

// ---- 權限開關 ----

test("權限開關：下一則給組長的話開始用新的規則", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["把音量調小"]), ...delegation(7500, "b")]);
  await w.to(4000);
  assert.deepEqual(w.f.permissionRules, [[]]);
  w.buddy.permissionsChanged({ commands: false });
  assert.equal(w.f.permissionRules.length, 1);
  await w.to(10_000);
  assert.deepEqual(w.f.permissionRules.at(-1), ["Bash", "PowerShell"]);
});

// ---- buddy.log 的次數 ----

const LECTURE = "小明的成績是八十分";
const counts = (w: { f: { logLines: string[] } }) => w.f.logLines.filter((line) => line.startsWith("maybe extra words"));

test("記次數：講課和指令一起送出時記一次，寫第幾則、原因和句數，沒有說話的內容", async () => {
  const script = [...teacherSays(500, [LECTURE]), ...teacherSays(4000, ["幫我打開講義"]), ...delegation(5500, "a"), ...teacherSays(10_000, [LECTURE]), ...teacherSays(13_000, ["把音量調小"]), ...delegation(14_500, "b")];
  const w = await inCall(script, (n, buddy) => void buddy.say({ kind: "done", text: "好了。", about: n }));
  await w.to(18_000);
  assert.deepEqual(counts(w), [
    "maybe extra words to the 組長: 1 times (message 1, dispatch, 2 sentences)",
    "maybe extra words to the 組長: 2 times (message 2, dispatch, 2 sentences)",
  ]);
  assert.doesNotMatch(w.f.logLines.join("\n"), /小明|成績|講義|音量/);
});

test("記次數：只有一句，而且組長做了事或說了話：不算；組長什麼都沒做：算", async () => {
  const works = await inCall(ONE_THING, (n, buddy) => void buddy.say({ kind: "start", text: "正在打開。", about: n }));
  await works.to(5000);
  assert.deepEqual(counts(works), []);
  const ignores = await inCall(ONE_THING);
  await ignores.to(5000);
  assert.deepEqual(counts(ignores), ["maybe extra words to the 組長: 1 times (message 1, dispatch, 1 sentences, nothing done)"]);
});

test("記次數：前台自己回應的一句另外記，不和可能多送的次數混在一起；組長有說話就不記；沒有說話的內容", async () => {
  const script = [...teacherSays(500, [LECTURE]), ...frontSays(2500, "八十分很棒。"), ...teacherSays(9000, ["你好嗎"]), ...frontSays(11_000, "我很好，謝謝你。")];
  const answered = (w: { f: { logLines: string[] } }) => w.f.logLines.filter((line) => line.startsWith("one sentence that the 前台 answered"));
  const w = await inCall(script);
  await w.to(16_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.deepEqual(counts(w), []);
  assert.deepEqual(answered(w), [
    "one sentence that the 前台 answered went to the 組長: 1 times (message 1)",
    "one sentence that the 前台 answered went to the 組長: 2 times (message 2)",
  ]);
  assert.doesNotMatch(w.f.logLines.join("\n"), /小明|成績|八十分|你好|我很好/);
  const speaks = await inCall(script, (n, buddy) => void buddy.say({ kind: "done", text: "好了。", about: n }));
  await speaks.to(16_000);
  assert.deepEqual(answered(speaks), []);
});

test("記次數：沒有新字的派工、沒有送出的講課：都不算", async () => {
  const empty = await inCall(delegation(1000, "a"));
  await empty.to(5000);
  assert.equal(empty.agent.prompts.length, 1);
  assert.deepEqual(counts(empty), []);
  const lecture = await inCall(teacherSays(500, [LECTURE]));
  await lecture.to(8000);
  assert.equal(lecture.agent.prompts.length, 0);
  assert.deepEqual(counts(lecture), []);
});

// ---- 給 Claude Code 的設定 ----

test("規則檔沒有任何一方的規則：組長和組員都會讀它，各自的規則在 session 裡", () => {
  assert.match(TEAM_WORKSPACE_RULES, /組長.*組員.*照那份規則做/s);
  assert.doesNotMatch(TEAM_WORKSPACE_RULES, /mcp__|ask_teacher|旁白/);
  const noGate = { claudeOptions: () => ({ disallowedTools: ["x"] }) } as unknown as Parameters<typeof teamAgentOptions>[1];
  const options = teamAgentOptions(() => { throw new Error("not yet"); }, noGate);
  assert.ok(options.instructions.includes(LEAD_RULES));
  assert.ok(JSON.stringify(options.claudeOptions()).includes(JSON.stringify(MEMBER_RULES).slice(1, -1)));
  assert.deepEqual(options.claudeOptions().disallowedTools, ["x"]);
});

test("buddy.log 記組員的步驟名稱；停掉組員時記一行，沒有它的編號", () => {
  const lines: string[] = [];
  const steps: string[] = [];
  const buddy = { memberStep: (member: string, title: string) => void steps.push(`${member} ${title}`) } as unknown as TeamBuddy;
  teamAgentOptions(() => buddy, {} as Parameters<typeof teamAgentOptions>[1], (line) => void lines.push(line)).onMemberStep("m1", "open_file");
  const stopped: string[] = [];
  const agent = { prompt: async (_: string, _p: AgentProgress) => "", start: async () => {}, cancel: () => {}, newConversation: async () => {}, stopMember: (member: string) => void stopped.push(member) };
  loggedAgent((line) => void lines.push(line), agent).stopMember("m1");
  assert.deepEqual([steps, stopped], [["m1 open_file"], ["m1"]]);
  assert.deepEqual(lines, ["step open_file", "agent.stopMember"]);
});
