import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buddyFolderPaths, ensureBuddyFolder, type BuddyFolder } from "../main/buddy-folder";

function tempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "home-test-"));
}

/** Make the 夥伴資料夾 in home, as main does after the single instance lock. */
function makeFolder(home: string, oldUserData: string): BuddyFolder {
  const folder = buddyFolderPaths(home);
  ensureBuddyFolder(folder, oldUserData);
  return folder;
}

test("夥伴資料夾的路徑只從使用者目錄算出來，不碰磁碟", () => {
  const home = tempHome();
  assert.deepEqual(buddyFolderPaths(home), {
    root: path.join(home, ".vansbuddy"),
    workspace: path.join(home, ".vansbuddy", "workspace"),
    electron: path.join(home, ".vansbuddy", "electron"),
    agentDesktop: path.join(home, ".vansbuddy", "agent-desktop"),
    agentBrowser: path.join(home, ".vansbuddy", "agent-browser"),
  });
  assert.deepEqual(readdirSync(home), []);
});

test("全新電腦：夥伴資料夾、工作資料夾、electron 資料夾、空的技能資料夾和 CLAUDE.md 都建立好", () => {
  const home = tempHome();
  const folder = makeFolder(home, path.join(home, "no-old-folder"));
  assert.ok(existsSync(folder.electron));
  assert.deepEqual(readdirSync(path.join(home, ".vansbuddy", "workspace", ".claude", "skills")), []);
  assert.match(readFileSync(path.join(home, ".vansbuddy", "workspace", "CLAUDE.md"), "utf8"), /夥伴/);
});

test("舊位置有 settings.json、新位置沒有時，複製過來，內容一樣，舊檔還在", () => {
  const home = tempHome();
  const oldUserData = tempHome();
  writeFileSync(path.join(oldUserData, "settings.json"), '{"avatar":"old"}');
  const folder = makeFolder(home, oldUserData);
  assert.equal(readFileSync(path.join(folder.root, "settings.json"), "utf8"), '{"avatar":"old"}');
  assert.equal(readFileSync(path.join(oldUserData, "settings.json"), "utf8"), '{"avatar":"old"}');
});

test("兩邊都有 settings.json 時，新位置的不變，也不回傳錯誤", () => {
  const home = tempHome();
  const oldUserData = tempHome();
  writeFileSync(path.join(oldUserData, "settings.json"), '{"avatar":"old"}');
  mkdirSync(path.join(home, ".vansbuddy"));
  writeFileSync(path.join(home, ".vansbuddy", "settings.json"), '{"avatar":"new"}');
  const folder = buddyFolderPaths(home);
  assert.equal(ensureBuddyFolder(folder, oldUserData), undefined);
  assert.equal(readFileSync(path.join(folder.root, "settings.json"), "utf8"), '{"avatar":"new"}');
});

test("舊位置有 api-key.bin、buddy.log 時，都不搬", () => {
  const home = tempHome();
  const oldUserData = tempHome();
  writeFileSync(path.join(oldUserData, "settings.json"), "{}");
  writeFileSync(path.join(oldUserData, "api-key.bin"), "old key");
  writeFileSync(path.join(oldUserData, "buddy.log"), "old log");
  const folder = makeFolder(home, oldUserData);
  assert.equal(existsSync(path.join(folder.root, "api-key.bin")), false);
  assert.equal(existsSync(path.join(folder.root, "buddy.log")), false);
  assert.deepEqual(readdirSync(oldUserData).sort(), ["api-key.bin", "buddy.log", "settings.json"]);
});

test("舊位置不存在時，夥伴資料夾照常建立，沒有 settings.json，也不回傳錯誤", () => {
  const home = tempHome();
  const folder = buddyFolderPaths(home);
  assert.equal(ensureBuddyFolder(folder, path.join(home, "AppData", "Roaming", "vans-buddy")), undefined);
  assert.ok(existsSync(folder.electron));
  assert.equal(existsSync(path.join(folder.root, "settings.json")), false);
});

test("settings.json 複製失敗時，夥伴資料夾照常建立，並回傳這個錯誤", () => {
  const home = tempHome();
  const oldUserData = tempHome();
  mkdirSync(path.join(oldUserData, "settings.json"));
  const folder = buddyFolderPaths(home);
  const copyError = ensureBuddyFolder(folder, oldUserData);
  assert.ok(copyError instanceof Error);
  assert.ok(existsSync(path.join(folder.workspace, "CLAUDE.md")));
  assert.ok(existsSync(folder.electron));
});
