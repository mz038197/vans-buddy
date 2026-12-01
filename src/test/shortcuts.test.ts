import { test } from "node:test";
import assert from "node:assert/strict";
import { shortcutHint } from "../core/shortcuts";

const LIST = [
  { name: "課程網站", target: "https://example.edu/course" },
  { name: "本週簡報", target: "D:\\課程\\week5.pptx" },
  { name: "VS Code 筆記", target: "D:\\notes" },
];

test("「打開課程網站」附上捷徑的網址，要求直接打開、不要搜尋", () => {
  const hint = shortcutHint("打開課程網站", LIST);
  assert.ok(hint);
  assert.match(hint, /課程網站 → https:\/\/example\.edu\/course/);
  assert.match(hint, /直接打開/);
  assert.match(hint, /不要搜尋/);
  assert.doesNotMatch(hint, /本週簡報/);
});

test("比較長的指令裡也找得到捷徑", () => {
  const hint = shortcutHint("打開本週簡報，翻到第 5 頁", LIST);
  assert.match(hint ?? "", /本週簡報 → D:\\課程\\week5\.pptx/);
});

test("轉錄多了空白或大小寫不同也算同一個捷徑", () => {
  assert.match(shortcutHint("打開 vscode筆記", LIST) ?? "", /VS Code 筆記 → D:\\notes/);
  assert.match(shortcutHint("打開 課程 網站", LIST) ?? "", /課程網站/);
});

test("指令裡沒有捷徑名稱時不附加任何內容", () => {
  assert.equal(shortcutHint("把 LINE 關掉", LIST), null);
  assert.equal(shortcutHint("打開課程網站", []), null);
});
