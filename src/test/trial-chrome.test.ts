// VC-329 trial B, with the real test pages and a fake Claude Code. No Chrome and no real Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { AcpSessions } from "../trial/acp-pair";
import { findChromeProblem, judgeChromeRounds, runChromeRounds, TestSite } from "../trial/chrome-sessions";
import { quote } from "../trial/result";

async function play(mode: string, opts: { limitMs?: number; stopAfter?: number; error?: string } = {}) {
  const sessions = new AcpSessions({
    command: process.execPath,
    args: [path.join(__dirname, "..", "trial", "fake-acp.js")],
    env: { ...process.env, TRIAL_FAKE: mode, TRIAL_FAKE_ERROR: opts.error ?? "" },
    cwd: tmpdir(),
    claudeOptions: {},
  });
  const site = new TestSite();
  let rounds = 0;
  try {
    await site.start();
    await sessions.start();
    const runs = await runChromeRounds(sessions, site, () => void rounds++, () => rounds >= (opts.stopAfter ?? Infinity), opts.limitMs);
    return { runs, result: judgeChromeRounds(runs, site.events) };
  } finally {
    sessions.close();
    site.close();
  }
}

test("5 輪都用自己的分頁登記時合格；兩個 session 真的同時做；其他工具錯誤只列出來", async () => {
  const { runs, result } = await play("ok");
  assert.equal(result.pass, true, result.lines.join("\n"));
  assert.equal(runs.length, 10);
  assert.ok(runs.every((r) => r.reply.endsWith("同時 2")));
  assert.ok(result.lines.includes("其他工具錯誤（不影響合格，請看一下）：10 次"));
  assert.ok(result.lines.includes("第 1 輪 甲：find：Element not found"));
});

test("兩個 session 用到同一個分頁時不合格", async () => {
  const { result } = await play("shared-tab");
  assert.equal(result.pass, false);
  assert.ok(result.lines.includes("第 1 輪 乙：和另一個 session 用了同一個分頁"));
});

test("暗號打到另一個 session 的頁面時不合格", async () => {
  const { result } = await play("swap");
  assert.equal(result.pass, false);
  assert.ok(result.lines.includes("第 1 輪 甲：頁面收到不是它的暗號"));
});

test("同一個 session 換到別的分頁時不合格", () => {
  const run = (round: number) => ({ session: "甲" as const, round, word: "w", code: "c", reply: "c", disconnects: [], toolErrors: [], chromeAnswers: 1 });
  const at = (round: number, tab: string) => ({ session: "甲" as const, round, tab, kind: "submit" as const, word: "w" });
  const r = judgeChromeRounds([run(1), run(2)], [at(1, "x"), at(2, "y")]);
  assert.ok(r.lines.includes("第 2 輪 甲：沒有用自己原來的分頁"));
});

// The texts come from Claude Code (claude.exe of claude-agent-sdk).
for (const error of [
  "Browser extension is not connected. Please ensure ...",
  'The "navigate" tool call failed because the Chrome extension disconnected mid-operation.',
  'The "navigate" tool call was displaced by a newer call on the same browser connection.',
  "Multiple Chrome browsers are connected to this account and none has been selected for this session.",
  "2 Chrome browsers are connected to this account, 1 of them on this computer, and none has been selected for this session.",
  'The "navigate" tool call was sent, but the connection was lost before its result came back.',
  'The "navigate" tool call failed unexpectedly. This is usually transient',
  'The "navigate" tool call was never delivered to the Chrome extension.',
]) {
  test(`工具說連線出問題時不合格，就算後來完成了：${error}`, async () => {
    const { result } = await play("disconnect", { error });
    assert.equal(result.pass, false);
    assert.ok(result.lines.includes("斷線：5 次"));
    assert.ok(result.lines.includes("沒有完成：0 次"));
  });
}

