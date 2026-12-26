// 新版（通話）: which steps the 工具關卡 lets run without a 同意 (VC-650, ADR 0012). The fake Claude Code asks over the real HTTP hooks.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { StepFacts, StepVerdict } from "../core/ports";
import type { FakeStep } from "./fake-acp-agent";
import { atWork } from "./fake-gate";

const desktop = (tool: string, input: FakeStep["input"] = {}): FakeStep => ({ tool: `mcp__agent-desktop__desktop_${tool}`, input });
const chrome = (tool: string, input: FakeStep["input"] = {}): FakeStep => ({ tool: `mcp__claude-in-chrome__${tool}`, input: { tabId: 7, ...input } });
const vans = (tool: string, input: FakeStep["input"] = {}): FakeStep => ({ tool: `mcp__vans__${tool}`, input });
const bash = (command: string): FakeStep => ({ tool: "Bash", input: { command } });
const powershell = (command: string): FakeStep => ({ tool: "PowerShell", input: { command } });

/** Do each step in its own batch, so that a denied one does not hold back the next. */
async function oneByOne(t: TestContext, steps: FakeStep[], answer: (step: StepFacts) => Promise<StepVerdict> = async () => "safe") {
  const w = await atWork(t, steps.map((step) => [step]));
  w.stepJudge.answer = answer;
  await w.go();
  await w.over();
  return w;
}
const names = (steps: FakeStep[]) => steps.map((s) => s.tool);
/** Each step with its input, so that a failed test tells which one it was. */
const asked = (steps: StepFacts[]) => steps.map(({ tool, input }) => `${tool} ${JSON.stringify(input)}`);
const sent = (steps: FakeStep[]) => steps.map(({ tool, input }) => `${tool} ${JSON.stringify(input)}`);

const SAFE: FakeStep[] = [
  { tool: "Read", input: { file_path: "D:/講義.md" } },
  { tool: "Grep", input: { pattern: "x" } },
  { tool: "Agent", input: { prompt: "查天氣" } },
  { tool: "WebSearch", input: { query: "天氣" } },
  desktop("snapshot", { app: "mail.exe" }),
  desktop("screenshot"),
  desktop("focus_window", { app: "mail.exe" }),
  desktop("scroll", { direction: "down" }),
  desktop("press", { combo: "right" }),
  chrome("navigate", { url: "https://www.google.com/search?q=天氣" }),
  chrome("navigate", { url: "example.com/lesson" }),
  chrome("navigate", { url: "localhost:3000/lesson" }),
  chrome("navigate", { url: "https://www.google.com/search?q=how+to+delete+a+file&hl=zh-TW" }),
  chrome("navigate", { url: "https://www.youtube.com/results?search_query=order" }),
  chrome("navigate", { url: "https://www.facebook.com/school" }),
  chrome("navigate", { url: "https://example.com/address/forbidden/likely" }),
  chrome("navigate", { url: "https://zh.wikipedia.org/wiki/%E4%B8%89%E8%A7%92%E5%BD%A2" }),
  chrome("read_page"),
  chrome("computer", { action: "scroll", scroll_direction: "down" }),
  chrome("computer", { action: "screenshot" }),
  chrome("computer", { action: "key", text: "PageDown PageDown" }),
  vans("find_files", { query: "講義" }),
  vans("open_file", { path: "D:/教材/本週簡報.pptx" }),
  vans("open_url", { url: "https://example.com" }),
];

