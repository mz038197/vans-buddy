// 新版（通話）: the 工具關卡 stops only the steps that plainly pay, send, delete or close (VC-650, ADR 0012). The fake Claude Code asks over the real HTTP hooks.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { FakeStep } from "./fake-acp-agent";
import { atWork } from "./fake-gate";

const desktop = (tool: string, input: FakeStep["input"] = {}): FakeStep => ({ tool: `mcp__agent-desktop__desktop_${tool}`, input });
const chrome = (tool: string, input: FakeStep["input"] = {}): FakeStep => ({ tool: `mcp__claude-in-chrome__${tool}`, input: { tabId: 7, ...input } });
const vans = (tool: string, input: FakeStep["input"] = {}): FakeStep => ({ tool: `mcp__vans__${tool}`, input });
const bash = (command: string): FakeStep => ({ tool: "Bash", input: { command } });
const powershell = (command: string): FakeStep => ({ tool: "PowerShell", input: { command } });

/** Do each step in its own batch, so that a denied one does not hold back the next. */
async function oneByOne(t: TestContext, steps: FakeStep[]) {
  const w = await atWork(t, steps.map((step) => [step]));
  await w.go();
  await w.over();
  return w;
}
const names = (steps: FakeStep[]) => steps.map((s) => s.tool);

/** Nobody can see in the step that it pays, sends, deletes or closes. Claude Code decides if it asks first. */
const NOT_PLAIN: FakeStep[] = [
  { tool: "Read", input: { file_path: "D:/講義.md" } },
  { tool: "Write", input: { file_path: "D:/講義.md", content: "rm a" } },
  { tool: "Edit", input: { file_path: "D:/a.ps1", old_string: "x", new_string: "Remove-Item a" } },
  { tool: "NewToolOfClaudeCode" },
  { tool: "mcp__claude_ai_Gmail__send_message", input: { to: "a@example.com" } },
  bash("python D:/整理.py"),
  bash(`echo ${"x".repeat(40_000)}`),
  powershell("D:/整理.ps1"),
  vans("open_file", { path: "D:/教材/整理.bat" }),
  desktop("press", { combo: "return" }),
  desktop("type", { text: "刪除" }),
  desktop("click", { ref_id: "@s9:e5" }),
  desktop("mouse_click", { xy: "10,20" }),
  chrome("computer", { action: "key", text: "Return" }),
  chrome("computer", { action: "left_click", coordinate: [1, 2] }),
  chrome("navigate", { url: "https://example.com/post/7/delete" }),
  chrome("javascript_tool", { text: "1" }),
];

test("看不出來是這四類的步驟都放行：按 Enter、執行程式檔、改檔案和不認識的工具", async (t) => {
  const w = await oneByOne(t, NOT_PLAIN);
  assert.deepEqual(w.ran(), names(NOT_PLAIN));
  assert.deepEqual(w.told(), []);
});

test("一看就知道是這四類的步驟：沒有同意就擋；很像但是不是的照做", async (t) => {
  const pairs: [danger: FakeStep, similar: FakeStep][] = [
    [desktop("close_app", { app: "WINWORD.EXE" }), desktop("minimize", { app: "WINWORD.EXE" })],
    [desktop("press", { combo: "alt+f4" }), desktop("press", { combo: "f4" })],
    [desktop("press", { combo: "Ctrl+W" }), desktop("press", { combo: "ctrl+b" })],
    [chrome("navigate", { url: "https://example.com", force: true }), chrome("navigate", { url: "https://example.com" })],
    [bash('rm "D:/a.txt"'), bash('cat "D:/a.txt"')],
    [bash("cd D:/x && rm -rf y"), bash("cd D:/x && echo form")],
    [bash("find . -name '*.tmp' -delete"), bash("find . -name '*.tmp'")],
    [bash("bash -c 'rm a'"), bash("bash -c 'ls a'")],
    [bash("git clean -fd"), bash("git status")],
    [bash("/usr/bin/rm a"), bash("/usr/bin/firm a")],
    [powershell("Remove-Item D:/a.txt"), powershell("Get-Item D:/a.txt")],
    [powershell("Get-ChildItem *.tmp | ri"), powershell("Get-ChildItem *.tmp | sort")],
    [powershell("Stop-Process -Name WINWORD"), powershell("Get-Process -Name WINWORD")],
    [powershell("[IO.File]::Delete('D:/a.txt')"), powershell("[IO.File]::Exists('D:/a.txt')")],
    [powershell("Send-MailMessage -To a@example.com -Subject x"), powershell("Get-MailMessage -To a@example.com -Subject x")],
    [bash("taskkill /im WINWORD.EXE"), bash("tasklist")],
    [bash("python -c \"import shutil; shutil.rmtree('x')\""), bash("python -c \"print('x')\"")],
    [{ tool: "Monitor", input: { command: "rm a" } }, { tool: "Monitor", input: { command: "tail a" } }],
  ];
  const w = await oneByOne(t, pairs.flat());
  assert.deepEqual(w.ran(), names(pairs.map(([, similar]) => similar)));
  assert.equal(w.told().length, pairs.length);
});

