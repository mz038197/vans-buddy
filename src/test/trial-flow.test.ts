// The trial window of VC-329, with a fake desktop (src/trial/rehearsal.ts). No window opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { appName, parseDesk, readBuddyEarphoneKey, readDesk } from "../trial/desk";
import { placeWindow } from "../trial/place";
import { EVERY_SCREEN, goodPages, only, rehearse } from "../trial/rehearsal";
import { lastPass, saveResult } from "../trial/result";
import type { Screen } from "../trial/screens";

const ids = (screens: Screen[]) => screens.map((s) => s.id).filter((id, i, all) => id !== all[i - 1]);

test("三項都成功：從選單開始，一項做完就問下一項，最後請 Vans 接著試通話", async () => {
  const { screens, results } = await rehearse(EVERY_SCREEN[0]);
  assert.deepEqual(results.map((r) => [r.item, r.pass]), [["A", true], ["B", true], ["C", true]]);
  const path = ids(screens);
  assert.deepEqual(path.slice(9, 11), ["A-good", "B-intro"]);
  assert.deepEqual(path.slice(0, 9), ["menu", "A-intro", "A-checking", "A-countdown", "A-opening", "A-running", "A-changing", "A-other", "A-closing"]);
  assert.match(screens.find((s) => s.id === "A-good")!.buttons[0].label, /做下一項：B/);
  assert.match(screens.at(-1)!.big, /都成功/);
  assert.equal(screens.at(-1)!.buttons.find((b) => b.enter)!.id, "T");
});

test("上次成功的項目不用重做：選單直接指向通話，通話結束再回到選單", async () => {
  const { screens, calls } = await rehearse({ last: { A: "good", B: "good", C: "good" }, click: (s, n) => (s.id === "menu" && n === 2 ? "quit" : undefined) });
  assert.deepEqual(screens.map((s) => s.id), ["menu", "menu"]);
  assert.deepEqual(calls, ["live"]);
  const folder = mkdtempSync(path.join(tmpdir(), "vc329-last-"));
  assert.equal(lastPass(folder, "A"), null);
  saveResult(folder, { item: "A", title: "換頁", pass: false, lines: [] }, new Date("2026-12-19T10:00:00Z"));
  saveResult(folder, { item: "A", title: "換頁", pass: true, lines: [] }, new Date("2026-12-19T11:00:00Z"));
  assert.equal(lastPass(folder, "A"), true);
});

test("每一個畫面都說要不要動手；不能按的畫面會說還要多久；要動手的畫面有按鈕；字裡沒有終端機、英文檔名和程式用語", async () => {
  const screens = (await Promise.all(EVERY_SCREEN.map(rehearse))).flatMap((r) => r.screens);
  for (const s of screens) {
    assert.ok(s.strip && s.big, s.id);
    if (s.hand === "auto") assert.ok(s.time, `${s.id} 沒有時間`);
    if (s.hand === "you") assert.ok(s.buttons.length, `${s.id} 沒有按鈕`);
    const words = [s.strip, s.time, s.big, s.huge, ...(s.lines ?? []), ...s.buttons.map((b) => b.label)].join(" ");
    assert.doesNotMatch(words, /終端機|session|trial|\.md|SMTC|undefined|NaN/, s.id);
  }
});

test("開始前從 5 倒數到 1；換成按兩下以前再倒數一次", async () => {
  const { screens } = await rehearse(only("C"));
  const count = (id: string) => screens.filter((s) => s.id === id).map((s) => s.huge);
  assert.deepEqual(count("C-countdown"), ["5", "4", "3", "2", "1"]);
  assert.deepEqual(count("C-double-countdown"), ["5", "4", "3", "2", "1"]);
  const order = ids(screens);
  assert.ok(order.indexOf("C-double-countdown") < order.indexOf("C-press-double"));
});

test("A 先自己拿前景；拿不到時，投影片上的視窗才說點這裡，點了就繼續", async () => {
  const good = await rehearse(only("A"));
  // Once for each display.
  assert.deepEqual(good.calls, ["foreground", "foreground"]);
  assert.ok(!ids(good.screens).includes("A-click-here"));
  const { screens, results } = await rehearse(
    only("A", {
      pages: (seen) =>
        goodPages((e) => {
          if (e.event === "stage") seen({ event: "focus-needed" });
          seen(e);
        }),
    }),
  );
  const ask = screens.find((s) => s.id === "A-click-here")!;
  assert.equal(ask.layout, "slides");
  assert.match(ask.big, /點這裡一下/);
  assert.equal(results[0].pass, true);
});

test("A 在 PowerPoint 開著時先請 Vans 關掉，關了才開始；打字漏字時說沒成功", async () => {
  const { screens, results } = await rehearse(only("A", { desks: [{ powerPointOpen: true }, { powerPointOpen: true }, {}], typed: { full: "第0行" } }));
  assert.equal(screens.filter((s) => s.id === "A-powerpoint-open").length, 2);
  assert.equal(results[0].pass, false);
  const end = screens.find((s) => s.id === "A-bad")!;
  assert.equal(end.huge, "沒成功，要重做");
  assert.match(end.lines![0], /漏字/);
  assert.equal(end.buttons[0].id, "redo");
});