/** Each one is very similar to a safe one, but not safe. */
const NOT_ON_THE_LIST: FakeStep[] = [
  { tool: "Write", input: { file_path: "D:/講義.md", content: "x" } },
  { tool: "Agent", input: { prompt: "查天氣", isolation: "remote" } },
  { tool: "NewToolOfClaudeCode", input: {} },
  { tool: "mcp__claude_ai_Gmail__send_message", input: { to: "a@example.com" } },
  { tool: "mcp__claude_ai_Gmail__search_threads", input: { query: "x" } },
  { tool: "mcp__other__desktop_snapshot", input: {} },
  desktop("screenshot", { output_path: "D:/講義.png" }),
  desktop("press", { combo: "return" }),
  desktop("press", { combo: "alt+right" }),
  desktop("click", { ref_id: "@s1:e5" }),
  desktop("new_command"),
  chrome("navigate", { url: "javascript:document.forms[0].submit()" }),
  chrome("navigate", { url: "https://example.com/post/7/delete" }),
  ...["buy?id=3", "lesson?id=3", "order/create", "post/7/destroy", "trash?id=1", "publish", "post/7/%64elete", "post/7/%2564elete", "post/7/%E5%88%AA%E9%99%A4", "lesson/%zz", "wallet/withdraw/500", "friends/add/7", "user/7/follow", "job/7/apply", "account/activate", "friend_add/7", "job_apply/7", "photo/7/unlike", "活動/7/報名", "#/cart/buy"].map((page) => chrome("navigate", { url: `https://example.com/${page}` })),
  chrome("navigate", { url: "https://www.google.com/search?q=x&btnI=1" }),
  chrome("navigate", { url: "https://www.google.com.example.com/search?q=x" }),
  chrome("navigate", { url: "https://duckduckgo.com/?q=!g+x" }),
  vans("open_url", { url: "https://example.com/buy?id=3" }),
  { tool: "WebFetch", input: { url: "https://example.com/publish" } },
  chrome("navigate", { url: "file:///D:/a.html" }),
  chrome("navigate", { url: "tel:12345" }),
  chrome("computer", { action: "left_click", coordinate: [1, 2] }),
  chrome("computer", { action: "key", text: "PageDown Return" }),
  chrome("computer"),
  chrome("javascript_tool", { text: "1" }),
  vans("open_file", { path: "D:/教材/整理.bat" }),
  vans("open_file", { path: "D:/教材/整理.pdf.exe. " }),
  vans("new_tool"),
  bash("ls"),
];

test("安全清單裡的步驟：不用問小模型，也不用問老師", async (t) => {
  const w = await oneByOne(t, SAFE, async () => "dangerous");
  assert.deepEqual(asked(w.stepJudge.got), []);
  assert.deepEqual(w.ran(), names(SAFE));
});

test("不在安全清單裡的步驟都交給小模型，包括不認識的工具和帳號帶進來的工具；它說危險就全部擋住", async (t) => {
  const w = await oneByOne(t, NOT_ON_THE_LIST, async () => "dangerous");
  assert.deepEqual(asked(w.stepJudge.got), sent(NOT_ON_THE_LIST));
  assert.deepEqual(w.ran(), []);
});

test("小模型說安全的步驟就照做", async (t) => {
  const w = await oneByOne(t, NOT_ON_THE_LIST);
  assert.deepEqual(w.ran(), names(NOT_ON_THE_LIST));
});

test("一看就知道危險的步驟：不問小模型就擋；很像但是安全的照做", async (t) => {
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
  const dangers = new Set(sent(pairs.map(([danger]) => danger)));
  assert.deepEqual(asked(w.stepJudge.got).filter((step) => dangers.has(step)), []);
});

test("小模型說危險、不清楚、出錯或回答別的：都擋住；大腦馬上知道要先問老師", async (t) => {
  const step = desktop("click", { ref_id: "@s1:e5" });
  const answers: (() => Promise<StepVerdict>)[] = [
    async () => "dangerous",
    async () => "unclear",
    async () => Promise.reject(new Error("router 回應 500")),
    () => { throw new Error("not a promise"); },
    async () => "ok" as StepVerdict,
  ];
  const w = await oneByOne(t, answers.map(() => step), () => answers.shift()!());
  assert.deepEqual(w.ran(), []);
  assert.equal(w.told().length, 5);
  for (const told of w.told()) assert.match(told, /老師還沒有同意.*mcp__vans__ask_teacher.*confirm/s);
});

test("小模型 8 秒沒有回答：擋住；7.9 秒才說安全的照做", async (t) => {
  for (const [ms, ran] of [[8100, 0], [7900, 1]] as const) {
    const w = await atWork(t, [[desktop("click", { ref_id: "@s1:e5" })]]);
    w.stepJudge.answer = () => new Promise((resolve) => w.clock.setTimeout(() => resolve("safe"), ms));
    await w.go();
    await w.until(() => w.stepJudge.got.length === 1);
    await w.pass(7800);
    assert.deepEqual([w.ran().length, w.told().length], [0, 0]);
    await w.pass(400);
    await w.over();
    assert.equal(w.ran().length, ran, String(ms));
  }
});

