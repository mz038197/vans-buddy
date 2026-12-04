import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureBuddyFolder } from "../main/buddy-folder";

function tempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "home-test-"));
}

test("全新電腦：夥伴資料夾、工作資料夾、electron 資料夾、空的技能資料夾和 CLAUDE.md 都建立好", () => {
  const home = tempHome();
  const folder = ensureBuddyFolder({ home });
  assert.deepEqual(folder, {
    root: path.join(home, ".vansbuddy"),
    workspace: path.join(home, ".vansbuddy", "workspace"),
    electron: path.join(home, ".vansbuddy", "electron"),
  });
  assert.ok(existsSync(folder.electron));
  assert.deepEqual(readdirSync(path.join(home, ".vansbuddy", "workspace", ".claude", "skills")), []);
  assert.match(readFileSync(path.join(home, ".vansbuddy", "workspace", "CLAUDE.md"), "utf8"), /夥伴/);
});

test("技能資料夾裡已經有技能時，啟動後技能檔案不變", () => {
  const home = tempHome();
  const skill = path.join(home, ".vansbuddy", "workspace", ".claude", "skills", "my-skill");
  mkdirSync(skill, { recursive: true });
  writeFileSync(path.join(skill, "SKILL.md"), "老師的技能");
  ensureBuddyFolder({ home });
  assert.deepEqual(readdirSync(path.dirname(skill)), ["my-skill"]);
  assert.equal(readFileSync(path.join(skill, "SKILL.md"), "utf8"), "老師的技能");
});
