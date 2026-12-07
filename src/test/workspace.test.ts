import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUDDY_RULES, ensureWorkspace } from "../main/workspace";

/** One "## " section of the rules, up to the next "## " heading. */
function rulesSection(heading: string): string {
  const start = BUDDY_RULES.indexOf(heading);
  assert.ok(start >= 0, `the rules have a ${heading} section`);
  const end = BUDDY_RULES.indexOf("\n## ", start + 1);
  return BUDDY_RULES.slice(start, end < 0 ? undefined : end);
}

test("夥伴的工作資料夾與 CLAUDE.md 會自動建立", () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "ws-test-")), "workspace");
  const cwd = ensureWorkspace(dir);
  assert.equal(cwd, dir);
  const rules = readFileSync(path.join(dir, "CLAUDE.md"), "utf8");
  assert.match(rules, /夥伴/);
  assert.match(rules, /一句很短的繁體中文/);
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

test("夥伴規則：先用捷徑清單，再用夥伴 MCP 的工具，而且不能改捷徑清單", () => {
  assert.match(BUDDY_RULES, /捷徑清單/);
  assert.match(BUDDY_RULES, /list_shortcuts/);
  assert.match(BUDDY_RULES, /不要搜尋/);
  assert.match(BUDDY_RULES, /不能新增或修改捷徑/);
  for (const tool of ["open_url", "web_search", "find_files", "open_file"]) assert.match(BUDDY_RULES, new RegExp(`mcp__vans__${tool}`));
});

test("夥伴規則：讀一段文字時，讀那個區域一次，不要一直用 desktop_find 找", () => {
  assert.match(BUDDY_RULES, /要讀畫面上一段文字.*desktop_snapshot.*root.*只讀一次/);
  assert.match(BUDDY_RULES, /desktop_find.*最多用 2 次/);
});

test("每次啟動都用目前版本的 CLAUDE.md 取代舊的", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-test-"));
  writeFileSync(path.join(dir, "CLAUDE.md"), "舊的規則");
  ensureWorkspace(dir);
  assert.ok(existsSync(path.join(dir, "CLAUDE.md")));
  assert.doesNotMatch(readFileSync(path.join(dir, "CLAUDE.md"), "utf8"), /舊的規則/);
});

test("夥伴規則：四類確認點一定要呼叫 ask_teacher，永遠不輸入密碼和信用卡號", () => {
  const section = BUDDY_RULES.slice(BUDDY_RULES.indexOf("## 確認點"));
  assert.match(section, /一定要先呼叫 mcp__vans__ask_teacher/);
  for (const kind of [/付款.*購買.*訂位/, /訊息.*email.*發文.*表單/, /刪除檔案或資料/, /關閉未存檔/]) assert.match(section, kind);
  assert.match(section, /不同意.*不要做/);
  assert.match(section, /老師說的原文/);
  assert.match(section, /不明確.*再問一次.*不要猜/);
  assert.match(section, /kind: "ask_back"/);
  assert.match(section, /永遠不要輸入密碼或信用卡號/);
});

test("夥伴規則：表單欄位先用 set_value，不用 type", () => {
  const section = BUDDY_RULES.slice(BUDDY_RULES.indexOf("## 操作畫面"), BUDDY_RULES.indexOf("## 工作方式"));
  assert.match(section, /表單欄位.*desktop_set_value.*desktop_type/);
});

test("夥伴規則：旁白只用繁體中文、最多 15 字、只在看得出來的事之前、不重複、一步的指令不說", () => {
  const start = BUDDY_RULES.indexOf("## 旁白");
  assert.ok(start >= 0, "the rules have a ## 旁白 section");
  const section = BUDDY_RULES.slice(start);
  assert.match(section, /繁體中文/);
  assert.match(section, /最多 15 個字/);
  assert.match(section, /看得出來/);
  assert.match(section, /不要重複/);
  assert.match(section, /只要一步.*不說旁白/);
});

test("夥伴規則：網頁一律在夥伴分頁用 Claude in Chrome 做，open_url 和 web_search 只是退回", () => {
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

test("夥伴規則：每個對話第一次 navigate 之後呼叫 show_buddy_tab，它命名夥伴的分頁群組；adopt_tab 之前要先有這個群組", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /每個對話第一次 navigate 之後一定要呼叫.*「夥伴 時:分」.*學生.*「夥伴 …」/);
  assert.match(section, /老師自己開的分頁.*這個對話已經有夥伴的分頁群組.*navigate.*mcp__vans__show_buddy_tab.*然後呼叫 mcp__vans__adopt_tab/);
});

test("夥伴規則：網頁工作開始時，先用 mcp__vans__show_buddy_tab 讓學生看到夥伴分頁", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /網頁工作開始時.*mcp__vans__show_buddy_tab/);
  assert.match(section, /show_buddy_tab.*夥伴分頁標題/);
  assert.ok(
    section.indexOf("mcp__vans__show_buddy_tab") < section.indexOf("用 find 找元素"),
    "the tool comes before the clicks and reads",
  );
});

