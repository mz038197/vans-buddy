// The 夥伴 MCP, tested over real HTTP with the MCP SDK client. The desk actions are fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { defineTool, startBuddyMcp, type BuddyMcp } from "../main/buddy-mcp";
import { deskTools, type DeskActions } from "../main/desk-tools";
import type { Shortcut } from "../main/settings";

function fakeDesk(shortcuts: Shortcut[] = []) {
  const done: string[] = [];
  const desk: DeskActions = {
    openUrl: async (url) => void done.push(`openUrl ${url}`),
    webSearch: async (query) => void done.push(`webSearch ${query}`),
    findFiles: async (query) => (done.push(`findFiles ${query}`), ["C:\\Users\\T\\Desktop\\本週簡報.pptx"]),
    openFile: async (file) => void done.push(`openFile ${file}`),
    shortcuts: () => shortcuts,
  };
  return { desk, done };
}

async function connect(mcp: BuddyMcp, token = mcp.token) {
  const client = new Client({ name: "test", version: "0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcp.url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

const text = (r: any) => r.content.map((c: any) => c.text).join("");

test("夥伴 MCP 在同一個程序裡提供五個工具，而且都不會延後載入", async (t) => {
  const mcp = await startBuddyMcp(deskTools(fakeDesk().desk));
  t.after(() => mcp.close());
  const client = await connect(mcp);
  t.after(() => client.close());

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), ["find_files", "list_shortcuts", "open_file", "open_url", "web_search"]);
  for (const tool of tools) assert.equal(tool._meta?.["anthropic/alwaysLoad"], true, tool.name);
});

test("工具呼叫在夥伴程序裡執行：開網址、用 Chrome 搜尋、找檔案再打開", async (t) => {
  const { desk, done } = fakeDesk();
  const mcp = await startBuddyMcp(deskTools(desk));
  t.after(() => mcp.close());
  const client = await connect(mcp);
  t.after(() => client.close());

  await client.callTool({ name: "open_url", arguments: { url: "https://example.edu/course" } });
  await client.callTool({ name: "web_search", arguments: { query: "卷積神經網路" } });
  const found = await client.callTool({ name: "find_files", arguments: { query: "本週 簡報" } });
  assert.match(text(found), /本週簡報\.pptx/);
  await client.callTool({ name: "open_file", arguments: { path: "C:\\Users\\T\\Desktop\\本週簡報.pptx" } });

  assert.deepEqual(done, [
    "openUrl https://example.edu/course",
    "webSearch 卷積神經網路",
    "findFiles 本週 簡報",
    "openFile C:\\Users\\T\\Desktop\\本週簡報.pptx",
  ]);
});

test("list_shortcuts 讀出捷徑清單；沒有任何工具會修改捷徑清單", async (t) => {
  const shortcuts = [
    { name: "課程網站", target: "https://example.edu/course" },
    { name: "本週簡報", target: "D:\\課程\\week5.pptx" },
  ];
  const before = structuredClone(shortcuts);
  const mcp = await startBuddyMcp(deskTools(fakeDesk(shortcuts).desk));
  t.after(() => mcp.close());
  const client = await connect(mcp);
  t.after(() => client.close());

  const listed = text(await client.callTool({ name: "list_shortcuts", arguments: {} }));
  assert.match(listed, /課程網站 → https:\/\/example\.edu\/course/);
  assert.match(listed, /本週簡報 → D:\\課程\\week5\.pptx/);

  const { tools } = await client.listTools();
  const writers = tools.filter((x) => /shortcut/.test(x.name) && !x.annotations?.readOnlyHint);
  assert.deepEqual(writers, [], "捷徑相關的工具都只能讀");
  assert.deepEqual(tools.filter((x) => /shortcut/.test(x.name)).map((x) => x.name), ["list_shortcuts"]);
  assert.deepEqual(shortcuts, before);
});

test("沒有 token 的本機程序不能使用夥伴 MCP", async (t) => {
  const mcp = await startBuddyMcp(deskTools(fakeDesk().desk));
  t.after(() => mcp.close());
  await assert.rejects(connect(mcp, "wrong-token"));
  const res = await fetch(mcp.url, { method: "POST", body: "{}" });
  assert.equal(res.status, 401);
});

test("動作失敗時，Claude Code 收到錯誤訊息，不會讓夥伴 MCP 停掉", async (t) => {
  const { desk } = fakeDesk();
  desk.openFile = async () => {
    throw new Error("找不到檔案 X.pptx");
  };
  const mcp = await startBuddyMcp(deskTools(desk));
  t.after(() => mcp.close());
  const client = await connect(mcp);
  t.after(() => client.close());

  const failed = await client.callTool({ name: "open_file", arguments: { path: "X.pptx" } });
  assert.equal(failed.isError, true);
  assert.match(text(failed), /找不到檔案/);
  const ok = await client.callTool({ name: "open_url", arguments: { url: "https://example.edu" } });
  assert.notEqual(ok.isError, true);
});

test("session/new 的夥伴 MCP 項目：http、名稱 vans、帶 token", async (t) => {
  const mcp = await startBuddyMcp([]);
  t.after(() => mcp.close());
  assert.deepEqual(mcp.entry(), {
    type: "http",
    name: "vans",
    url: mcp.url,
    headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
  });
  assert.match(mcp.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
});

test("組員停掉的訊號會到它的工具；還沒開始的工具不做；別的呼叫不受影響", async (t) => {
  const stops = { a: new AbortController(), b: new AbortController() };
  const seen: (boolean | undefined)[] = [];
  const tool = defineTool({ name: "work", description: "Fake work", run: (_args, { stopped }) => (seen.push(stopped?.aborted), "ok") });
  const mcp = await startBuddyMcp([tool], (id) => stops[id as "a" | "b"]?.signal);
  t.after(() => mcp.close());
  const client = await connect(mcp);
  t.after(() => client.close());
  const call = (id: string) => client.callTool({ name: "work", arguments: {}, _meta: { "claudecode/toolUseId": id } });
  stops.a.abort();
  assert.equal((await call("a")).isError, true);
  await call("b");
  await call("unknown");
  assert.deepEqual(seen, [false, undefined]);
});
