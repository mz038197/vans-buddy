// VC-329 trial A. No window, key or PowerPoint: the helper runs with -DryRun or -CompileOnly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { firstDifference, judgePageTurns, launchPageTurns, OTHER_PLAN, PAGE_PLAN, RIGHT, runPageTurns, STAGE_TEXT, type PageTurnEvent, type Reason } from "../trial/page-turns";
import { goodPages, pagesWith, stopsWith } from "../trial/rehearsal";

const SCRIPT = path.join(__dirname, "..", "..", "helpers", "trial-page-turn.ps1");
const collect = (play: (seen: (e: PageTurnEvent) => void) => void) => {
  const all: PageTurnEvent[] = [];
  play((e) => all.push(e));
  return all;
};
const GOOD = collect(goodPages);

test("兩個螢幕都換對、沒有搶前景、沒有漏字時合格", () => {
  const r = judgePageTurns(GOOD, STAGE_TEXT);
  assert.equal(r.pass, true);
  for (const line of [...Object.values(RIGHT), "前景視窗被搶走 0 次", "第一次放映在主螢幕（1920x1080）", "第二次放映在另一個螢幕（2880x1800）"]) assert.ok(r.lines.includes(line), line);
});

test("換錯一頁、搶一次前景或漏一個字，都不合格，並寫出是哪裡", () => {
  const page = judgePageTurns(GOOD.map((e) => (e.event === "turn" && e.stage === "full" && e.n === 2 ? { ...e, from: 3, to: 3 } : e)), STAGE_TEXT);
  assert.equal(page.pass, false);
  assert.ok(page.lines.includes("第 2 次錯：要下一頁，從第 3 頁到第 3 頁"));
  const stolen = judgePageTurns([...GOOD, { event: "foreground", process: "POWERPNT" }], STAGE_TEXT);
  assert.equal(stolen.pass, false);
  assert.ok(stolen.lines.includes("前景視窗被搶走 1 次：POWERPNT"));
  assert.equal(judgePageTurns(GOOD, { ...STAGE_TEXT, other: "第0行" }).pass, false);
});

test("打字不對時，結果檔有收到的字和第幾個字不同", () => {
  const got = STAGE_TEXT.full.replace("，", "");
  const bad = judgePageTurns(GOOD, { ...STAGE_TEXT, full: got });
  assert.equal(bad.pass, false);
  assert.ok(bad.lines.some((l) => l.includes("第 19 個字不同：應該是「，」，收到「第」")), bad.lines.join("\n"));
  assert.ok(bad.lines.some((l) => l.endsWith(`收到 189 個字：${got}`)));
});

test("第一個不同的字：換字、漏字、多字都找得到；一樣時是 0", () => {
  assert.equal(firstDifference("你好，a", "你好，a"), 0);
  assert.equal(firstDifference("你好，a", "你好a，"), 3);
  assert.equal(firstDifference("你好", "你"), 2);
  assert.equal(firstDifference("你好", "你好嗎"), 3);
});

test("簡報者檢視畫面的設定和測試前不一樣時，結果檔會說", () => {
  const line = (now: number) => judgePageTurns([...GOOD, { event: "presenter", was: -1, now, registryWas: "1", registryNow: "1" }], STAGE_TEXT).lines.at(-1)!;
  assert.match(line(-1), /和測試前一樣/);
  assert.match(line(0), /不一樣，請檢查/);
});

test("只有一個螢幕時照樣合格；另一個螢幕沒做完時沒有結論，並說主螢幕做完了和原因", () => {
  const one = judgePageTurns(collect((seen) => pagesWith(seen, "one-display")), { full: STAGE_TEXT.full });
  assert.equal(one.pass, true);
  assert.ok(one.lines.includes("另一個螢幕：沒有做完。只有一個螢幕"));
  const other = judgePageTurns(collect((seen) => pagesWith(seen, "not-moved")), { full: STAGE_TEXT.full });
  assert.equal(other.pass, null);
  assert.match(other.open!, /主螢幕做完了。另一個螢幕沒有做完：投影片沒有移到另一個螢幕/);
});

test("投影片留在另一個螢幕時，不說主螢幕做完了，也不算合格", () => {
  const swapped = GOOD.map((e) => (e.event === "show-open" ? { ...e, main: !e.main } : e));
  const r = judgePageTurns(swapped, STAGE_TEXT);
  assert.equal(r.pass, null);
  assert.match(r.open!, /沒有移到主螢幕/);
  assert.ok(r.lines.includes("主螢幕換頁：6/6 次正確"));
  const skipped = collect((seen) => pagesWith(seen, "not-moved")).map((e) => (e.event === "show-open" ? { ...e, main: false } : e));
  assert.match(judgePageTurns(skipped, { full: STAGE_TEXT.full }).open!, /^另一個螢幕做完了。主螢幕沒有做完/);
});

