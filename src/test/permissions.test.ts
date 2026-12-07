// 權限開關 (ticket #9), tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, makeFakes } from "./fakes";

async function readyBuddy(opts: { transcript?: string; agent?: FakeAgent } = {}) {
  const f = makeFakes({ transcript: "夥伴，把 LINE 關掉", ...opts });
  const buddy = new Buddy(f.ports);
  await buddy.start();
  return { f, buddy };
}

/** The teacher holds the 喚醒鍵, speaks, and releases it. */
async function speak(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

test("權限開關：預設全部開啟，指令送出前的權限設定沒有任何規則", async () => {
  const { f, buddy } = await readyBuddy();
  await speak(f, buddy);
  assert.deepEqual(f.permissionRules, [[]]);
  assert.deepEqual(f.agent.prompts, ["把 LINE 關掉"]);
});

test("權限開關：關掉「執行指令」後，下一個指令的權限設定包含 Bash 和 PowerShell", async () => {
  const { f, buddy } = await readyBuddy();
  await speak(f, buddy);
  buddy.permissionsChanged({ commands: false });
  assert.equal(f.permissionRules.length, 1, "a change waits for the next 指令");
  await speak(f, buddy);
  assert.deepEqual(f.permissionRules.at(-1), ["Bash", "PowerShell"]);
});

test("權限開關：關掉「上網」後，也擋住夥伴自己打開網址和網路搜尋；打開和尋找電腦裡的檔案不受影響", async () => {
  const { f, buddy } = await readyBuddy();
  buddy.permissionsChanged({ web: false });
  await speak(f, buddy);
  const rules = f.permissionRules.at(-1)!;
  for (const rule of ["WebSearch", "WebFetch", "mcp__vans__open_url", "mcp__vans__web_search"]) assert.ok(rules.includes(rule), rule);
  assert.ok(!rules.some((r) => r.includes("open_file") || r.includes("find_files")));
});

const OPTIONS = [
  { optionId: "allow-always-x", kind: "allow_always" as const },
  { optionId: "allow-x", kind: "allow_once" as const },
  { optionId: "reject-x", kind: "reject_once" as const },
];

/** A 夥伴 that runs a 指令 and waits in Claude Code, so a permission request can come in. */
async function busyBuddy() {
  const agent = new FakeAgent();
  const said: NonNullable<Parameters<typeof makeFakes>[0]> = { transcript: "夥伴，幫我列出桌面的檔案", agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  void speak(f, buddy);
  await new Promise((r) => setImmediate(r));
  return { f, buddy, said, say: (text: string) => (said.transcript = text) };
}

test("權限請求變成確認點：說出被關掉的開關名稱；老師說「好」→ 只允許這一次", async () => {
  const { f, buddy, say } = await busyBuddy();
  const choice = buddy.permissionRequest({ tool: "PowerShell", title: "Get-ChildItem", options: OPTIONS });
  assert.equal(f.view.state, "confirming");
  assert.equal(f.view.bubble, "「執行指令」被關掉了，要臨時允許一次嗎？");
  assert.equal(f.spoken.at(-1), "「執行指令」被關掉了，要臨時允許一次嗎？");
  say("好");
  await speak(f, buddy);
  assert.equal(await choice, "allow-x");
});

test("權限請求變成確認點：老師說「不要」→ 拒絕這一次", async () => {
  const { f, buddy, say } = await busyBuddy();
  const choice = buddy.permissionRequest({ tool: "mcp__agent-desktop__desktop_click", options: OPTIONS });
  assert.equal(f.view.bubble, "「操作畫面」被關掉了，要臨時允許一次嗎？");
  say("不要");
  await speak(f, buddy);
  assert.equal(await choice, "reject-x");
});

test("權限請求變成確認點：60 秒沒有回答就拒絕；不認得的工具用它的標題", async () => {
  const { f, buddy } = await busyBuddy();
  const choice = buddy.permissionRequest({ tool: "SomethingElse", title: "奇怪的工具", options: OPTIONS });
  assert.equal(f.view.bubble, "「奇怪的工具」被關掉了，要臨時允許一次嗎？");
  f.clock.advance(60_000);
  assert.equal(await choice, "reject-x");
});

test("權限開關：關掉「瀏覽器」後，顯示夥伴分頁（show_buddy_tab）也變成確認點，和 Claude in Chrome 一樣", async () => {
  const { f, buddy } = await readyBuddy();
  buddy.permissionsChanged({ browser: false });
  await speak(f, buddy);
  const rules = f.permissionRules.at(-1)!;
  assert.ok(rules.includes("mcp__claude-in-chrome"));
  assert.ok(rules.includes("mcp__vans__show_buddy_tab"));
});

test("權限開關：關掉「瀏覽器」後，加入夥伴分頁（adopt_tab）也變成確認點", async () => {
  const { f, buddy } = await readyBuddy();
  buddy.permissionsChanged({ browser: false });
  await speak(f, buddy);
  assert.ok(f.permissionRules.at(-1)!.includes("mcp__vans__adopt_tab"));
});

test("權限請求：顯示夥伴分頁的確認點說出「瀏覽器」，不是「操作畫面」", async () => {
  const { f, buddy } = await busyBuddy();
  void buddy.permissionRequest({ tool: "mcp__vans__show_buddy_tab", options: OPTIONS });
  assert.equal(f.view.bubble, "「瀏覽器」被關掉了，要臨時允許一次嗎？");
});

test("權限開關：關掉「操作畫面」後，移到或切到 AI 窗（go_to_ai_window）也變成確認點：它移動真的游標", async () => {
  const { f, buddy } = await readyBuddy();
  buddy.permissionsChanged({ desktop: false });
  await speak(f, buddy);
  assert.ok(f.permissionRules.at(-1)!.includes("mcp__vans__go_to_ai_window"));
});

// VC-91: no Claude Code reads the answer to a permission request, so a model judges it. A word list misses natural answers.
test("權限請求：模型把老師的回答判斷成同意 → 只允許這一次；模型拿到問題和老師的原文", async () => {
  const { f, buddy, said } = await busyBuddy();
  const choice = buddy.permissionRequest({ tool: "PowerShell", title: "Get-ChildItem", options: OPTIONS });
  said.transcript = "沒關係，跑吧";
  said.verdict = "agree";
  await speak(f, buddy);
  assert.equal(await choice, "allow-x");
  assert.deepEqual(f.judgeCalls, [{ question: "「執行指令」被關掉了，要臨時允許一次嗎？", answer: "沒關係，跑吧" }]);
});

test("權限請求：模型判斷不清楚 → 再問一次，不猜", async () => {
  const { f, buddy, said } = await busyBuddy();
  let settled = false;
  const choice = buddy.permissionRequest({ tool: "PowerShell", options: OPTIONS });
  void choice.then(() => (settled = true));
  said.transcript = "嗯";
  said.verdict = "unclear";
  await speak(f, buddy);
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false);
  assert.equal(f.view.bubble, "我沒聽清楚。「執行指令」被關掉了，要臨時允許一次嗎？");
});

test("權限請求：模型失敗時，用詞表判斷；「不要」→ 拒絕這一次", async () => {
  const { f, buddy, said } = await busyBuddy();
  const choice = buddy.permissionRequest({ tool: "PowerShell", options: OPTIONS });
  said.transcript = "不要";
  said.verdict = "agree"; // ignored: the model fails
  said.failJudge = "router down";
  await speak(f, buddy);
  assert.equal(await choice, "reject-x");
});

test("權限請求：模型判斷時問題被取消，下一個問題照常顯示，老師可以回答它", async () => {
  const { f, buddy, said } = await busyBuddy();
  let release = () => {};
  said.judgeGate = new Promise<void>((r) => (release = r));
  const abort = new AbortController();
  const first = buddy.permissionRequest({ tool: "PowerShell", options: OPTIONS, signal: abort.signal });
  const second = buddy.askTeacher({ question: "要送出表單嗎？", kind: "confirm" });
  said.transcript = "好";
  const answered = speak(f, buddy);
  await new Promise((r) => setImmediate(r));
  assert.equal(f.judgeCalls.length, 1, "the model judges now");
  abort.abort();
  assert.equal(await first, "reject-x");
  release();
  await answered;
  assert.equal(f.view.state, "confirming");
  assert.equal(f.view.bubble, "要送出表單嗎？");

  said.judgeGate = undefined;
  said.transcript = "送吧";
  await speak(f, buddy);
  assert.deepEqual(await second, { kind: "confirm_reply", text: "送吧" });
});
