// The agent-desktop adapter (ticket #5), tested with a fake command runner. It never runs the real program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AgentDesktop, DESKTOP_DISALLOWED_TOOLS, type Runner } from "../main/agent-desktop";
import { SettingsStore } from "../main/settings";
import { ensureWorkspace } from "../main/workspace";

const EXE = "C:\\app\\agent-desktop-win32-x64.exe";
const HOME = "C:\\Users\\teacher\\.vansbuddy\\agent-desktop";
const ok = (command: string, data: unknown) => ({ code: 0, stdout: JSON.stringify({ version: "2.6", ok: true, command, data }) });

/** A fake agent-desktop CLI: records each call and answers like the real one. */
function fakeRunner(overrides: Partial<Record<string, () => { code: number | null; stdout: string }>> = {}) {
  const calls: string[][] = [];
  const run: Runner = async (exe, args) => {
    assert.equal(exe, EXE);
    calls.push(args);
    const key = args.slice(0, 2).join(" ");
    const override = overrides[key] ?? overrides[args[0]!];
    if (override) return override();
    if (args[0] === "status") return ok("status", { platform: "windows", version: "1.3.1" });
    if (key === "session start") return ok("session start", { session_id: "sess-42" });
    return ok(args[0]!, {});
  };
  return { calls, run };
}

test("準備好之後，Claude Code 的 session 帶有 agent-desktop 的 MCP server（同一個 agent-desktop session，可以用實體滑鼠和鍵盤）", async () => {
  const r = fakeRunner();
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true });
  await desktop.prepare();
  assert.deepEqual(desktop.mcpServers(), [{ name: "agent-desktop", command: EXE, args: ["mcp", "--headed", "--session", "sess-42"], env: [{ name: "AGENT_DESKTOP_HOME", value: HOME }] }]);
});

test("每個 agent-desktop 指令都用夥伴資料夾裡的狀態資料夾，和 MCP server 同一個", async () => {
  const r = fakeRunner();
  const homes: (string | undefined)[] = [];
  const run: Runner = (exe, args, env) => (homes.push(env.AGENT_DESKTOP_HOME), r.run(exe, args, env));
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run, overlay: () => true });
  await desktop.prepare();
  await desktop.command(["list-windows"]);
  await desktop.close();
  assert.deepEqual(homes, [HOME, HOME, HOME, HOME]);
});

test("cursor overlay 開啟時，agent-desktop session 用 --cursor 啟動；不留下追蹤檔", async () => {
  const r = fakeRunner();
  await new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true }).prepare();
  const start = r.calls.find((a) => a[0] === "session" && a[1] === "start")!;
  assert.ok(start.includes("--cursor"));
  assert.ok(start.includes("--no-trace"));
});

test("cursor overlay 關閉時，agent-desktop session 不帶 --cursor", async () => {
  const r = fakeRunner();
  await new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => false }).prepare();
  const start = r.calls.find((a) => a[0] === "session" && a[1] === "start")!;
  assert.ok(!start.includes("--cursor"));
});

test("設定裡切換 cursor overlay，馬上對目前的 session 生效", async () => {
  const r = fakeRunner();
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true });
  await desktop.prepare();
  await desktop.setOverlay(false);
  await desktop.setOverlay(true);
  assert.deepEqual(r.calls.slice(-2), [
    ["cursor-overlay", "disable", "--session", "sess-42"],
    ["cursor-overlay", "enable", "--session", "sess-42"],
  ]);
});

test("結束時關閉 agent-desktop session", async () => {
  const r = fakeRunner();
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true });
  await desktop.prepare();
  await desktop.close();
  assert.deepEqual(r.calls.at(-1), ["session", "end", "sess-42"]);
  assert.deepEqual(desktop.mcpServers(), []);
});

test("找不到 agent-desktop 程式：準備失敗並說明原因，session 不帶 MCP server", async () => {
  const desktop = new AgentDesktop({ exe: null, home: HOME, run: fakeRunner().run, overlay: () => true });
  await assert.rejects(desktop.prepare(), /找不到 agent-desktop/);
  assert.deepEqual(desktop.mcpServers(), []);
});

