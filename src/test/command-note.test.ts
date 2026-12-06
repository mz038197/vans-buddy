// 夥伴語言 (VC-70): every 指令 to Claude Code gets the 夥伴語言 rule, and the 捷徑清單 note when it names a shortcut.
import { test } from "node:test";
import assert from "node:assert/strict";
import { commandNote } from "../core/command-note";

const LIST = [{ name: "課程網站", target: "https://example.edu/course" }];

test("繁體中文：每個指令都附上台灣繁體中文的規則，不用簡體字", () => {
  const note = commandNote("把 LINE 關掉", "zh-TW", LIST);
  assert.match(note, /台灣的繁體中文/);
  assert.match(note, /台灣的說法/);
  assert.match(note, /不(要)?用簡體字/);
  assert.doesNotMatch(note, /課程網站/);
});

test("English：每個指令都附上英文的規則，回覆最多 12 個字，旁白最多 8 個字", () => {
  const note = commandNote("close LINE", "en", LIST);
  assert.match(note, /English/);
  assert.match(note, /reply.*12 words/i);
  assert.match(note, /narration.*8 words/i);
  assert.doesNotMatch(note, /課程網站/);
});

test("指令也提到捷徑時，夥伴語言的規則和捷徑清單的說明都附上", () => {
  const zh = commandNote("打開課程網站", "zh-TW", LIST);
  assert.match(zh, /台灣的繁體中文/);
  assert.match(zh, /課程網站 → https:\/\/example\.edu\/course/);
  const en = commandNote("打開課程網站", "en", LIST);
  assert.match(en, /12 words/);
  assert.match(en, /課程網站 → https:\/\/example\.edu\/course/);
});