test("A 中途停掉時，結果檔還是有收到的字", async () => {
  const { results } = await rehearse(only("A", { pages: (seen) => (seen({ event: "stage", name: "full" }), seen({ event: "stopped", reason: "show-ended", detail: "" })), typed: { full: "第0行" } }));
  assert.equal(results[0].pass, null);
  assert.ok(results[0].lines.some((l) => l.endsWith("收到 3 個字：第0行")), results[0].lines.join("\n"));
});

test("A 的程式卡在 PowerPoint 時，會自己停掉，並說 PowerPoint 可能還開著", async () => {
  const { results } = await rehearse(only("A", { pages: (seen) => seen({ event: "stage", name: "full" }) , click: (s) => (s.id === "A-running" ? "none" : undefined) }));
  assert.equal(results[0].pass, null);
  assert.match(results[0].open!, /一直沒有回應/);
  assert.match(results[0].todo!, /請自己關掉/);
});

test("C 查不到有沒有聲音或麥克風時，請 Vans 看，不當成沒有；直接繼續時寫在結果裡", async () => {
  const { screens, results } = await rehearse(only("C", { desks: [{ playing: null, microphone: null }], click: (s) => (s.buttons.some((b) => b.id === "skip") ? "skip" : undefined) }));
  assert.match(screens.find((s) => s.id === "C-playing")!.big, /查不到/);
  assert.match(screens.find((s) => s.id === "C-microphone")!.big, /查不到/);
  assert.equal(results[0].pass, true);
  assert.ok(results[0].lines.includes("開始前查不到有沒有別的聲音在播"));
});

test("C 的接收程式沒有準備好時，不請 Vans 按，原因不怪耳機", async () => {
  const { screens, results } = await rehearse(only("C", { earphone: "接收耳機按鍵的程式打不開" }));
  assert.equal(ids(screens).some((id) => id.startsWith("C-press")), false);
  assert.deepEqual([results[0].pass, results[0].open], [null, "接收耳機按鍵的程式打不開"]);
});

test("檢查聲音的程式真的查不到時，回報查不到，不回報沒有聲音", async () => {
  const desk = await readDesk(path.join(__dirname, "..", "..", "helpers", "trial-checks.ps1"), ["-Broken"]);
  assert.deepEqual([desk.playing, desk.microphone, desk.output], [null, null, ""]);
  // The whole check fails: nothing is known, and no error ends the trial.
  assert.deepEqual(await readDesk("no-such-file.ps1"), { powerPointOpen: false, chromeOpen: true, output: "", playing: null, microphone: null });
});

test("按停止：說是自己按的，存成沒有結論；在倒數時停止就回到選單，不存結果", async () => {
  const running = await rehearse(EVERY_SCREEN[2]);
  assert.equal(running.results[0].pass, null);
  assert.match(running.screens.find((s) => s.id === "A-bad")!.lines![0], /你按了停止/);
  const early = await rehearse(only("A", { click: (s) => (s.id === "A-countdown" ? "stop" : undefined) }));
  assert.deepEqual(early.results, []);
  assert.deepEqual(ids(early.screens).slice(-2), ["A-countdown", "menu"]);
});

test("B 先檢查 Chrome：每一種問題有自己的說明，修好才開始；檢查用的 Claude 都會關掉", async () => {
  const { screens, calls, results } = await rehearse({ ...EVERY_SCREEN[3], chromeWorks: true });
  assert.deepEqual(
    ids(screens).filter((id) => id !== "B-checking").slice(1, 9),
    ["B-intro", "B-chrome-closed", "B-extension", "B-several-browsers", "B-login", "B-limit", "B-unknown", "B-countdown"],
  );
  assert.equal(results[0].pass, true);
  const count = (c: string) => calls.filter((x) => x === c).length;
  assert.equal(count("sessions open"), 6);
  assert.ok(count("sessions closed") >= 6);
});

test("C 先檢查：只問沒準備好的事；都好了只問有沒有戴好", async () => {
  const ready = await rehearse(only("C"));
  assert.deepEqual(ids(ready.screens).slice(1, 5), ["C-intro", "C-checking", "C-wear", "C-starting"]);
  const { screens } = await rehearse(EVERY_SCREEN.at(-1)!);
  assert.deepEqual(
    ids(screens).filter((id) => id !== "C-checking").slice(1, 8),
    ["C-intro", "C-buddy-key", "C-playing", "C-microphone", "C-output", "C-wear", "C-starting"],
  );
});

test("C 按錯時重做那一次；電腦收錯太多次時說沒成功和次數；最後關掉耳機鍵", async () => {
  const slip = await rehearse(only("C", { press: (want, n) => (n === 1 ? [] : [want]), click: (s) => (s.id === "C-wrong" ? "slipped" : undefined) }));
  assert.equal(slip.results[0].pass, true);
  assert.deepEqual(slip.calls, ["earphone on", "earphone off"]);
  const bad = await rehearse(only("C", { press: (want, n) => (n > 20 && n < 24 ? ["single", "single"] : [want]) }));
  assert.equal(bad.results[0].pass, false);
  assert.match(bad.screens.find((s) => s.id === "C-bad")!.lines![0], /「按兩下」只對了 17 次/);
});

