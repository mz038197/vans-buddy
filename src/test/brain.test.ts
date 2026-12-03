// 指令 → Claude Code → spoken result (ticket #3), tested at the 夥伴核心 with a fake agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, makeFakes } from "./fakes";

async function speak(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.click();
  f.clock.advance(1500);
  buddy.click();
  await buddy.recorded(audio());
}

test("轉錄文字送給 Claude Code；回覆顯示在對話框並用語音念出", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "現在幾點", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;

  const done = speak(f, buddy);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(agent.prompts, ["現在幾點"]);
  assert.equal(f.view.state, "processing");
  assert.equal(f.view.bubble, "現在幾點");

  await agent.reply("現在是上午十點。");
  await done;
  assert.equal(f.view.bubble, "現在是上午十點。");
  assert.deepEqual(f.spoken, ["現在是上午十點。"]);
  assert.equal(f.view.state, "idle");
});

test("啟動時建立 agent 連線；完成前圖案顯示準備中，完成後回到待命", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  assert.equal(agent.startCalls, 1);
  assert.equal(f.view.state, "starting");
  await agent.ready();
  await started;
  assert.equal(f.view.state, "idle");
});

test("準備中點圖案：夥伴告訴老師還在準備，不聽取也不送出指令", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "現在幾點", agent });
  const buddy = new Buddy(f.ports);
  void buddy.start();
  buddy.click();
  assert.equal(f.view.state, "starting");
  assert.ok(!f.log.includes("recorder:start"));
  assert.match(f.view.bubble ?? "", /還在準備/);
  assert.match(f.spoken[0] ?? "", /還在準備/);
  assert.deepEqual(agent.prompts, []);
});

test("agent 連線失敗時，夥伴顯示出錯狀態與原因", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.failStart("請先在終端機執行 claude 並登入");
  await started;
  assert.equal(f.view.state, "error");
  assert.match(f.view.bubble ?? "", /請先在終端機執行 claude 並登入/);
});

test("指令執行中 agent 出錯時，夥伴顯示出錯狀態與原因", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "把 LINE 關掉", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  const done = speak(f, buddy);
  await new Promise((r) => setImmediate(r));
  await agent.fail("Claude Code 已結束");
  await done;
  assert.equal(f.view.state, "error");
  assert.match(f.view.bubble ?? "", /Claude Code 已結束/);
});

test("指令紀錄：轉錄文字、每一步、時間與結果", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "把 LINE 關掉", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  const done = speak(f, buddy); // the command starts at 1500 ms
  await new Promise((r) => setImmediate(r));
  f.clock.advance(500);
  agent.step("agent-desktop: desktop_list_windows");
  f.clock.advance(700);
  agent.step("agent-desktop: desktop_close_window");
  f.clock.advance(300);
  await agent.reply("LINE 已關掉。");
  await done;

  assert.deepEqual(buddy.history(), [
    {
      text: "把 LINE 關掉",
      startedAt: 1500,
      entries: [
        { kind: "step", title: "agent-desktop: desktop_list_windows", at: 2000 },
        { kind: "step", title: "agent-desktop: desktop_close_window", at: 2700 },
      ],
      finishedAt: 3000,
      result: "LINE 已關掉。",
    },
  ]);
});

test("指令紀錄記下錯誤，最新的在最前面，最多 20 筆", async () => {
  let n = 0;
  const agent = new FakeAgent((text) => {
    if (++n === 21) throw new Error("連線中斷");
    return `好的 ${n}`;
  });
  const f = makeFakes({ transcript: "下一頁", agent });
  const buddy = new Buddy(f.ports);
  await buddy.start();
  for (let i = 0; i < 21; i++) await speak(f, buddy);

  const history = buddy.history();
  assert.equal(history.length, 20);
  assert.match(history[0]!.error ?? "", /連線中斷/);
  assert.equal(history[0]!.result, undefined);
  assert.equal(history[1]!.result, "好的 20");
  assert.equal(history[19]!.result, "好的 2");
});

test("連續兩個指令都送進同一個對話，不重新啟動 agent", async () => {
  const f = makeFakes({ transcript: "把剛剛那個關掉" });
  const buddy = new Buddy(f.ports);
  await buddy.start();
  await speak(f, buddy);
  await speak(f, buddy);
  assert.equal(f.agent.startCalls, 1);
  assert.deepEqual(f.agent.prompts, ["把剛剛那個關掉", "把剛剛那個關掉"]);
});

test("準備中按喚醒鍵：也告訴老師還在準備，不聽取", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ agent });
  const buddy = new Buddy(f.ports);
  void buddy.start();
  buddy.wakeKeyDown();
  f.clock.advance(1000);
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "starting");
  assert.ok(!f.log.includes("recorder:start"));
  assert.match(f.spoken[0] ?? "", /還在準備/);
});