test("agent-desktop 無法執行：準備失敗並說明原因", async () => {
  const r = fakeRunner({ status: () => { throw new Error("spawn EACCES"); } });
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true });
  await assert.rejects(desktop.prepare(), /agent-desktop 無法啟動：spawn EACCES/);
  assert.deepEqual(desktop.mcpServers(), []);
});

test("agent-desktop 回報錯誤：準備失敗並帶出它的錯誤訊息", async () => {
  const r = fakeRunner({
    "session start": () => ({ code: 1, stdout: JSON.stringify({ ok: false, error: { code: "INTERNAL", message: "state root is read-only" } }) }),
  });
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true });
  await assert.rejects(desktop.prepare(), /state root is read-only/);
  assert.deepEqual(desktop.mcpServers(), []);
});

test("agent-desktop 沒有輸出結果：準備失敗並帶出結束代碼", async () => {
  const r = fakeRunner({ status: () => ({ code: 3, stdout: "" }) });
  await assert.rejects(new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true }).prepare(), /代碼 3/);
});

test("夥伴自己管理的工具（session、cursor overlay、sandbox、trace）不給 Claude Code 用", () => {
  for (const name of ["session_start", "session_end", "cursor_overlay_enable", "cursor_overlay_disable", "sandbox_exec", "trace_show"]) {
    assert.ok(DESKTOP_DISALLOWED_TOOLS.includes(`mcp__agent-desktop__desktop_${name}`), name);
  }
  for (const name of ["list_windows", "focus_window", "launch", "close_app", "snapshot", "click", "press", "screenshot", "mouse_click"]) {
    assert.ok(!DESKTOP_DISALLOWED_TOOLS.includes(`mcp__agent-desktop__desktop_${name}`), name);
  }
});

test("cursor overlay 預設開啟；關掉後存在設定 JSON，下次啟動沿用", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
  assert.equal(new SettingsStore(dir).load().cursorOverlay, true);
  new SettingsStore(dir).update({ cursorOverlay: false });
  assert.equal(JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")).cursorOverlay, false);
  assert.equal(new SettingsStore(dir).load().cursorOverlay, false);
});

test("CLAUDE.md 寫明工具使用順序與「大視窗先讀骨架」的規則", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-test-"));
  const rules = readFileSync(path.join(ensureWorkspace(dir), "CLAUDE.md"), "utf8");
  assert.match(rules, /專用工具.*UI 元素.*截圖與滑鼠/s);
  assert.match(rules, /骨架/);
  assert.match(rules, /skeleton/);
  assert.match(rules, /root/);
});

test("指令 port：跑一個 agent-desktop 指令，回傳它的 data；不需要先準備 session", async () => {
  const windows = [{ app_name: "chrome.exe", id: "w-7", title: "CNN - Google Chrome" }];
  const r = fakeRunner({ "list-windows": () => ok("list-windows", windows) });
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true });
  assert.deepEqual(await desktop.command(["list-windows", "--app", "chrome.exe"]), windows);
  assert.deepEqual(r.calls, [["list-windows", "--app", "chrome.exe"]]);
});

test("指令 port：agent-desktop 回報錯誤時，帶出它的錯誤訊息", async () => {
  const r = fakeRunner({
    find: () => ({ code: 1, stdout: JSON.stringify({ ok: false, error: { code: "WINDOW_NOT_FOUND", message: "No window with id w-9" } }) }),
  });
  const desktop = new AgentDesktop({ exe: EXE, home: HOME, run: r.run, overlay: () => true });
  await assert.rejects(desktop.command(["find", "--window-id", "w-9"]), /No window with id w-9/);
});

test("指令 port：找不到 agent-desktop 程式時，說明原因", async () => {
  const desktop = new AgentDesktop({ exe: null, home: HOME, run: fakeRunner().run, overlay: () => true });
  await assert.rejects(desktop.command(["list-windows"]), /找不到 agent-desktop/);
});
