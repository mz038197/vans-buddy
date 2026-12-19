// VC-329 trial A. No window, key or PowerPoint: the helper runs with -DryRun or -CompileOnly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { judgePageTurns, launchPageTurns, runPageTurns, TYPING_TEXT, type PageTurnEvent } from "../trial/page-turns";

const SCRIPT = path.join(__dirname, "..", "..", "helpers", "trial-page-turn.ps1");
const typed = (text: string): PageTurnEvent => ({ event: "typed", base64: Buffer.from(text, "utf8").toString("base64") });
const turn = (n: number, key: string, from: number, to: number): PageTurnEvent => ({ event: "turn", n, key, from, to });
const judge = (...events: PageTurnEvent[]) => judgePageTurns([{ event: "ready" }, ...events], "NNP", "你好abc");
const GOOD = [turn(1, "N", 2, 3), turn(2, "N", 3, 4), turn(3, "P", 4, 3)];

test("每次都換對、沒有搶前景、沒有漏字時合格", () => {
  const r = judge(...GOOD, typed("你好abc"), { event: "done" });
  assert.equal(r.pass, true);
  assert.ok(r.lines.includes("換頁：3/3 次正確"));
});

test("換錯一頁、搶一次前景或漏一個字，都不合格，並寫出是哪裡", () => {
  const page = judge(turn(1, "N", 2, 3), turn(2, "N", 3, 3), turn(3, "P", 3, 2), typed("你好abc"), { event: "done" });
  assert.equal(page.pass, false);
  assert.ok(page.lines.includes("第 2 次錯：要下一頁，從第 3 頁到第 3 頁"));
  const stolen = judge(...GOOD, { event: "foreground", process: "POWERPNT" }, typed("你好abc"), { event: "done" });
  assert.equal(stolen.pass, false);
  assert.ok(stolen.lines.includes("前景視窗被搶走 1 次：POWERPNT"));
  const missing = judge(...GOOD, typed("你好ac"), { event: "done" });
  assert.equal(missing.pass, false);
});

test("中途停止或輔助程式提早結束時，沒有結論", () => {
  assert.equal(judge(GOOD[0], typed("你"), { event: "stopped", reason: "teacher" }).pass, null);
  assert.equal(judge(GOOD[0]).pass, null);
  assert.match(judge({ event: "stopped", reason: "powerpoint-open" }).open!, /PowerPoint 已經開著/);
});

test("輔助程式的 C# 可以編譯", () => {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-CompileOnly"], { encoding: "utf8", windowsHide: true });
  assert.equal(r.stdout.trim(), '{"event":"compiled"}', r.stderr);
});

test("試跑（假的放映）走完 20 次並合格", async () => {
  const events = await runPageTurns(launchPageTurns(SCRIPT, ["-DryRun"]));
  const r = judgePageTurns(events);
  assert.equal(r.pass, true, JSON.stringify(events));
  assert.ok(r.lines.includes("換頁：20/20 次正確"));
  assert.ok(r.lines.includes(`打字：${TYPING_TEXT.length} 個字全部正確`));
});

test("投影片的標題是自己的頁碼", async () => {
  const events = await runPageTurns(launchPageTurns(SCRIPT, ["-DryRun"]));
  const slides = events.find((e) => e.event === "slides");
  assert.ok(slides, JSON.stringify(events));
  assert.deepEqual(slides.titles.slice(0, 3), ["VC-329  1", "VC-329  2", "VC-329  3"]);
});

test("stdin 關掉時，試跑會停止，不會說做完", async () => {
  const proc = launchPageTurns(SCRIPT, ["-DryRun"]);
  proc.stdin.end();
  const events = await runPageTurns(proc);
  assert.deepEqual(events.at(-1), { event: "stopped", reason: "teacher" });
});
