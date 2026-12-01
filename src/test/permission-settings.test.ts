// 權限開關 (ticket #9): the settings JSON, the Claude Code settings file, and the ACP request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SettingsStore } from "../main/settings";
import { activeSwitches, permissionAsk, visibleSwitches, writeAskRules } from "../main/permission-settings";

const tempDir = () => mkdtempSync(path.join(tmpdir(), "vans-buddy-perm-"));

test("權限開關：預設全部開啟；關掉一個存在設定 JSON，下次啟動讀回", () => {
  const dir = tempDir();
  assert.deepEqual(new SettingsStore(dir).load().permissions, { commands: true, files: true, desktop: true, browser: true, web: true });
  new SettingsStore(dir).setPermission("files", false);
  assert.equal(new SettingsStore(dir).load().permissions.files, false);
  assert.equal(new SettingsStore(dir).load().permissions.web, true);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")).permissions.files, false);
});

test("權限開關：不認得的開關名稱不存檔；壞掉的值當作開啟", () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ permissions: { commands: "no", web: false } }));
  const store = new SettingsStore(dir);
  assert.deepEqual(store.load().permissions, { commands: true, files: true, desktop: true, browser: true, web: false });
  store.setPermission("nope" as never, false);
  assert.equal("nope" in store.load().permissions, false);
});

test("Claude Code 權限設定：ask 規則寫在工作資料夾的 .claude/settings.local.json，保留其他內容", () => {
  const work = tempDir();
  writeAskRules(work, ["Bash", "PowerShell"]);
  const file = path.join(work, ".claude", "settings.local.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { permissions: { ask: ["Bash", "PowerShell"] } });

  writeFileSync(file, JSON.stringify({ env: { A: "1" }, permissions: { ask: ["Bash"], allow: ["Read"] } }));
  writeAskRules(work, []);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { env: { A: "1" }, permissions: { ask: [], allow: ["Read"] } });
});

test("Claude Code 權限設定：壞掉的檔案被換掉", () => {
  const work = tempDir();
  mkdirSync(path.join(work, ".claude"));
  writeFileSync(path.join(work, ".claude", "settings.local.json"), "{oops");
  writeAskRules(work, ["Edit"]);
  assert.deepEqual(JSON.parse(readFileSync(path.join(work, ".claude", "settings.local.json"), "utf8")), { permissions: { ask: ["Edit"] } });
});

test("ACP 權限請求：工具名稱取自 _meta.claudeCode.toolName，標題和選項照原樣", () => {
  const options = [{ optionId: "allow-once", name: "Yes", kind: "allow_once" as const }];
  const ask = permissionAsk({
    sessionId: "s1",
    toolCall: { toolCallId: "t1", title: "claude-in-chrome: tabs_context_mcp", _meta: { claudeCode: { toolName: "mcp__claude-in-chrome__tabs_context_mcp" } } },
    options,
  });
  assert.deepEqual(ask, { tool: "mcp__claude-in-chrome__tabs_context_mcp", title: "claude-in-chrome: tabs_context_mcp", options });
  assert.equal(permissionAsk({ sessionId: "s1", toolCall: { toolCallId: "t2" }, options: [] }).tool, undefined);
});

test("瀏覽器開關：Claude in Chrome 不能用時被隱藏", () => {
  const names = (available: boolean) => visibleSwitches(available).map((s) => s.name);
  assert.deepEqual(names(true), ["commands", "files", "desktop", "browser", "web"]);
  assert.deepEqual(names(false), ["commands", "files", "desktop", "web"]);
  const saved = { commands: true, files: true, desktop: true, browser: false, web: true };
  assert.equal(activeSwitches(saved, true).browser, false);
  assert.equal(activeSwitches(saved, false).browser, true, "a hidden switch makes no rule");
});