test("PowerPoint 沒有關掉時，合格的結果也會請 Vans 關；停住時也會", () => {
  assert.match(judgePageTurns([...GOOD, { event: "still-open" }], STAGE_TEXT).todo!, /請自己關掉/);
  const late = judgePageTurns([{ event: "stopped", reason: "teacher", detail: "" }, { event: "stopped", reason: "stuck", detail: "" }], {});
  assert.match(late.todo!, /請自己關掉/);
  assert.equal(judgePageTurns(GOOD, STAGE_TEXT).todo, undefined);
});

test("每一種停下來都有自己的原因；PowerPoint 的錯誤訊息也寫出來", () => {
  const open = (reason: Reason) => judgePageTurns(collect(stopsWith(reason)), {}).open!;
  assert.match(open("no-show-window"), /找不到它的視窗/);
  assert.match(open("powerpoint-open"), /PowerPoint 還開著/);
  assert.match(open("stuck"), /一直沒有回應/);
  assert.match(judgePageTurns(GOOD.slice(0, 15), {}).open!, /原因不明/);
  const detail = judgePageTurns([{ event: "stopped", reason: "no-powerpoint", detail: "80040154 class not registered" }], {});
  assert.ok(detail.lines.includes("錯誤訊息：80040154 class not registered"));
});

test("輔助程式的 C# 可以編譯", () => {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-CompileOnly"], { encoding: "utf8", windowsHide: true });
  assert.equal(r.stdout.trim(), '{"event":"compiled"}', r.stderr);
});

/** Run the real helper with the fake slide show. It answers the click and each stage, as the trial window does. */
async function dryRun(...extra: string[]): Promise<PageTurnEvent[]> {
  const proc = launchPageTurns(SCRIPT, ["-DryRun", ...extra]);
  return runPageTurns(proc, (e) => {
    if (e.event === "focus-needed") proc.stdin.write("click\n");
    if (e.event === "stage" || e.event === "stage-end") proc.stdin.write("go\n");
  });
}

test("試跑：PowerPoint 沒有給視窗的編號，還是找得到投影片，主螢幕 20 次、另一個螢幕 6 次", async (t) => {
  const events = await dryRun();
  const r = judgePageTurns(events, STAGE_TEXT);
  assert.equal(r.pass, true, JSON.stringify(events));
  assert.ok(r.lines.includes(RIGHT.full));
  assert.equal(events.filter((e) => e.event === "turn" && e.stage === "full").length, PAGE_PLAN.length);
  assert.deepEqual(events.find((e) => e.event === "slides")!.titles.slice(0, 3), ["第 1 頁", "第 2 頁", "第 3 頁"]);
  const [first, second] = events.filter((e) => e.event === "show-open");
  assert.equal(first.main, true);
  if (!second) return t.skip("這台電腦只有一個螢幕");
  assert.equal(second.main, false);
  assert.equal(events.filter((e) => e.event === "turn" && e.stage === "other").length, OTHER_PLAN.length);
});

test("試跑：真的環境少了東西時，說出準確的原因，而且不做下一步", async () => {
  const [noWindow, ended, stuck, one, late, notMain, covered, early, slow] = await Promise.all([
    dryRun("-FakeCase", "no-window"),
    dryRun("-FakeCase", "show-ends"),
    dryRun("-FakeCase", "stuck"),
    dryRun("-FakeCase", "one-display"),
    dryRun("-FakeCase", "late"),
    dryRun("-FakeCase", "not-main", "-FakeDisplay", "1"),
    dryRun("-FakeCase", "covered"),
    dryRun("-FakeCase", "ends-early"),
    dryRun("-LimitSeconds", "3"),
  ]);
  const last = (events: PageTurnEvent[]) => events.filter((e) => e.event === "stopped").map((e) => e.reason);
  assert.deepEqual(last(noWindow), ["no-show-window"]);
  assert.equal(noWindow.some((e) => e.event === "show-open" || e.event === "turn"), false);
  assert.deepEqual(last(ended), ["show-ended"]);
  assert.match(judgePageTurns(stuck, STAGE_TEXT).why!, /有 26 次沒有換到對的頁/);
  assert.equal(judgePageTurns(one, STAGE_TEXT).pass, true);
  assert.match(judgePageTurns(late, STAGE_TEXT).open!, /剩下的時間不夠/);
  assert.match(judgePageTurns(covered, STAGE_TEXT).why!, /別的視窗跳到前面/);
  // With one display, display 1 is the main display.
  const opens = notMain.filter((e) => e.event === "show-open");
  if (!opens[0].main) assert.match(judgePageTurns(notMain, STAGE_TEXT).open!, /沒有移到主螢幕/);
  assert.deepEqual(last(early), ["show-ended"]);
  assert.deepEqual(last(slow), ["too-long"]);
});

test("stdin 關掉時，試跑會停止，不會說做完", async () => {
  const proc = launchPageTurns(SCRIPT, ["-DryRun"]);
  proc.stdin.end();
  const events = await runPageTurns(proc);
  assert.deepEqual(events.at(-1), { event: "stopped", reason: "teacher", detail: "" });
});
