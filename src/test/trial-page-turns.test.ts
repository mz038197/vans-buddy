// VC-329 trial A. No window, key or PowerPoint: the helper runs with -DryRun or -CompileOnly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { firstDifference, judgePageTurns, launchPageTurns, OTHER_PLAN, PAGE_PLAN, RIGHT, runPageTurns, STAGE_TEXT, type PageTurnEvent, type Stage, type Typed } from "../trial/page-turns";
import { goodPages, pagesWith } from "../trial/rehearsal";

const SCRIPT = path.join(__dirname, "..", "..", "helpers", "trial-page-turn.ps1");
const typed = (change: Partial<Record<Stage, string>> = {}): Record<Stage, Typed> => {
  const one = (stage: Stage) => ({ text: change[stage] ?? STAGE_TEXT[stage], compositions: [] });
  return { compare: one("compare"), full: one("full"), other: one("other") };
};
const events = (play: (seen: (e: PageTurnEvent) => void) => void) => {
  const all: PageTurnEvent[] = [];
  play((e) => all.push(e));
  return all;
};
const GOOD = events(goodPages);

test("兩個螢幕都換對、沒有搶前景、沒有漏字時合格", () => {
  const r = judgePageTurns(GOOD, typed());
  assert.equal(r.pass, true);
  for (const line of Object.values(RIGHT)) assert.ok(r.lines.some((l) => l.startsWith(line)), line);
  assert.ok(r.lines.includes("前景視窗被搶走 0 次"));
});

test("換錯一頁、搶一次前景或漏一個字，都不合格，並寫出是哪裡", () => {
  const page = judgePageTurns(GOOD.map((e) => (e.event === "turn" && e.stage === "full" && e.n === 2 ? { ...e, from: 3, to: 3 } : e)), typed());
  assert.equal(page.pass, false);
  assert.ok(page.lines.includes("第 2 次錯：要下一頁，從第 3 頁到第 3 頁"));
  const stolen = judgePageTurns([...GOOD, { event: "foreground", process: "POWERPNT" }], typed());
  assert.equal(stolen.pass, false);
  assert.ok(stolen.lines.includes("前景視窗被搶走 1 次：POWERPNT"));
  assert.equal(judgePageTurns(GOOD, typed({ other: "第0行" })).pass, false);
});

test("打字不對時，結果檔有收到的字和第幾個字不同；查輸入法用的字不算成績，但有寫輸入法留住什麼", () => {
  const got = STAGE_TEXT.full.replace("，", "");
  const bad = judgePageTurns(GOOD, typed({ full: got }));
  assert.equal(bad.pass, false);
  assert.ok(bad.lines.some((l) => l.includes("第 19 個字不同：應該是「，」，收到「第」")), bad.lines.join("\n"));
  assert.ok(bad.lines.some((l) => l.endsWith(`收到 189 個字：${got}`)));
  const probe = judgePageTurns(GOOD, { ...typed(), compare: { text: "第0行abc", compositions: ["，"] } });
  assert.equal(probe.pass, true);
  assert.ok(probe.lines.some((l) => l.startsWith("查輸入法用的打字") && l.includes("輸入法先留住 1 次：「，」")));
});

test("第一個不同的字：換字、漏字、多字都找得到；一樣時是 0", () => {
  assert.equal(firstDifference("你好，a", "你好，a"), 0);
  assert.equal(firstDifference("你好，a", "你好a，"), 3);
  assert.equal(firstDifference("你好", "你"), 2);
  assert.equal(firstDifference("你好", "你好嗎"), 3);
});

test("每一種方法都寫出送到哪裡、有沒有錯誤、頁碼和前景有沒有變；搶了前景的方法不能用", () => {
  const line = (change: object) =>
    judgePageTurns(GOOD.map((e) => (e.event === "try" && e.method === "com" ? { ...e, ...change } : e)), typed()).lines.find((l) => l.startsWith("方法「PowerPoint 自己的命令」"))!;
  assert.match(line({}), /可以用。送到 made-up。下一頁：第 2 頁到第 3 頁，沒有回報錯誤，前景沒有變；上一頁：第 3 頁到第 2 頁/);
  assert.match(line({ stolen: "POWERPNT" }), /不能用.*前景變成 POWERPNT/);
  // PowerPoint was busy, and the next try worked.
  assert.match(line({ error: "busy" }), /可以用.*回報錯誤：busy/);
});

test("簡報者檢視畫面的設定和測試前不一樣時，結果檔會說", () => {
  const line = (now: number) => judgePageTurns([...GOOD, { event: "presenter", was: -1, now, registryWas: "1", registryNow: "1" }], typed()).lines.at(-1)!;
  assert.match(line(-1), /和測試前一樣/);
  assert.match(line(0), /不一樣，請檢查/);
});