test("C 結束時，只有 Vans 真的關過夥伴的耳機鍵，才請他開回來", async () => {
  const end = async (buddyKey: boolean[]) => (await rehearse(only("C", { buddyKey }))).screens.find((s) => s.id === "C-good")!.lines!.join("");
  assert.doesNotMatch(await end([false]), /耳機鍵/);
  assert.match(await end([true, false]), /耳機鍵，現在可以開回來/);
});

test("按鍵一到就叫 Vans 先不要按；同一次收到兩個按鍵時只換一次畫面", async () => {
  const { screens } = await rehearse(only("C", { press: (want, n) => (n === 1 ? ["single", "single"] : [want]) }));
  const order = ids(screens);
  assert.deepEqual(order.slice(order.indexOf("C-press-single"), order.indexOf("C-press-single") + 3), ["C-press-single", "C-heard", "C-wrong"]);
  assert.match(screens.find((s) => s.id === "C-heard")!.strip, /先不要按/);
});

test("C 的檢查看錯時，Vans 可以直接繼續，同一件事不再問", async () => {
  const { screens, results } = await rehearse(
    only("C", { buddyKey: [true], desks: [{ playing: ["recorder"], microphone: ["Teams"], output: "" }], click: (s) => ["skip", "mine"].find((id) => s.buttons.some((b) => b.id === id)) }),
  );
  assert.deepEqual(ids(screens).filter((id) => id !== "C-checking").slice(1, 7), ["C-intro", "C-buddy-key", "C-playing", "C-microphone", "C-output", "C-wear"]);
  assert.equal(results[0].pass, true);
});

test("結果沒有存好時照實說，不說已經存好", async () => {
  const { screens } = await rehearse(only("A", { saved: false }));
  const words = screens.find((s) => s.id === "A-good")!.lines!.join("");
  assert.match(words, /沒有存好/);
  assert.doesNotMatch(words, /已經自動存好/);
  const c = await rehearse(only("C", { saved: false, press: (want, n) => ([2, 4, 6].includes(n) ? [] : [want]) }));
  const lines = c.screens.find((s) => s.id === "C-bad")!.lines!;
  assert.ok(lines.includes("按一下：17/20 次正確") && lines.includes("按兩下：20/20 次正確"), lines.join("\n"));
});

test("檢查 Chrome 時，只有看不懂的錯誤就不算能用；還沒有分頁的錯誤算能用", async () => {
  const problem = async (toolErrors: string[]) =>
    ids((await rehearse(only("B", { probes: [{ chromeAnswers: 1, toolErrors }, {}] }))).screens).find((id) => /^B-(unknown|countdown)$/.test(id));
  assert.equal(await problem(["tabs_context_mcp：strange"]), "B-unknown");
  assert.equal(await problem(["tabs_context_mcp：No MCP tab group exists"]), "B-countdown");
});

test("程式出錯時也有一個看得懂的結尾", async () => {
  const { screens, results } = await rehearse(only("A", { desks: [new Error("boom")] }));
  assert.match(screens.find((s) => s.id === "A-bad")!.lines![0], /程式出錯了，不是你的錯/);
  assert.deepEqual(results[0].lines, ["boom"]);
});

test("檢查只讀夥伴的設定檔：開著是 true，關掉、沒有檔案或壞掉是 false", () => {
  const root = mkdtempSync(path.join(tmpdir(), "vans-buddy-trial-"));
  assert.equal(readBuddyEarphoneKey(root), false);
  const file = path.join(root, "settings.json");
  for (const [text, want] of [['{"earphoneKey":true}', true], ['{"earphoneKey":false}', false], ["{", false]] as const) {
    writeFileSync(file, text);
    assert.equal(readBuddyEarphoneKey(root), want);
  }
});

test("程式名稱用 Vans 認得的說法，同一個只說一次", () => {
  assert.equal(appName("C:#Program Files#Google#Chrome#Application#chrome.exe"), "Chrome（例如 YouTube）");
  assert.equal(appName("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "Spotify");
  assert.equal(appName("C:#Tools#recorder.exe"), "recorder");
  const desk = parseDesk('{"powerPointOpen":false,"chromeOpen":true,"playing":["Chrome","chrome.exe"],"microphone":[],"output":""}');
  assert.deepEqual(desk.playing, ["Chrome（例如 YouTube）"]);
});

test("視窗不會超出螢幕，也不蓋住投影片上面的頁碼", () => {
  const area = { x: 1920, y: 0, width: 1920, height: 1040 };
  const at = placeWindow("slides", area);
  assert.ok(at.y > area.height / 3);
  assert.equal(at.y + at.height, 1040);
  const small = placeWindow("full", { x: 0, y: 0, width: 800, height: 560 });
  assert.deepEqual(small, { x: 0, y: 0, width: 800, height: 560 });
});
