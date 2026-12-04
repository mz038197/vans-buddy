import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SettingsStore } from "../main/settings";

test("耳機鍵預設關閉；存成開啟後，下次啟動沿用", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
  assert.equal(new SettingsStore(dir).load().earphoneKey, false);
  new SettingsStore(dir).update({ earphoneKey: true });
  assert.equal(new SettingsStore(dir).load().earphoneKey, true);
});