test("沒有一種方法可以用時是不合格；時間不夠、沒做另一個螢幕時沒有結論；只有一個螢幕時照樣可以合格", () => {
  const none = judgePageTurns(events((seen) => pagesWith([], seen)), { compare: typed().compare });
  assert.equal(none.pass, false);
  assert.match(none.why!, /每一種換頁的方法都沒有用/);
  const time = judgePageTurns(events((seen) => pagesWith(["com"], seen, "time")), typed());
  assert.equal(time.pass, null);
  assert.match(time.open!, /時間不夠/);
  assert.equal(judgePageTurns(events((seen) => pagesWith(["com"], seen, "one-display")), typed()).pass, true);
});

test("中途停止或輔助程式提早結束時，沒有結論", () => {
  assert.equal(judgePageTurns([...GOOD.slice(0, 15), { event: "stopped", reason: "teacher" }], {}).pass, null);
  assert.equal(judgePageTurns(GOOD.slice(0, 15), {}).pass, null);
  assert.match(judgePageTurns([{ event: "stopped", reason: "powerpoint-open" }], {}).open!, /PowerPoint 還開著/);
});

test("輔助程式的 C# 可以編譯", () => {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-CompileOnly"], { encoding: "utf8", windowsHide: true });
  assert.equal(r.stdout.trim(), '{"event":"compiled"}', r.stderr);
});

test("試跑（假的放映）：用第一個可以用的方法走完 20 次；沒有可以用的方法就停", async () => {
  const run = (works: string) => runPageTurns(launchPageTurns(SCRIPT, ["-DryRun", "-FakeWorks", works]));
  const [good, none] = await Promise.all([run("key-send,wheel"), run("none")]);
  assert.deepEqual(good.find((e) => e.event === "chosen"), { event: "chosen", method: "key-send" });
  assert.equal(good.filter((e) => e.event === "try").length, 8);
  const r = judgePageTurns(good, typed());
  assert.equal(r.pass, true, JSON.stringify(good));
  assert.ok(r.lines.includes(`換頁：${PAGE_PLAN.length}/20 次正確`));
  assert.deepEqual(none.at(-1), { event: "stopped", reason: "no-method" });
  assert.equal(none.some((e) => e.event === "turn"), false);
  const titles = good.find((e) => e.event === "slides")!.titles;
  assert.deepEqual(titles.slice(0, 3), ["第 1 頁", "第 2 頁", "第 3 頁"]);
});

test("有兩個螢幕時，假的投影片第二次在另一個螢幕；超過時間就不做", async (t) => {
  const run = async (extra: string[]) => {
    const proc = launchPageTurns(SCRIPT, ["-DryRun", "-FakeDisplay", "1", ...extra]);
    return runPageTurns(proc, (e) => {
      if (e.event === "focus-needed") proc.stdin.write("click\n");
      if (e.event === "stage" || e.event === "stage-end") proc.stdin.write("go\n");
    });
  };
  const [both, late] = await Promise.all([run([]), run(["-OtherBeforeSeconds", "0", "-FakeWorks", "none"])]);
  // Without COM, the first way that sends a message to the window inside the slide show must turn all pages.
  assert.deepEqual(late.find((e) => e.event === "chosen"), { event: "chosen", method: "key-post" });
  const full = late.filter((e) => e.event === "turn");
  assert.deepEqual([full.length, full.filter((e) => e.to === e.from + (e.key === "N" ? 1 : -1)).length], [20, 20]);
  const tries = late.filter((e) => e.event === "try");
  assert.ok(tries.filter((e) => e.method !== "com").every((e) => /^paneClassDC 0x/.test(e.target) && !e.error));
  assert.deepEqual(tries.filter((e) => e.key === "N" && e.to === e.from + 1).map((e) => e.method), ["key-post", "key-send"]);
  assert.deepEqual(late.find((e) => e.event === "other-skipped"), { event: "other-skipped", reason: "time" });
  if (both.some((e) => e.event === "other-skipped" && e.reason === "one-display")) return t.skip("這台電腦只有一個螢幕");
  const [first, second] = both.filter((e) => e.event === "show-open");
  assert.notDeepEqual(first, second);
  assert.equal(both.filter((e) => e.event === "turn" && e.stage === "other").length, OTHER_PLAN.length);
});

test("stdin 關掉時，試跑會停止，不會說做完", async () => {
  const proc = launchPageTurns(SCRIPT, ["-DryRun"]);
  proc.stdin.end();
  const events = await runPageTurns(proc);
  assert.deepEqual(events.at(-1), { event: "stopped", reason: "teacher" });
});