test("夥伴規則：老師自己的分頁先用 mcp__vans__adopt_tab 加入夥伴分頁，失敗才用 agent-desktop 做同樣的步驟", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /老師自己開的分頁.*mcp__vans__adopt_tab/);
  assert.match(section, /adopt_tab.*失敗.*agent-desktop.*右鍵.*將分頁加入群組/);
  assert.ok(section.indexOf("mcp__vans__adopt_tab") < section.indexOf("用 find 找元素"), "the tab joins before the clicks and reads");
});

test("夥伴規則：退回 agent-desktop 時，只把舊的 Claude 群組裡的分頁移出來；老師自己的分頁群組不動，先問老師", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /從群組中移除.*舊群組是名稱為「Claude」的群組.*✅Claude.*⌛Claude.*舊對話的「夥伴 …」群組/);
  assert.match(section, /老師自己的分頁群組.*不要.*移出來.*問老師/);
  assert.match(section, /夥伴的分頁群組/);
  assert.doesNotMatch(section, /夥伴的群組/, "one name: 夥伴的分頁群組");
});

test("夥伴規則：adopt_tab 之前用 tabs_context_mcp（createIfEmpty: true）；夥伴的分頁群組在別的視窗時，分頁先移過去", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /tabs_context_mcp（createIfEmpty: true）.*mcp__vans__adopt_tab/);
  assert.match(section, /夥伴 時:分」群組.*不要點「Claude」.*「新群組」/);
  assert.match(section, /adopt_tab.*別的 Chrome 視窗.*移到那個視窗/);
  assert.match(section, /失敗.*agent-desktop.*將分頁移到其他視窗.*夥伴的分頁群組所在的視窗.*將分頁加入群組/);
});

test("夥伴規則：退回 agent-desktop 時，只有舊的 Claude 群組可以點「刪除群組」，不勾「不再詢問這個問題」", () => {
  const section = rulesSection("## 網頁");
  assert.match(section, /從群組中移除.*要移除分頁並刪除群組嗎？.*刪除群組/);
  assert.match(section, /不要勾「不再詢問這個問題」/);
  assert.match(section, /只有這些舊群組可以這樣刪除/);
});

test("夥伴規則：捷徑網址和搜尋不再直接用 open_url、web_search", () => {
  const section = rulesSection("## 捷徑清單");
  assert.doesNotMatch(section, /網址用 mcp__vans__open_url/);
  assert.doesNotMatch(section, /搜尋…」用 mcp__vans__web_search/);
  assert.match(section, /網址.*網頁段落/);
});

test("夥伴規則：移到或切到 AI 窗時用 mcp__vans__go_to_ai_window，不用 desktop_find", () => {
  const section = rulesSection("## AI 窗");
  assert.match(section, /移到或切到 AI 窗.*mcp__vans__go_to_ai_window.*不用 `desktop_find`/);
});

test("夥伴規則：移動滑鼠到有名字的東西，先用 desktop_find 再用 desktop_hover，找不到元素才用截圖和座標", () => {
  const section = rulesSection("## 移動滑鼠");
  assert.match(section, /desktop_find.*desktop_hover/);
  assert.match(section, /找不到元素.*才.*desktop_screenshot.*desktop_mouse_move.*座標/);
  assert.ok(section.indexOf("desktop_find") < section.indexOf("desktop_screenshot"), "find comes before the screenshot");
});

test("夥伴規則：移動滑鼠和移動後的點擊用 agent-desktop，網頁上的東西也一樣", () => {
  const section = rulesSection("## 移動滑鼠");
  assert.match(section, /移動滑鼠和移動後的點擊.*agent-desktop.*網頁上的東西也一樣/);
  assert.match(section, /Claude in Chrome 不會移動真的游標/);
});

test("夥伴規則：「移到……」只移游標；「移到……並按下」「點……」「切到……」才點一下", () => {
  const section = rulesSection("## 移動滑鼠");
  assert.match(section, /「移到……」.*只移游標.*不點/);
  assert.match(section, /「移到……並按下」.*「點……」.*「切到……」.*才.*點一下/);
});

test("夥伴規則：移動滑鼠前後不說旁白，成功後也不說結果", () => {
  const section = rulesSection("## 移動滑鼠");
  assert.match(section, /移動滑鼠前後不說旁白/);
  assert.match(section, /成功後也不說結果/);
});

test("夥伴規則：語言一節依照每個指令附上的夥伴語言，不寫死繁體中文；中文的長度限制只適用於繁體中文", () => {
  const section = rulesSection("## 語言");
  assert.match(section, /依照每個指令附上的夥伴語言/);
  assert.match(section, /回覆.*旁白.*問題/);
  assert.doesNotMatch(section, /都只用台灣的繁體中文/);
  assert.match(section, /長度限制只適用於繁體中文/);
  assert.match(section, /不要用簡體字/);
});
