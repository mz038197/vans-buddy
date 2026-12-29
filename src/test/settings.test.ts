import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ApiKeyStore, SettingsStore } from "../main/settings";

const tempDir = () => mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));

test("設定檔不存在時使用預設值；存檔後下次啟動讀回位置", () => {
  const dir = tempDir();
  assert.equal(new SettingsStore(dir).load().position, null);
  new SettingsStore(dir).update({ position: { x: 120, y: 340 } });
  assert.deepEqual(new SettingsStore(dir).load().position, { x: 120, y: 340 });
  assert.ok(readdirSync(dir).includes("settings.json"));
});

test("設定檔壞掉時使用預設值，不讓夥伴啟動失敗", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), "{not json");
  assert.equal(new SettingsStore(dir).load().position, null);
});

test("捷徑清單：新增、修改、刪除，存在設定 JSON", () => {
  const dir = tempDir();
  assert.deepEqual(new SettingsStore(dir).load().shortcuts, []);
  const store = new SettingsStore(dir);
  store.setShortcuts([{ name: "課程網站", target: "https://example.edu" }]);
  store.setShortcuts([...store.load().shortcuts, { name: "本週簡報", target: "D:\\課程\\week5.pptx" }]);
  store.setShortcuts(store.load().shortcuts.map((s) => (s.name === "課程網站" ? { ...s, target: "https://example.edu/ml" } : s)));
  assert.deepEqual(new SettingsStore(dir).load().shortcuts, [
    { name: "課程網站", target: "https://example.edu/ml" },
    { name: "本週簡報", target: "D:\\課程\\week5.pptx" },
  ]);
  store.setShortcuts(store.load().shortcuts.filter((s) => s.name !== "課程網站"));
  const json = JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8"));
  assert.deepEqual(json.shortcuts, [{ name: "本週簡報", target: "D:\\課程\\week5.pptx" }]);
});

test("捷徑清單：去掉空白、略過沒有名稱或目標的列、同名只留第一個", () => {
  const store = new SettingsStore(tempDir());
  const saved = store.setShortcuts([
    { name: "  課程網站 ", target: " https://example.edu " },
    { name: "", target: "https://x" },
    { name: "空的", target: "  " },
    { name: "課程網站", target: "https://dup" },
    { name: 3, target: null } as any,
  ]);
  assert.deepEqual(saved, [{ name: "課程網站", target: "https://example.edu" }]);
});

test("設定檔裡的捷徑清單壞掉時當作空清單", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ shortcuts: "oops" }));
  assert.deepEqual(new SettingsStore(dir).load().shortcuts, []);
});

// Reverses the bytes: enough to prove the file never holds the plain key.
const fakeCipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from([...Buffer.from(s, "utf8")].reverse()),
  decryptString: (b: Buffer) => Buffer.from([...b].reverse()).toString("utf8"),
};

test("API Key 先讀環境變數 VCR_API_KEY", () => {
  const dir = tempDir();
  const store = new ApiKeyStore(dir, fakeCipher, { VCR_API_KEY: "from-env" });
  store.save("typed-in");
  assert.equal(store.get(), "from-env");
  assert.equal(store.source(), "env");
});

test("沒有環境變數時，使用設定視窗輸入的金鑰，加密存在本機", () => {
  const dir = tempDir();
  const store = new ApiKeyStore(dir, fakeCipher, {});
  assert.equal(store.get(), null);
  assert.equal(store.source(), "none");
  store.save("  typed-in-key  ");
  assert.equal(new ApiKeyStore(dir, fakeCipher, {}).get(), "typed-in-key");
  assert.equal(new ApiKeyStore(dir, fakeCipher, {}).source(), "stored");
  for (const file of readdirSync(dir)) {
    assert.ok(!readFileSync(path.join(dir, file)).toString("utf8").includes("typed-in-key"), `${file} 不可有明文金鑰`);
  }
});

test("系統不能加密時拒絕儲存金鑰，不留下明文", () => {
  const dir = tempDir();
  const store = new ApiKeyStore(dir, { ...fakeCipher, isEncryptionAvailable: () => false }, {});
  assert.throws(() => store.save("typed-in-key"), /加密/);
  assert.deepEqual(readdirSync(dir), []);
});

test("外觀與隱私模式存在設定 JSON，下次啟動沿用", () => {
  const dir = tempDir();
  const first = new SettingsStore(dir).load();
  assert.equal(first.privacyMode, false);
  assert.equal(first.picture, null);
  assert.deepEqual(first.statePictures, {});
  new SettingsStore(dir).update({
    privacyMode: true,
    picture: "C:\\pics\\cat.png",
    statePictures: { listening: "C:\\pics\\cat-ear.png" },
  });
  const next = new SettingsStore(dir).load();
  assert.equal(next.privacyMode, true);
  assert.equal(next.picture, "C:\\pics\\cat.png");
  assert.deepEqual(next.statePictures, { listening: "C:\\pics\\cat-ear.png" });
});

test("喚醒鍵存在設定 JSON，預設沒有；下次啟動讀回", () => {
  const dir = tempDir();
  assert.equal(new SettingsStore(dir).load().wakeKey, null);
  assert.equal(new SettingsStore(dir).setWakeKey(0x22), 0x22);
  assert.equal(new SettingsStore(dir).load().wakeKey, 0x22);
  assert.equal(new SettingsStore(dir).setWakeKey(null), null);
  assert.equal(new SettingsStore(dir).load().wakeKey, null);
});

test("舊設定檔裡的聽寫鍵值被忽略，存檔時也不再寫回", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ wakeKey: 0x22, dictationKey: 0x21 }));
  const store = new SettingsStore(dir);
  assert.equal(store.load().wakeKey, 0x22);
  assert.equal("dictationKey" in store.load(), false);
  store.update({ privacyMode: true });
  assert.equal("dictationKey" in JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")), false);
});

test("喚醒鍵可以設成舊的聽寫鍵", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ wakeKey: 0x22, dictationKey: 0x21 }));
  assert.equal(new SettingsStore(dir).setWakeKey(0x21), 0x21);
  assert.equal(new SettingsStore(dir).load().wakeKey, 0x21);
});

test("不合理的按鍵代碼當作沒有設定", () => {
  const store = new SettingsStore(tempDir());
  assert.equal(store.setWakeKey(300), null);
  assert.equal(store.setWakeKey(1.5), null);
});

test("舊設定檔照常打開：舊版的欄位不讀也不轉換；再存設定以後，「新版（通話）」和「語音回覆」的值還在", () => {
  const dir = tempDir();
  const file = path.join(dir, "settings.json");
  writeFileSync(file, JSON.stringify({ wakeKey: 0x22, newVersion: false, voiceReplies: false, heardWords: { callWords: ["小助手"], endPhrases: { send: ["發射"], newLine: [], clear: ["清掉"] } } }));
  const store = new SettingsStore(dir);
  assert.equal(store.load().wakeKey, 0x22);
  assert.deepEqual(store.load().heardWords, { endPhrases: { send: ["發射"], newLine: [], clear: ["清掉"] } });
  store.update({ privacyMode: true });
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([saved.newVersion, saved.voiceReplies, saved.privacyMode], [false, false, true]);
});
