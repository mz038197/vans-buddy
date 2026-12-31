// 權限開關 (ticket #9): which tools each switch covers. How a 組員 asks the teacher: team-questions.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { switchForTool } from "../core/permissions";

test("權限開關：「上網」管網路搜尋和讀取網頁；打開和尋找電腦裡的檔案不受任何開關影響", () => {
  for (const tool of ["WebSearch", "WebFetch"]) assert.equal(switchForTool(tool), "web");
  for (const tool of ["mcp__vans__open_file", "mcp__vans__find_files", "Read"]) assert.equal(switchForTool(tool), null);
});

test("權限開關：「瀏覽器」管專用 Chrome；「操作畫面」也管移到 AI 窗，因為它移動真的游標", () => {
  for (const tool of ["mcp__agent-browser__agent_browser_click", "mcp__vans__open_page", "mcp__vans__show_page", "mcp__vans__list_pages"]) assert.equal(switchForTool(tool), "browser", tool);
  for (const tool of ["mcp__vans__go_to_ai_window", "mcp__agent-desktop__desktop_click"]) assert.equal(switchForTool(tool), "desktop");
});

test("權限開關：「執行指令」和「修改檔案」", () => {
  for (const tool of ["Bash", "PowerShell"]) assert.equal(switchForTool(tool), "commands");
  for (const tool of ["Edit", "Write", "NotebookEdit"]) assert.equal(switchForTool(tool), "files");
});