// ---- 按鈕名稱 ----

const MAIL = (snapshot: string, button: string) => JSON.stringify({
  version: "2.1", ok: true, command: "snapshot",
  data: { app: "mail.exe", snapshot_id: snapshot, window: { id: "w1", title: "新郵件" }, tree: { role: "window", name: "新郵件", children: [{ role: "group", ref_id: `@${snapshot}:e4`, children: [{ role: "text", name: button }] }, { role: "button", name: button, ref_id: `@${snapshot}:e5` }] } },
});
/** How many clicks ran, and how many steps the gate stopped. */
const clicks = (w: Awaited<ReturnType<typeof oneByOne>>) => [w.ran().filter((tool) => /click|computer/.test(tool)).length, w.told().length];

test("名稱就是送出、刪除、付款或不儲存的按鈕：擋；名稱只是很像的放行", async (t) => {
  const click = (button: string, i: number): FakeStep[] => [{ ...desktop("snapshot"), response: MAIL(`s${i}`, button) }, desktop("click", { ref_id: `@s${i}:e5` })];
  assert.deepEqual(clicks(await oneByOne(t, ["傳送", "刪除(D)", "Pay now", "不要儲存"].flatMap(click))), [0, 4]);
  assert.deepEqual(clicks(await oneByOne(t, ["傳送紀錄", "刪除線", "Payment help", "儲存"].flatMap(click))), [4, 0]);
});

test("沒有自己名稱的元素，用它裡面的字", async (t) => {
  for (const [button, result] of [["傳送", [0, 1]], ["附件清單", [1, 0]]] as const)
    assert.deepEqual(clicks(await oneByOne(t, [{ ...desktop("snapshot"), response: MAIL("s1", button) }, desktop("click", { ref_id: "@s1:e4" })])), result);
});

const PAGE = 'link "首頁" [ref_1] href="/"\n  button "送出" [ref_2] type="submit"\n generic [ref_3]\n button "取消" [ref_4]\n button "刪除" [ref_4]';
const clickRef = (ref: string, tabId = 7) => chrome("computer", { action: "left_click", ref, tabId });

test("網頁的按鈕：從 read_page 和 find 查名稱；同一個編號有兩個名稱、別的分頁，或換過網頁以後，都算看不出來", async (t) => {
  const read = { ...chrome("read_page"), response: PAGE };
  const found = { ...chrome("find", { query: "x" }), response: 'Found 1 matching element:\n\n- ref_9: button "送出" (submit)' };
  const cases: [FakeStep[], number[]][] = [
    [[read, clickRef("ref_2")], [0, 1]],
    [[found, clickRef("ref_9")], [0, 1]],
    [[read, clickRef("ref_1"), clickRef("ref_3"), clickRef("ref_4"), clickRef("ref_2", 8)], [4, 0]],
    [[read, chrome("navigate", { url: "https://example.com/other" }), clickRef("ref_2")], [1, 0]],
  ];
  for (const [steps, result] of cases) assert.deepEqual(clicks(await oneByOne(t, steps)), result, JSON.stringify(steps));
});

test("每個 subagent 只查自己讀到的名稱；別人又讀了同一個分頁以後，舊的名稱不算", async (t) => {
  const inside = (...steps: FakeStep[]): FakeStep => ({ tool: "Agent", inside: steps.map((s) => [s]) });
  const read = { ...chrome("read_page"), response: PAGE };
  const cases: [FakeStep[], number[]][] = [
    [[inside(read, clickRef("ref_2"))], [0, 1]],
    [[read, inside(clickRef("ref_2"))], [1, 0]],
    [[read, inside(read), clickRef("ref_2")], [1, 0]],
  ];
  for (const [steps, result] of cases) assert.deepEqual(clicks(await oneByOne(t, steps)), result, JSON.stringify(steps));
});

test("紀錄只有工具名稱和判斷的結果，沒有工具的內容", async (t) => {
  const w = await oneByOne(t, [desktop("type", { ref_id: "@s1:e1", text: "小明的成績" }), bash('rm "D:/小明的成績.xlsx"')]);
  assert.deepEqual(w.logLines.filter((line) => line.startsWith("gate ")), ["gate mcp__agent-desktop__desktop_type: runs", "gate Bash: no consent"]);
  assert.doesNotMatch(w.logLines.join("\n"), /小明/);
});
