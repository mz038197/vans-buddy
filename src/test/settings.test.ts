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