test("狀態和內容分開送來，或送來兩次時，同一個工具只算一次", async () => {
  const { result } = await play("split");
  assert.ok(result.lines.includes("斷線：10 次"), result.lines.join("\n"));
  assert.ok(result.lines.some((l) => l.startsWith("第 1 輪 甲：navigate：Browser extension is not connected")));
});

test("開始前的檢查：沒有工具、用量用完和能用，各有自己的結果", async () => {
  const check = async (mode: string) => {
    const sessions = new AcpSessions({ command: process.execPath, args: [path.join(__dirname, "..", "trial", "fake-acp.js")], env: { ...process.env, TRIAL_FAKE: mode }, cwd: tmpdir(), claudeOptions: {} });
    const problem = await findChromeProblem(sessions);
    sessions.close();
    return problem;
  };
  assert.deepEqual(await Promise.all(["no-tools", "limit", "ok"].map(check)), ["extension", "limit", null]);
});

test("測試頁沒有給分頁編號時，說不能判斷，不說用錯分頁；Claude 的話寫進結果，別的網址拿掉", () => {
  const run = (session: "甲" | "乙", reply: string) => ({ session, round: 1, word: "w", code: "c", reply, disconnects: [], toolErrors: [], chromeAnswers: 1 });
  const at = (session: "甲" | "乙") => ({ session, round: 1, tab: "", kind: "submit" as const, word: "w" });
  const r = judgeChromeRounds([run("甲", "c"), run("乙", "c")], [at("甲"), at("乙")]);
  assert.ok(r.lines.includes("用錯分頁：0 次"));
  assert.ok(r.lines.some((l) => l.includes("沒有回報它在哪個分頁")));
  const said = judgeChromeRounds([run("甲", "打不開 https://school.example/class?id=3")], []);
  assert.ok(said.lines.includes("第 1 輪 甲：測試頁沒有收到暗號。Claude 說：「打不開 （網址）」"), said.lines.join("\n"));
});

test("頁面收到空白時，說沒有填進去，不說用錯分頁", () => {
  const run = (session: "甲" | "乙") => ({ session, round: 1, word: "w", code: "c", reply: "c", disconnects: [], toolErrors: [], chromeAnswers: 1 });
  const at = (session: "甲" | "乙", word: string) => ({ session, round: 1, tab: session, kind: "submit" as const, word });
  const r = judgeChromeRounds([run("甲"), run("乙")], [at("甲", ""), at("乙", "w")]);
  assert.ok(r.lines.includes("用錯分頁：0 次"), r.lines.join("\n"));
  assert.ok(r.lines.includes("沒有完成：1 次"));
  assert.ok(r.lines.some((l) => l.startsWith("第 1 輪 甲：沒有填進去，頁面收到空白。")));
  // An empty first try and then the right word is a good round.
  assert.ok(judgeChromeRounds([run("甲")], [at("甲", ""), at("甲", "w")]).lines.includes("沒有完成：0 次"));
});

test("給 Jira 的話：拿掉別的網址和路徑，留下測試頁的網址和最後的原因", () => {
  assert.equal(quote("開 http://127.0.0.1:5123/0/1 失敗"), "開 http://127.0.0.1:5123/0/1 失敗");
  assert.equal(quote(String.raw`At C:\Users\John Smith\my app\a.ps1:12 failed, see https://x.example/a`), "At （路徑）:12 failed, see （網址）");
  assert.match(quote(`我先打開測試頁。${"步驟，".repeat(80)}最後按鈕沒有反應`), /^我先.*….*最後按鈕沒有反應$/);
});

test("超過時間的那一輪會停掉，算沒有完成", async () => {
  const { result } = await play("hang", { limitMs: 60 });
  assert.equal(result.pass, false);
  assert.ok(result.lines.includes("第 5 輪 乙：超過時間"));
});

test("中途停止時沒有結論", async () => {
  const { result } = await play("ok", { stopAfter: 2 });
  assert.equal(result.pass, null);
  assert.ok(result.lines.includes("做完的輪數：1/5"));
});
