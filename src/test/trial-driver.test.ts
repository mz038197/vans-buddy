// The places of trial A on displays with different scales, and the gate in front of a real run. Nothing is visible.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { displayOf, mostlyOn, toDesktop, toPage, type Area } from "../trial/geometry";
import { mayRunReal } from "../trial/driver";
import { launchPageTurns, runPageTurns } from "../trial/page-turns";
import { placeWindow } from "../trial/place";

// The computer of Vans: 2880x1800 at 200% below 1920x1080 at 100%. Real pixels.
const DISPLAYS: Area[] = [
  { x: -475, y: 1080, width: 2880, height: 1800 },
  { x: 0, y: 0, width: 1920, height: 1080 },
];
const HELPERS = path.join(__dirname, "..", "..", "helpers");

test("頁面上的按鈕換成桌面位置時，用那個螢幕的縮放比例，換回來是同一點", () => {
  const small = { x: 478, y: 187, width: 964, height: 681 };
  assert.deepEqual(toDesktop({ x: 78, y: 630 }, small, 1), { x: 556, y: 817 });
  const large = { x: 80, y: 1844, width: 1768, height: 926 };
  const at = toDesktop({ x: 78, y: 400 }, large, 2);
  assert.deepEqual(at, { x: 236, y: 2644 });
  assert.deepEqual(toPage(at, large, 2), { x: 78, y: 400 });
  assert.equal(displayOf({ ...at, width: 1, height: 1 }, DISPLAYS), 0);
});

test("視窗有一部分跑到螢幕外，就不算在那個螢幕裡", () => {
  assert.equal(displayOf({ x: 477, y: 156, width: 966, height: 713 }, DISPLAYS), 1);
  assert.equal(displayOf({ x: 78, y: 1784, width: 1778, height: 989 }, DISPLAYS), 0);
  assert.equal(displayOf({ x: 1000, y: 500, width: 966, height: 713 }, DISPLAYS), -1);
});

test("投影片比螢幕大一個像素時，還是算在那個螢幕", () => {
  assert.equal(mostlyOn({ x: -476, y: 1079, width: 2882, height: 1802 }, DISPLAYS), 0);
  assert.equal(mostlyOn({ x: -1, y: -1, width: 1922, height: 1082 }, DISPLAYS), 1);
  assert.equal(mostlyOn({ x: 9000, y: 0, width: 10, height: 10 }, DISPLAYS), -1);
});

test("兩個螢幕上，三種大小的視窗都整個放得進去", () => {
  // Scaled units, as Electron reports them.
  for (const work of [{ x: -238, y: 1080, width: 1441, height: 852 }, { x: 0, y: 0, width: 1920, height: 1032 }])
    for (const layout of ["full", "slides", "corner"] as const) assert.equal(displayOf(placeWindow(layout, work), [work]), 0, layout);
});

test("投影片在哪個螢幕打開都一樣：第一次在主螢幕，第二次在另一個螢幕，中心是真實像素", async () => {
  const desk = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(HELPERS, "trial-desk.ps1"), "-Exe", "none"], { input: '{"do":"look"}\n', encoding: "utf8", windowsHide: true });
  const { displays } = JSON.parse(desk.stdout.trim().split(/\r?\n/)[1]) as { displays: Area[] };
  assert.ok(displays.length >= 1, desk.stderr);
  await Promise.all(
    displays.map(async (_, i) => {
      const proc = launchPageTurns(path.join(HELPERS, "trial-page-turn.ps1"), ["-DryRun", "-FakeDisplay", String(i + 1)]);
      const events = await runPageTurns(proc, (e) => {
        if (e.event === "focus-needed") proc.stdin.write("click\n");
        if (e.event === "stage" || e.event === "stage-end") proc.stdin.write("go\n");
      });
      const middle = (a: Area) => [Math.trunc((2 * a.x + a.width) / 2), Math.trunc((2 * a.y + a.height) / 2)];
      const main = displays.find((a) => a.x === 0 && a.y === 0)!;
      const other = displays.find((a) => a !== main);
      const opens = events.filter((e) => e.event === "show-open").map((e) => [e.x, e.y]);
      assert.deepEqual(opens, [main, ...(other ? [other] : [])].map(middle));
    }),
  );
});

test("排練沒通過、程式改過或螢幕改過，都不可以正式測試", () => {
  const now = { fingerprint: "a", displays: DISPLAYS };
  assert.equal(mayRunReal({ ...now }, now), true);
  assert.equal(mayRunReal({}, now), false);
  assert.equal(mayRunReal({ ...now, fingerprint: "b" }, now), false);
  assert.equal(mayRunReal({ ...now, displays: [DISPLAYS[1]] }, now), false);
});

for (const [how, seconds, then] of [["被強制結束", 60, "process.kill(process.pid)"], ["卡住不動", 1, `c.stdin.write('{"do":"arm"}\\n')`]] as const)
  test(`測試腳本${how}時，輔助程式還是會做完清理`, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vc329-relay-"));
    const [helper, parent, done] = ["helper.ps1", "parent.js", "done.txt"].map((f) => path.join(dir, f));
    writeFileSync(helper, "param($Out)\n'ready'\nwhile ($null -ne [Console]::In.ReadLine()) { }\nStart-Sleep -Milliseconds 700\nSet-Content -LiteralPath $Out 'x'\n");
    const relay = path.join(__dirname, "..", "trial", "desk-relay.js");
    writeFileSync(parent, `const c = require("node:child_process").spawn(process.execPath, ${JSON.stringify([relay, String(seconds), helper, "-Out", done])}, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, detached: true });
c.stdout.once("data", () => { ${then}; });
setInterval(() => {}, 1000);`);
    const driver = spawn(process.execPath, [parent], { stdio: "ignore", windowsHide: true });
    for (let i = 0; i < 80 && !existsSync(done); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(existsSync(done), true);
    assert.equal(driver.exitCode === null && driver.signalCode === null, how === "卡住不動");
    driver.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(dir, { recursive: true, force: true });
  });
