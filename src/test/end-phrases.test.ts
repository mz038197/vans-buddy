// 結尾口令 (VC-61): the end of a 聽寫 can be 「送出」, 「換行」 or 「清掉」. Tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { sortHeard } from "../core/heard";
import { audio, makeFakes } from "./fakes";

/** Click, speak, 說完自動結束, then deliver the audio. */
async function speak(buddy: Buddy, f: ReturnType<typeof makeFakes>, said: string) {
  f.say(said);
  buddy.click();
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
}

test("以「送出」結尾：去掉口令和它前面的標點，貼上後按 Enter", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "今天的作業是第三章，送出。");
  assert.deepEqual(f.pasted, ["今天的作業是第三章"]);
  assert.deepEqual(f.pasteEnds, ["enter"]);
  assert.equal(f.view.state, "idle");
});

test("以「換行」結尾：貼上後按 Shift+Enter", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "第一點 換行");
  assert.deepEqual(f.pasted, ["第一點"]);
  assert.deepEqual(f.pasteEnds, ["shift+enter"]);
});

test("以「清掉」結尾：放棄這次聽寫，什麼都不貼上，也不顯示失敗", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "這句說錯了，清掉！");
  assert.deepEqual(f.pasted, []);
  assert.deepEqual(f.logLines, []);
  assert.deepEqual(f.spoken, []);
  assert.equal(f.view.state, "idle");
});

test("沒有結尾口令：照原文貼上，不按鍵", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "今天的作業是第三章。");
  assert.deepEqual(f.pasted, ["今天的作業是第三章。"]);
  assert.deepEqual(f.pasteEnds, [null]);
});

test("句子中間的口令是內文：照樣貼上", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "送出表單之前要換行，不要清掉資料");
  assert.deepEqual(f.pasted, ["送出表單之前要換行，不要清掉資料"]);
  assert.deepEqual(f.pasteEnds, [null]);
});

test("口令前面沒有停頓（標點或空白）時是內文：照原文貼上，不按鍵", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "作業已經送出");
  assert.deepEqual(f.pasted, ["作業已經送出"]);
  assert.deepEqual(f.pasteEnds, [null]);
});

test("一次只認一個口令：「請換行，送出」貼上「請換行」，再按 Enter", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "請換行，送出");
  assert.deepEqual(f.pasted, ["請換行"]);
  assert.deepEqual(f.pasteEnds, ["enter"]);
});

test("右引號不是停頓：「他說「好」送出」照原文貼上；停頓前的右引號照樣貼上", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "他說「好」送出");
  await speak(buddy, f, "他說「好」，送出");
  assert.deepEqual(f.pasted, ["他說「好」送出", "他說「好」"]);
  assert.deepEqual(f.pasteEnds, [null, "enter"]);
});

test("結尾重疊時，比較長而且符合的口令優先（設定的口令有重疊時）", () => {
  const words = { callWords: ["夥伴"], endPhrases: { send: ["送出"], newLine: ["不 送出"], clear: [] } };
  // Both 「送出」 (after a space) and 「不 送出」 (after 「，」) count here, so the length decides.
  assert.deepEqual(sortHeard("先寫到這裡，不 送出", words), { kind: "dictation", text: "先寫到這裡", end: "shift+enter" });
  assert.deepEqual(sortHeard("先寫到這裡，送出", words), { kind: "dictation", text: "先寫到這裡", end: "enter" });
});

for (const [said, end] of [["送出", "enter"], ["換行。", "shift+enter"]] as const) {
  test(`只說「${said}」：只按鍵，不貼上文字`, async () => {
    const f = makeFakes();
    const buddy = new Buddy(f.ports);
    await speak(buddy, f, said);
    assert.deepEqual(f.pasted, [""]);
    assert.deepEqual(f.pasteEnds, [end]);
    assert.equal(f.view.state, "idle");
  });
}

test("只說「清掉」：什麼都不做，也不顯示失敗", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "清掉");
  assert.deepEqual(f.pasted, []);
  assert.deepEqual(f.logLines, []);
  assert.equal(f.view.state, "idle");
});

test("「送出」不經過確認點：不問老師，直接按 Enter", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "大家好，送出");
  assert.deepEqual(f.pasteEnds, ["enter"]);
  assert.deepEqual(f.spoken, []);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "idle");
});

test("貼上失敗時不按任何鍵：顯示失敗的樣子", async () => {
  const f = makeFakes({ failPaste: "agent-desktop 出錯" });
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "大家好，送出");
  assert.deepEqual(f.pasteEnds, []);
  assert.equal(f.view.state, "listening-failed");
});

test("以呼叫詞開頭的指令不套用結尾口令：口令原樣交給 Claude Code", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  await speak(buddy, f, "夥伴，在 LINE 打「你好」然後送出");
  assert.deepEqual(f.agent.prompts, ["在 LINE 打「你好」然後送出"]);
  assert.deepEqual(f.pasted, []);
});
