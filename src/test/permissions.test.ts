// 權限開關 (ticket #9): the rules for Claude Code, and the question. How the 組長 asks it: leader-questions.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PERMISSION_SWITCHES, permissionQuestion, permissionRules } from "../core/permissions";

const without = (name: keyof typeof DEFAULT_PERMISSION_SWITCHES) => permissionRules({ ...DEFAULT_PERMISSION_SWITCHES, [name]: false });

test("權限開關：關掉「上網」後，也擋住網路搜尋和讀取網頁；打開和尋找電腦裡的檔案不受影響", () => {
  const rules = without("web");
  for (const rule of ["WebSearch", "WebFetch"]) assert.ok(rules.includes(rule), rule);
  assert.ok(!rules.some((r) => r.includes("open_file") || r.includes("find_files")));
});

test("權限開關：「瀏覽器」管專用 Chrome 和老師自己開的分頁；「操作畫面」也管移到 AI 窗，因為它移動真的游標", () => {
  for (const rule of ["mcp__agent-browser", "mcp__claude-in-chrome", "mcp__vans__open_page", "mcp__vans__show_page", "mcp__vans__list_pages", "mcp__vans__adopt_tab"]) assert.ok(without("browser").includes(rule), rule);
  assert.ok(without("desktop").includes("mcp__vans__go_to_ai_window"));
});

test("權限請求的問題說出被關掉的開關名稱；不認得的工具用它的標題", () => {
  for (const [tool, name] of [["PowerShell", "執行指令"], ["mcp__agent-desktop__desktop_click", "操作畫面"], ["mcp__agent-browser__agent_browser_click", "瀏覽器"], ["SomethingElse", "奇怪的工具"]])
    assert.equal(permissionQuestion({ tool, title: "奇怪的工具", options: [] }), `「${name}」被關掉了，要臨時允許一次嗎？`);
});
