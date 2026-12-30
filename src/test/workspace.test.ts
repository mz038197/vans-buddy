import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MEMBER_RULES } from "../main/team-rules";
import { ensureWorkspace } from "../main/workspace";

/** One "## " section of the rules, up to the next "## " heading. */
function rulesSection(heading: string): string {
  const start = MEMBER_RULES.indexOf(heading);
  assert.ok(start >= 0, `the rules have a ${heading} section`);
  const end = MEMBER_RULES.indexOf("\n## ", start + 1);
  return MEMBER_RULES.slice(start, end < 0 ? undefined : end);
}

test("夥伴的工作資料夾與 CLAUDE.md 會自動建立", () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "ws-test-")), "workspace");
  const cwd = ensureWorkspace(dir);
  assert.equal(cwd, dir);
  const rules = readFileSync(path.join(dir, "CLAUDE.md"), "utf8");
  assert.match(rules, /夥伴/);
  assert.deepEqual(readdirSync(path.join(dir, ".claude", "skills")), []);
});

test("技能資料夾裡已經有技能時，工作資料夾建立後技能檔案不變", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-test-"));
  const skill = path.join(dir, ".claude", "skills", "my-skill");
  mkdirSync(skill, { recursive: true });
  writeFileSync(path.join(skill, "SKILL.md"), "老師的技能");
  ensureWorkspace(dir);
  assert.deepEqual(readdirSync(path.dirname(skill)), ["my-skill"]);
  assert.equal(readFileSync(path.join(skill, "SKILL.md"), "utf8"), "老師的技能");
});

test("組員的規則：先用捷徑清單，再用夥伴 MCP 的工具，而且不能改捷徑清單", () => {
  assert.match(MEMBER_RULES, /捷徑清單/);
  assert.match(MEMBER_RULES, /list_shortcuts/);
  assert.match(MEMBER_RULES, /不要搜尋/);
  assert.match(MEMBER_RULES, /不能新增或修改捷徑/);
  for (const tool of ["open_url", "web_search", "find_files", "open_file"]) assert.match(MEMBER_RULES, new RegExp(`mcp__vans__${tool}`));
});

test("組員的規則：讀一段文字時，讀那個區域一次，不要一直用 desktop_find 找", () => {
  assert.match(MEMBER_RULES, /要讀畫面上一段文字.*desktop_snapshot.*root.*只讀一次/);
  assert.match(MEMBER_RULES, /desktop_find.*最多用 2 次/);
});

test("每次啟動都用目前版本的 CLAUDE.md 取代舊的", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-test-"));
  writeFileSync(path.join(dir, "CLAUDE.md"), "舊的規則");
  ensureWorkspace(dir);
  assert.ok(existsSync(path.join(dir, "CLAUDE.md")));
  assert.doesNotMatch(readFileSync(path.join(dir, "CLAUDE.md"), "utf8"), /舊的規則/);
});

test("組員的規則：表單欄位先用 set_value，不用 type", () => {
  const section = MEMBER_RULES.slice(MEMBER_RULES.indexOf("## 操作畫面"), MEMBER_RULES.indexOf("## 工作方式"));
  assert.match(section, /表單欄位.*desktop_set_value.*desktop_type/);
});

test("組員的規則：網頁一律在夥伴分頁用 Claude in Chrome 做，open_url 和 web_search 只是退回", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /打開網址.*搜尋.*捷徑.*點擊.*填表.*讀網頁/);
  assert.match(section, /夥伴分頁/);
  assert.match(section, /mcp__claude-in-chrome__/);
  assert.match(section, /不要用 agent-desktop 操作瀏覽器/);
  assert.match(section, /新的網站或搜尋.*開一個新的夥伴分頁/);
  assert.match(section, /往下捲.*點第二個.*最新的夥伴分頁/);
  assert.match(section, /做完不關夥伴分頁.*老師要求.*才關/);
  assert.match(section, /蓋過.*做完就關/);
  assert.match(section, /用 Edge.*agent-desktop/);
  assert.match(section, /Claude in Chrome 不能用時.*不說話.*mcp__vans__open_url.*mcp__vans__web_search.*agent-desktop/);
  assert.match(section, /只讀一次/);
  assert.match(section, /下載.*上傳.*列印.*對話框.*Windows 程式.*agent-desktop/);
});

test("組員的規則：按 tabId 取完整標題，只顯示一次，失敗就回報", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /navigate.*tabs_context_mcp.*tabId.*完整標題.*mcp__vans__show_buddy_tab 一次/);
  assert.match(section, /網頁開好了，但沒辦法切到前面.*不要重試/);
  assert.ok(section.indexOf("mcp__vans__show_buddy_tab") < section.indexOf("用 find 找元素"));
});

test("組員的規則：只有老師指定才加入分頁，不手動重做", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /老師自己開的分頁.*buddyTitles.*mcp__vans__adopt_tab.*失敗.*不要重試/);
  assert.doesNotMatch(section, /將分頁加入群組|刪除群組|從群組中移除/);
  assert.ok(section.indexOf("mcp__vans__adopt_tab") < section.indexOf("用 find 找元素"));
});

test("組員的規則：捷徑網址和搜尋不再直接用 open_url、web_search", () => {
  const section = rulesSection("## 捷徑清單");
  assert.doesNotMatch(section, /網址用 mcp__vans__open_url/);
  assert.doesNotMatch(section, /搜尋…」用 mcp__vans__web_search/);
  assert.match(section, /網址.*網頁段落/);
});

test("組員的規則：移到或切到 AI 窗時用 mcp__vans__go_to_ai_window，不用 desktop_find", () => {
  const section = rulesSection("## AI 窗");
  assert.match(section, /移到或切到 AI 窗.*mcp__vans__go_to_ai_window.*不用 `desktop_find`/);
});

test("組員的規則：移動滑鼠到有名字的東西，先用 desktop_find 再用 desktop_hover，找不到元素才用截圖和座標", () => {
  const section = rulesSection("## 移動滑鼠");
  assert.match(section, /desktop_find.*desktop_hover/);
  assert.match(section, /找不到元素.*才.*desktop_screenshot.*desktop_mouse_move.*座標/);
  assert.ok(section.indexOf("desktop_find") < section.indexOf("desktop_screenshot"), "find comes before the screenshot");
});

test("組員的規則：移動滑鼠和移動後的點擊用 agent-desktop，網頁上的東西也一樣", () => {
  const section = rulesSection("## 移動滑鼠");
  assert.match(section, /移動滑鼠和移動後的點擊.*agent-desktop.*網頁上的東西也一樣/);
  assert.match(section, /Claude in Chrome 不會移動真的游標/);
});

test("組員的規則：「移到……」只移游標；「移到……並按下」「點……」「切到……」才點一下", () => {
  const section = rulesSection("## 移動滑鼠");
  assert.match(section, /「移到……」.*只移游標.*不點/);
  assert.match(section, /「移到……並按下」.*「點……」.*「切到……」.*才.*點一下/);
});
