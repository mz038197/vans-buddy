// The real desk actions, with Electron shell, Chrome and PowerShell replaced by fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDeskActions, googleSearchUrl, windowsSearchSql, type DeskSystem } from "../main/desk-actions";

function fakeSystem(over: Partial<DeskSystem> = {}) {
  const calls: string[] = [];
  const system: DeskSystem = {
    openExternal: async (url) => void calls.push(`openExternal ${url}`),
    openPath: async (p) => (calls.push(`openPath ${p}`), ""),
    launch: async (exe, args) => void calls.push(`launch ${exe} ${args.join(" ")}`),
    findExe: (name) => (name === "chrome.exe" ? "C:\\Chrome\\chrome.exe" : null),
    powershell: async (script) => (calls.push(`powershell`), calls.push(script), ""),
    homeDir: "C:\\Users\\T",
    ...over,
  };
  return { system, calls };
}

test("用 Chrome 搜尋：用 Chrome 打開 Google 搜尋結果", async () => {
  const { system, calls } = fakeSystem();
  await createDeskActions(system, () => []).webSearch("卷積神經網路");
  assert.deepEqual(calls, [`launch C:\\Chrome\\chrome.exe https://www.google.com/search?q=${encodeURIComponent("卷積神經網路")}`]);
});

test("沒有 Chrome 時，用預設瀏覽器打開 Google 搜尋結果", async () => {
  const { system, calls } = fakeSystem({ findExe: () => null });
  await createDeskActions(system, () => []).webSearch("CNN");
  assert.deepEqual(calls, ["openExternal https://www.google.com/search?q=CNN"]);
});

test("Google 搜尋網址會編碼特殊字元", () => {
  assert.equal(googleSearchUrl("a&b c"), "https://www.google.com/search?q=a%26b%20c");
});

test("開網址只接受 http 和 https", async () => {
  const { system, calls } = fakeSystem();
  const desk = createDeskActions(system, () => []);
  await desk.openUrl("https://example.edu/course");
  await assert.rejects(desk.openUrl("file:///C:/Windows/system32/calc.exe"), /網址/);
  assert.deepEqual(calls, ["openExternal https://example.edu/course"]);
});

test("打開檔案失敗時回報原因", async () => {
  const { system } = fakeSystem({ openPath: async () => "Failed to open path" });
  await assert.rejects(createDeskActions(system, () => []).openFile("X.pptx"), /Failed to open path/);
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
  const files = await createDeskActions(system, () => []).findFiles("本週 簡報");
  assert.deepEqual(files, ["C:\\Users\\T\\Desktop\\本週簡報.pptx", "C:\\Users\\T\\Old\\本週簡報-舊.pptx"]);
  assert.match(calls[0], /Search\.CollatorDSO/);
  assert.match(calls[0], /System\.ItemUrl/);
  assert.doesNotMatch(calls[0], /ItemPathDisplay/);
});

test("找檔案：沒有可用的詞時不查詢", async () => {
  const { system, calls } = fakeSystem();
  assert.deepEqual(await createDeskActions(system, () => []).findFiles(`" '`), []);
  assert.deepEqual(calls, []);
});

test("捷徑清單由設定讀出", () => {
  const { system } = fakeSystem();
  const list = [{ name: "課程網站", target: "https://example.edu" }];
  assert.deepEqual(createDeskActions(system, () => list).shortcuts(), list);
});
