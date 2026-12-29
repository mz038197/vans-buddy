// The 指令紀錄 of the settings window.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CommandHistory } from "../core/history";

test("指令紀錄：最新的在最前面，最多 20 筆", () => {
  const history = new CommandHistory();
  for (let n = 1; n <= 21; n++) history.begin(`第 ${n} 個`, n);
  const texts = history.list().map((r) => r.text);
  assert.equal(texts.length, 20);
  assert.deepEqual([texts[0], texts[19]], ["第 21 個", "第 2 個"]);
});
