// 夥伴語言 in the settings (VC-69).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SettingsStore } from "../main/settings";

const tempDir = () => mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));

test("預設夥伴語言是繁體中文", () => {
  assert.equal(new SettingsStore(tempDir()).load().language, "zh-TW");
});

test("舊設定檔沒有夥伴語言：當作繁體中文，其他設定照常讀", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ privacyMode: true }));
  const settings = new SettingsStore(dir).load();
  assert.equal(settings.language, "zh-TW");
  assert.equal(settings.privacyMode, true);
});

test("設定檔裡的夥伴語言壞掉時當作繁體中文", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ language: "fr" }));
  assert.equal(new SettingsStore(dir).load().language, "zh-TW");
});

test("改成 English：存在設定 JSON，下次啟動讀回；不認得的值不存，回傳原來的夥伴語言", () => {
  const dir = tempDir();
  assert.equal(new SettingsStore(dir).setLanguage("en"), "en");
  assert.equal(new SettingsStore(dir).load().language, "en");
  assert.equal(new SettingsStore(dir).setLanguage("fr"), "en");
  assert.equal(new SettingsStore(dir).load().language, "en");
  assert.equal(new SettingsStore(dir).setLanguage("zh-TW"), "zh-TW");
  assert.equal(new SettingsStore(dir).load().language, "zh-TW");
});

test("夥伴語言是 English 時，呼叫詞的錯誤訊息仍是繁體中文", () => {
  const store = new SettingsStore(mkdtempSync(path.join(tmpdir(), "vans-buddy-test-")));
  store.setLanguage("en");
  const refused = store.setHeardWords({ callWords: "", send: "send", newLine: "", clear: "" });
  assert.deepEqual(refused, { ok: false, error: "呼叫詞不能是空的，請至少填一個。" });
});