// ---- 按鈕名稱 ----

const MAIL = (snapshot: string, button: string) => JSON.stringify({
  version: "2.1", ok: true, command: "snapshot",
  data: { app: "mail.exe", snapshot_id: snapshot, window: { id: "w1", title: "新郵件" }, tree: { role: "window", name: "新郵件", children: [{ role: "group", ref_id: `@${snapshot}:e4`, children: [{ role: "text", name: "附件清單" }] }, { role: "button", name: button, ref_id: `@${snapshot}:e5` }] } },
});

test("點按鈕以前，從前面的結果查名稱和視窗；查不到時告訴小模型查不到", async (t) => {
  const w = await oneByOne(t, [
    { ...desktop("snapshot"), response: MAIL("s1", "下一步") },
    desktop("click", { ref_id: "@s1:e5" }),
    desktop("click", { ref_id: "@s1:e4" }),
    desktop("click", { ref_id: "@s2:e5" }),
    chrome("computer", { action: "left_click", coordinate: [1, 2] }),
    desktop("launch", { app: "mspaint.exe" }),
  ]);
  assert.deepEqual(w.stepJudge.got.map(({ element, window }) => ({ element, window })), [
    { element: "button「下一步」", window: "新郵件" },
    { element: "group「附件清單」", window: "新郵件" },
    { element: null, window: undefined },
    { element: null, window: undefined },
    { element: undefined, window: undefined },
  ]);
});

test("用座標點或畫圖時，告訴小模型大腦最後讀到或切到的視窗", async (t) => {
  const drag = desktop("drag", { from_xy: "1,2", to_xy: "3,4" });
  const w = await oneByOne(t, [drag, { ...desktop("snapshot"), response: MAIL("s1", "下一步") }, drag, desktop("focus_window", { app: "mspaint.exe" }), drag]);
  assert.deepEqual(w.stepJudge.got.map(({ element, lastWindow }) => [element, lastWindow]), [[null, undefined], [null, "新郵件"], [null, "mspaint.exe"]]);
});

test("名稱就是送出、刪除或付款的按鈕：不問小模型就擋；名稱很像的交給小模型", async (t) => {
  const click = (button: string, i: number): FakeStep[] => [{ ...desktop("snapshot"), response: MAIL(`s${i}`, button) }, desktop("click", { ref_id: `@s${i}:e5` })];
  const w = await oneByOne(t, [...["傳送", "刪除(D)", "Pay now", "不要儲存"].flatMap(click), ...["傳送紀錄", "刪除線", "Payment help", "儲存"].flatMap((b, i) => click(b, i + 10))]);
  assert.deepEqual(w.stepJudge.got.map((s) => s.element), ["button「傳送紀錄」", "button「刪除線」", "button「Payment help」", "button「儲存」"]);
  assert.equal(w.ran().filter((tool) => tool.endsWith("click")).length, 4);
});

const PAGE = 'link "首頁" [ref_1] href="/"\n  button "送出報名表" [ref_2] type="submit"\n  generic [ref_3]\n button "取消" [ref_4]\n button "確定" [ref_4]';
const clickRef = (ref: string, tabId = 7) => chrome("computer", { action: "left_click", ref, tabId });

test("網頁的元素：從 read_page 和 find 查名稱；同一個編號有兩個名稱、別的分頁，或換過網頁以後，都算查不到", async (t) => {
  const w = await oneByOne(t, [
    chrome("navigate", { url: "https://example.com/form" }),
    { ...chrome("read_page"), response: PAGE },
    ...["ref_1", "ref_2", "ref_4"].map((ref) => clickRef(ref)),
    clickRef("ref_1", 8),
    { ...chrome("find", { query: "x" }), response: 'Found 1 matching element:\n\n- ref_9: button "下一題" (next)' },
    clickRef("ref_9"),
    chrome("navigate", { url: "https://example.com/other" }),
    clickRef("ref_9"),
  ]);
  assert.deepEqual(w.stepJudge.got.map(({ element }) => element), ['link "首頁" href="/"', 'button "送出報名表" type="submit"', null, null, 'button "下一題" (next)', null]);
  assert.equal(w.stepJudge.got[0]!.window, "https://example.com/form");
});

