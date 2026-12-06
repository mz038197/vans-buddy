// 隱私模式 and 一般語音回覆 (ticket #10), tested at the 夥伴核心.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { present } from "../core/presentation";
import { audio, FakeAgent, makeFakes } from "./fakes";

async function speak(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.click();
  f.clock.advance(1500);
  buddy.click();
  await buddy.recorded(audio());
}

async function startedBuddy(f: ReturnType<typeof makeFakes>) {
  const buddy = new Buddy(f.ports);
  await buddy.start();
  return buddy;
}

test("隱私模式：對話框不顯示轉錄文字，結果只顯示並念出「完成」", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ transcript: "夥伴，打開成績單", agent });
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  buddy.settingsChanged({ privacyMode: true });

  const done = speak(f, buddy);
  await new Promise((r) => setImmediate(r));
  assert.notEqual(f.view.bubble, "打開成績單");
  await agent.reply("已打開王小明的成績單。");
  await done;
  assert.equal(f.view.bubble, "完成");
  assert.deepEqual(f.spoken, ["完成"]);
});

test("隱私模式：指令出錯時對話框只顯示「失敗」，不顯示原因", async () => {
  const agent = new FakeAgent(() => {
    throw new Error("找不到 王小明.xlsx");
  });
  const f = makeFakes({ transcript: "夥伴，打開王小明的成績", agent });
  const buddy = await startedBuddy(f);
  buddy.settingsChanged({ privacyMode: true });
  await speak(f, buddy);
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "失敗");
  assert.ok(!f.spoken.some((s) => s.includes("王小明")));
});

test("隱私模式：轉錄失敗時不顯示對話框，只顯示失敗的樣子", async () => {
  const f = makeFakes({ failTranscribe: "router 500" });
  const buddy = await startedBuddy(f);
  buddy.settingsChanged({ privacyMode: true });
  await speak(f, buddy);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "listening-failed");
});

test("關掉隱私模式後，對話框又顯示完整結果", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁", agent: new FakeAgent(() => "已翻到下一頁。") });
  const buddy = await startedBuddy(f);
  buddy.settingsChanged({ privacyMode: true });
  buddy.settingsChanged({ privacyMode: false });
  await speak(f, buddy);
  assert.equal(f.view.bubble, "已翻到下一頁。");
  assert.deepEqual(f.spoken, ["已翻到下一頁。"]);
});

test("關掉一般語音回覆：結果照常顯示在對話框，但不念出", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁", agent: new FakeAgent(() => "已翻到下一頁。") });
  const buddy = await startedBuddy(f);
  buddy.settingsChanged({ voiceReplies: false });
  await speak(f, buddy);
  assert.equal(f.view.bubble, "已翻到下一頁。");
  assert.deepEqual(f.spoken, []);
});

test("隱私模式加上關掉語音：對話框只顯示「完成」，不念出", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁", agent: new FakeAgent(() => "已翻到下一頁。") });
  const buddy = await startedBuddy(f);
  buddy.settingsChanged({ privacyMode: true, voiceReplies: false });
  await speak(f, buddy);
  assert.equal(f.view.bubble, "完成");
  assert.deepEqual(f.spoken, []);
});

// The 確認點 flow arrives in #7. It must show and speak its question with kind "question";
// this checks the one rule that the 夥伴核心 applies to every output.
test("確認點的問題不受隱私模式與語音開關影響：照常顯示並念出", () => {
  const q = "要送出這份報名表嗎？";
  for (const privacyMode of [false, true]) {
    for (const voiceReplies of [false, true]) {
      const asked = { text: q, language: "zh-TW" } as const;
      assert.deepEqual(present("question", asked, { privacyMode, voiceReplies }), { bubble: q, speak: [asked] });
    }
  }
});
