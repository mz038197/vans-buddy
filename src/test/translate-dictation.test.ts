// 聽寫翻成夥伴語言 (VC-74): the 夥伴 finds the 結尾口令 in the words as heard, then translates
// only the 聽寫 text, and only when it is not in the 夥伴語言 yet. Tested at the 夥伴核心 with a fake translator port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TeamBuddy } from "../core/team-buddy";
import type { BuddyLanguage } from "../core/language";
import { makeCallFakes } from "./fake-call";
import { audio } from "./fakes";

/** The teacher holds the 喚醒鍵, says `said`, and releases it. */
async function speak(f: ReturnType<typeof makeCallFakes>, buddy: TeamBuddy, said: string) {
  f.say(said);
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

function buddyIn(language: BuddyLanguage, opts: Parameters<typeof makeCallFakes>[0] = {}) {
  const f = makeCallFakes(opts);
  const buddy = new TeamBuddy(f.ports);
  buddy.languageChanged(language);
  return { f, buddy };
}

test("English：中文的聽寫翻成英文再貼上", async () => {
  const { f, buddy } = buddyIn("en", { translation: "Today's homework is chapter three." });
  await speak(f, buddy, "今天的作業是第三章。");
  assert.deepEqual(f.translateCalls, [{ text: "今天的作業是第三章。", language: "en" }]);
  assert.deepEqual(f.pasted, ["Today's homework is chapter three."]);
});

test("繁體中文：英文的聽寫翻成繁體中文再貼上", async () => {
  const { f, buddy } = buddyIn("zh-TW", { translation: "今天的作業是第三章。" });
  await speak(f, buddy, "Today's homework is chapter three.");
  assert.deepEqual(f.translateCalls, [{ text: "Today's homework is chapter three.", language: "zh-TW" }]);
  assert.deepEqual(f.pasted, ["今天的作業是第三章。"]);
});

for (const [language, said] of [
  ["en", "Open the browser."],
  ["zh-TW", "今天的作業是第三章。"],
  ["zh-TW", "打開 LINE"],
] as const) {
  test(`${language}：內文已經是夥伴語言（「${said}」）時不呼叫翻譯，照原文貼上`, async () => {
    const { f, buddy } = buddyIn(language);
    await speak(f, buddy, said);
    assert.deepEqual(f.translateCalls, []);
    assert.deepEqual(f.pasted, [said]);
  });
}

for (const said of ["LINE", "GitHub。", "npm", "https://github.com/mz038197/vans-buddy"]) {
  test(`繁體中文：聽寫只有一個英文詞或網址（「${said}」）時不呼叫翻譯，照原文貼上`, async () => {
    const { f, buddy } = buddyIn("zh-TW");
    await speak(f, buddy, said);
    assert.deepEqual(f.translateCalls, []);
    assert.deepEqual(f.pasted, [said]);
  });
}

test("繁體中文：兩個英文詞就翻譯（「Open LINE」）", async () => {
  const { f, buddy } = buddyIn("zh-TW", { translation: "打開 LINE" });
  await speak(f, buddy, "Open LINE");
  assert.deepEqual(f.translateCalls, [{ text: "Open LINE", language: "zh-TW" }]);
  assert.deepEqual(f.pasted, ["打開 LINE"]);
});

test("English：中文的結尾口令用原文判斷，只翻口令前面的內文，貼上後照樣按 Enter", async () => {
  const { f, buddy } = buddyIn("en", { translation: "Chapter three." });
  await speak(f, buddy, "第三章，送出。");
  assert.deepEqual(f.translateCalls, [{ text: "第三章", language: "en" }]);
  assert.deepEqual(f.pasted, ["Chapter three."]);
  assert.deepEqual(f.pasteEnds, ["enter"]);
});

test("English：以「清掉」結尾時不翻譯，也不貼上", async () => {
  const { f, buddy } = buddyIn("en");
  await speak(f, buddy, "這句說錯了，清掉");
  assert.deepEqual(f.translateCalls, []);
  assert.deepEqual(f.pasted, []);
});

test("English：只說「送出」時不翻譯，只按 Enter", async () => {
  const { f, buddy } = buddyIn("en");
  await speak(f, buddy, "送出");
  assert.deepEqual(f.translateCalls, []);
  assert.deepEqual(f.pasted, [""]);
  assert.deepEqual(f.pasteEnds, ["enter"]);
});

test("翻譯用開始聽寫時的夥伴語言", async () => {
  const f = makeCallFakes({ transcript: "今天的作業是第三章。" });
  const buddy = new TeamBuddy(f.ports);
  buddy.languageChanged("en");
  buddy.wakeKeyDown();
  f.clock.advance(1500);
  buddy.languageChanged("zh-TW");
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.deepEqual(f.translateCalls, [{ text: "今天的作業是第三章。", language: "en" }]);
});

test("翻譯失敗時貼上原文，泡泡顯示「翻譯失敗，已貼上原文」，buddy.log 只記原因", async () => {
  const { f, buddy } = buddyIn("en", { failTranslate: "router 逾時：15 秒沒有回應" });
  await speak(f, buddy, "今天的作業是第三章，送出");
  assert.deepEqual(f.pasted, ["今天的作業是第三章"]);
  assert.deepEqual(f.pasteEnds, ["enter"]);
  assert.equal(f.view.bubble, "翻譯失敗，已貼上原文");
  assert.deepEqual(f.logLines, ["translation failed: router 逾時：15 秒沒有回應"]);
});