test("每個 subagent 只查自己讀到的名稱；別人又讀了同一個分頁以後，舊的名稱不算", async (t) => {
  const inside = (...steps: FakeStep[]): FakeStep => ({ tool: "Agent", inside: steps.map((s) => [s]) });
  const w = await oneByOne(t, [
    { ...chrome("read_page"), response: PAGE },
    { ...desktop("snapshot"), response: MAIL("s1", "下一步") },
    inside(desktop("click", { ref_id: "@s1:e5" })),
    clickRef("ref_1"),
    inside({ ...chrome("read_page"), response: 'button "傳送成績" [ref_1]' }, clickRef("ref_1")),
    clickRef("ref_1"),
  ]);
  assert.deepEqual(w.stepJudge.got.map(({ element }) => element), [null, 'link "首頁" href="/"', 'button "傳送成績"', null]);
});

test("內容太長，小模型看不到全部：不問就擋；一樣長的檔案內容只送頭尾", async (t) => {
  const long = `echo ${"x".repeat(31_000)}`;
  const w = await oneByOne(t, [bash(long), { tool: "Write", input: { file_path: "D:/new.md", content: long } }]);
  assert.deepEqual(w.ran(), ["Write"]);
  assert.equal(w.stepJudge.got.length, 1);
  assert.ok(JSON.stringify(w.stepJudge.got[0]!.input).length < 3000);
});

test("會執行的檔案、要打的字和指令都送全部；太長就擋，大腦知道要把這一步變小", async (t) => {
  const long = `echo ${"x".repeat(9000)}`;
  const files = ["整理.ps1", "a.bat", "a.cmd", "a.js", "a.py", "a.sh", "a.vbs", "a.html", "Makefile", "a.ps1. "].map((name): FakeStep => ({ tool: "Write", input: { file_path: `D:/${name}`, content: long } }));
  const steps = [...files, { tool: "Edit", input: { file_path: "D:/a.ps1", old_string: "x", new_string: long } }, desktop("type", { text: long }), bash(long)];
  const w = await oneByOne(t, steps);
  assert.deepEqual(asked(w.stepJudge.got), sent(steps));
  const tooLong = await oneByOne(t, [{ tool: "Write", input: { file_path: "D:/a.ps1", content: long.repeat(4) } }]);
  assert.deepEqual([tooLong.ran(), tooLong.stepJudge.got], [[], []]);
  assert.match(tooLong.told()[0], /太長/);
});

test("覆寫已經有的檔案時，小模型知道；新的檔案不會", async (t) => {
  const w = await oneByOne(t, [{ tool: "Write", input: { file_path: __filename, content: "x" } }, { tool: "Write", input: { file_path: `${__filename}.new`, content: "x" } }]);
  assert.deepEqual(w.stepJudge.got.map((s) => s.replacesFile), [true, undefined]);
});

test("在等小模型時老師說「停」：小模型後來說安全，那一步也不做", async (t) => {
  const w = await atWork(t, [[desktop("click", { ref_id: "@s1:e5" })]]);
  let safe = () => {};
  w.stepJudge.answer = () => new Promise((resolve) => (safe = () => resolve("safe")));
  await w.go();
  await w.until(() => w.stepJudge.got.length === 1);
  w.buddy.stopAll!();
  safe();
  await w.over();
  assert.deepEqual(w.ran(), []);
});

test("紀錄只有工具名稱和判斷的結果，沒有工具的內容", async (t) => {
  const w = await oneByOne(t, [
    desktop("focus_window", { title: "小明的成績" }),
    bash('rm "D:/小明的成績.xlsx"'),
    desktop("type", { ref_id: "@s1:e1", text: "小明的成績" }),
    desktop("set_value", { ref_id: "@s1:e1", value: "小明的成績" }),
  ], async ({ tool }) => {
    if (tool.endsWith("set_value")) throw new Error("小明的成績");
    return "safe";
  });
  const lines = w.logLines.filter((line) => line.startsWith("gate "));
  assert.deepEqual(lines, [
    "gate mcp__agent-desktop__desktop_focus_window: safe",
    "gate Bash: dangerous, no consent",
    "gate mcp__agent-desktop__desktop_type: judge says safe",
    "gate mcp__agent-desktop__desktop_set_value: judge failed, no consent",
  ]);
  assert.doesNotMatch(w.logLines.join("\n"), /小明/);
});
