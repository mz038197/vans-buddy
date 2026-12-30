// The real desk actions, with Electron shell, the 專用 Chrome and PowerShell replaced by fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDeskActions, windowsSearchSql, type DeskSystem } from "../main/desk-actions";

function fakeSystem(over: Partial<DeskSystem> = {}) {
  const calls: string[] = [];
  const system: DeskSystem = {
    openPath: async (p) => (calls.push(`openPath ${p}`), ""),
    powershell: async (script) => (calls.push(`powershell`), calls.push(script), ""),
    homeDir: "C:\\Users\\T",
    ...over,
  };
  return { system, calls };
}

const noPage = async () => assert.fail("not a web page");

test("HTML 檔開在專用 Chrome，其他檔案和資料夾照舊用預設程式開", async () => {
  const { system, calls } = fakeSystem();
  const pages: string[] = [];
  const desk = createDeskActions(system, () => [], async (file) => void pages.push(file));
  for (const file of ["D:\\教材\\遊戲.HTML", "D:\\a.htm", "D:\\講義.pptx", "D:\\html"]) await desk.openFile(file);
  assert.deepEqual(pages, ["D:\\教材\\遊戲.HTML", "D:\\a.htm"]);
  assert.deepEqual(calls, ["openPath D:\\講義.pptx", "openPath D:\\html"]);
});

test("打開檔案失敗時回報原因", async () => {
  const { system } = fakeSystem({ openPath: async () => "Failed to open path" });
  await assert.rejects(createDeskActions(system, () => [], noPage).openFile("X.pptx"), /Failed to open path/);
});

test("找檔案：每個詞都要在檔名裡，範圍是使用者資料夾", () => {
  const sql = windowsSearchSql("本週 簡報", "C:\\Users\\T");
  assert.match(sql, /System\.FileName LIKE '%本週%' AND System\.FileName LIKE '%簡報%'/);
  assert.match(sql, /SCOPE='file:C:\/Users\/T'/);
  assert.match(sql, /ORDER BY System\.DateModified DESC/);
});

test("找檔案：老師說的話不會跳出 SQL 字串", () => {
  const sql = windowsSearchSql(`a'b 100% x_y`, "C:\\Users\\T");
  // Quotes and LIKE wildcards are removed from the words, so each word stays inside its '%...%' literal.
  assert.match(sql, /LIKE '%ab%' AND System\.FileName LIKE '%100%' AND System\.FileName LIKE '%xy%'/);
  assert.equal(sql.split("'").length % 2, 1, "quotes are balanced");
});

test("找檔案：用 Windows 搜尋索引，把 ItemUrl 換成可以打開的真實路徑（不是中文顯示路徑）", async () => {
  const { system, calls } = fakeSystem({
    powershell: async (script) => (calls.push(script), "file:C:/Users/T/Desktop/本週簡報.pptx\r\nfile:C:/Users/T/Old/本週簡報-舊.pptx\r\n"),
  });
  const files = await createDeskActions(system, () => [], noPage).findFiles("本週 簡報");
  assert.deepEqual(files, ["C:\\Users\\T\\Desktop\\本週簡報.pptx", "C:\\Users\\T\\Old\\本週簡報-舊.pptx"]);
  assert.match(calls[0], /Search\.CollatorDSO/);
  assert.match(calls[0], /System\.ItemUrl/);
  assert.doesNotMatch(calls[0], /ItemPathDisplay/);
});

test("找檔案：沒有可用的詞時不查詢", async () => {
  const { system, calls } = fakeSystem();
  assert.deepEqual(await createDeskActions(system, () => [], noPage).findFiles(`" '`), []);
  assert.deepEqual(calls, []);
});

test("捷徑清單由設定讀出", () => {
  const { system } = fakeSystem();
  const list = [{ name: "課程網站", target: "https://example.edu" }];
  assert.deepEqual(createDeskActions(system, () => list, noPage).shortcuts(), list);
});
