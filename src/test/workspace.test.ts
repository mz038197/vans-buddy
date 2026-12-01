import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUDDY_RULES, ensureWorkspace } from "../main/workspace";

test("夥伴的工作資料夾與 CLAUDE.md 會自動建立", () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "ws-test-")), "work");
  const cwd = ensureWorkspace(dir);
  assert.equal(cwd, dir);
  const rules = readFileSync(path.join(dir, "CLAUDE.md"), "utf8");
  assert.match(rules, /夥伴/);
  assert.match(rules, /一句很短的繁體中文/);
});

test("夥伴規則：先用捷徑清單，再用夥伴 MCP 的工具，而且不能改捷徑清單", () => {
  assert.match(BUDDY_RULES, /捷徑清單/);
  assert.match(BUDDY_RULES, /list_shortcuts/);
  assert.match(BUDDY_RULES, /不要搜尋/);
  assert.match(BUDDY_RULES, /不能新增或修改捷徑/);
  for (const tool of ["open_url", "web_search", "find_files", "open_file"]) assert.match(BUDDY_RULES, new RegExp(`mcp__vans__${tool}`));
});

test("每次啟動都用目前版本的 CLAUDE.md 取代舊的", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-test-"));
  writeFileSync(path.join(dir, "CLAUDE.md"), "舊的規則");
  ensureWorkspace(dir);
  assert.ok(existsSync(path.join(dir, "CLAUDE.md")));
  assert.doesNotMatch(readFileSync(path.join(dir, "CLAUDE.md"), "utf8"), /舊的規則/);
});
