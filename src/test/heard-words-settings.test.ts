// 呼叫詞 and 結尾口令 in the settings (VC-63). Each field holds words split by commas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SettingsStore } from "../main/settings";

const tempDir = () => mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));

test("預設呼叫詞是「夥伴,伙伴」，結尾口令是「送出」、「換行」、「清掉」", () => {
  assert.deepEqual(new SettingsStore(tempDir()).load().heardWords, {
    callWords: ["夥伴", "伙伴"],
    endPhrases: { send: ["送出"], newLine: ["換行"], clear: ["清掉"] },
  });
});

test("每一欄用逗號分開好幾個詞，去掉空白和重複；存在設定 JSON，下次啟動讀回", () => {
  const dir = tempDir();
  const result = new SettingsStore(dir).setHeardWords({ callWords: " 小助手 ，助手,小助手", send: "送出, 發送", newLine: "換行", clear: "清掉、不要了" });
  const words = { callWords: ["小助手", "助手"], endPhrases: { send: ["送出", "發送"], newLine: ["換行"], clear: ["清掉", "不要了"] } };
  assert.deepEqual(result, { ok: true, words });
  assert.deepEqual(new SettingsStore(dir).load().heardWords, words);
});

test("呼叫詞全部清空：拒絕，保留原來的設定，回傳錯誤訊息", () => {
  const dir = tempDir();
  const store = new SettingsStore(dir);
  store.setHeardWords({ callWords: "小助手", send: "送出", newLine: "換行", clear: "清掉" });
  const refused = store.setHeardWords({ callWords: " , ，", send: "送出", newLine: "換行", clear: "清掉" });
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /呼叫詞/);
  assert.deepEqual(new SettingsStore(dir).load().heardWords.callWords, ["小助手"]);
});

test("某一個結尾口令欄位清空：那個動作關閉，其他照常", () => {
  const store = new SettingsStore(tempDir());
  const result = store.setHeardWords({ callWords: "夥伴", send: "送出", newLine: "", clear: "清掉" });
  assert.equal(result.ok, true);
  assert.deepEqual(store.load().heardWords.endPhrases, { send: ["送出"], newLine: [], clear: ["清掉"] });
});

test("同一個詞放在兩個結尾口令欄位：拒絕，保留原來的設定，錯誤訊息說出那個詞", () => {
  const dir = tempDir();
  const store = new SettingsStore(dir);
  const refused = store.setHeardWords({ callWords: "夥伴", send: "送出,好了", newLine: "換行", clear: "好了" });
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /好了/);
  assert.deepEqual(new SettingsStore(dir).load().heardWords.endPhrases, { send: ["送出"], newLine: ["換行"], clear: ["清掉"] });
});

test("設定檔裡的呼叫詞和結尾口令壞掉時使用預設值", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ heardWords: { callWords: [], endPhrases: "oops" } }));
  assert.deepEqual(new SettingsStore(dir).load().heardWords.callWords, ["夥伴", "伙伴"]);
  assert.deepEqual(new SettingsStore(dir).load().heardWords.endPhrases, { send: ["送出"], newLine: ["換行"], clear: ["清掉"] });
});
