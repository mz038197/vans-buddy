// Draws every screen of the trial window as a PNG. The windows are offscreen: nothing shows on the desktop.
// Run: npm run build, then node_modules\electron\dist\electron.exe dist\trial\screenshots.js
import { app, BrowserWindow, ipcMain } from "electron";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { placeWindow, WINDOW_SIZE } from "./place";
import { EVERY_LIVE_SCREEN, rehearseLive } from "./live/live-rehearsal";
import { ALL_PROBLEMS, errorScreen, MONEY, problemScreen } from "./live/live-screens";
import { EVERY_SCREEN, rehearse } from "./rehearsal";
import { trialFolder } from "./result";
import type { Screen } from "./screens";

const ROOT = path.join(__dirname, "..", "..");
const OUT = path.join(trialFolder(), "screens");
app.setPath("userData", mkdtempSync(path.join(tmpdir(), "vc329-screens-")));
app.disableHardwareAcceleration();

const offscreen = (width: number, height: number, preload?: string) =>
  new BrowserWindow({ show: false, useContentSize: true, width, height, webPreferences: { offscreen: true, ...(preload ? { preload } : {}) } });
const settle = () => new Promise((r) => setTimeout(r, 180));

/** The second click of a double click lands on the next screen. It must do nothing, and a later click must work. */
async function checkDoubleClick(win: BrowserWindow, first: Screen, second: Screen) {
  const presses: string[] = [];
  ipcMain.on("trial:press", (_e, id: string, button: string) => presses.push(`${id} ${button}`));
  const click = () => win.webContents.executeJavaScript(`document.querySelector("#buttons button").click()`);
  win.webContents.send("trial:screen", first);
  await new Promise((r) => setTimeout(r, 700));
  await click();
  win.webContents.send("trial:screen", second);
  await click();
  await new Promise((r) => setTimeout(r, 700));
  await click();
  await settle();
  const want = `${first.id} go, ${second.id} stop`;
  console.log(presses.join(", ") === want ? "double click: ok" : `double click: WRONG ${presses.join(", ")}`);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const runs = await Promise.all(EVERY_SCREEN.map(rehearse));
  // One picture for each screen. A screen that counts is more useful in the middle than at its start.
  const groups = new Map<string, Screen[]>();
  for (const s of runs.flatMap((r) => r.screens)) {
    const count = (status: string) => s.buttons.filter((b) => b.status === status).length;
    // A bad end has one picture for each reason, and one with the plain name.
    const key = s.id === "menu" ? `menu-${count("good")}good-${count("bad")}bad` : /-bad$/.test(s.id) && s.lines!.some((l) => /沒有存好/.test(l)) ? `${s.id}-沒有存好` : s.id === "A-good" && s.lines![0].includes("沒有存好") ? "A-good-沒有存好" : /-bad$/.test(s.id) ? `${s.id}-${s.lines![0].replace(/^原因：|[。；「」（），\s].*$/g, "")}` : s.id;
    for (const k of new Set([key, ...(/-bad$/.test(s.id) ? [s.id] : [])])) groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  // Phase 2 and trial D. The list and the ends have one picture for each state.
  const live = await Promise.all(EVERY_LIVE_SCREEN.map(rehearseLive));
  for (const s of [...live.flatMap((r) => r.screens), errorScreen("Error: 範例的錯誤"), ...ALL_PROBLEMS.map((p) => ({ ...problemScreen(p, "503 live_unavailable"), money: MONEY(0, 0) }))]) {
    const short = (text: string) => text.replace(/^原因：|[^\p{L}\p{N}]/gu, "").slice(0, 14);
    const key = s.id === "T-home" ? `T-home-${s.lines!.length && !s.buttons.some((b) => b.id === "next") ? short(s.lines![0]) : `${s.table!.filter((r) => r.status === "good").length}good-${s.table!.filter((r) => r.status === "bad").length}bad`}` : /^[TD]-.*-(bad|open)$/.test(s.id) && s.lines?.[0] ? `${s.id}-${short(s.lines[0])}${s.lines.some((l) => l.includes("沒有存好")) ? "-沒有存好" : ""}` : s.id === "T-key" && s.tone ? "T-key-wrong" : /^T-E-review/.test(s.id) && s.buttons.some((b) => b.id === "late") ? `${s.id}-late` : s.id === "D-mic" && s.buttons.length === 2 ? "D-mic-none" : s.id;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const words = JSON.parse(readFileSync(path.join(ROOT, "renderer", "trial-opening.json"), "utf8")) as Record<string, Screen>;
  for (const s of Object.values(words)) groups.set(s.id, [s]);
  const problems: string[] = [];
  const win = offscreen(980, 720, path.join(ROOT, "renderer", "trial-preload.js"));
  await win.loadFile(path.join(ROOT, "renderer", "trial.html"));
  await checkDoubleClick(win, groups.get("A-intro")![0], groups.get("A-checking")![0]);
  const pictures = new Map<string, string>();
  for (const [name, all] of groups) {
    const screen = all[Math.floor(all.length / 2)];
    const size = WINDOW_SIZE[screen.layout];
    win.setContentSize(size.width, size.height - 32); // 32: the title bar of the real window
    win.webContents.send("trial:screen", screen);
    await settle();
    if (["A-running", "A-changing", "A-other", "A-closing"].includes(screen.id)) await win.webContents.executeJavaScript(`document.querySelector("#typing").value = "第0行換頁測試abcdefg0XYZ，第1行換頁測試abc"`);
    await settle();
    const cut = (await win.webContents.executeJavaScript(`(() => { const m = document.querySelector("main"), f = document.querySelector("footer"); return m.scrollHeight > m.clientHeight || f.getBoundingClientRect().bottom > innerHeight + 1 || document.body.scrollWidth > innerWidth; })()`)) as boolean;
    if (cut) problems.push(name);
    const image = await win.webContents.capturePage();
    writeFileSync(path.join(OUT, `${name}.png`), image.toPNG());
    pictures.set(name, image.toDataURL());
  }
  // How the window stands on the slide show, on a made-up slide.
  const desk = offscreen(1600, 900);
  for (const name of ["A-opening", "A-running", "A-click-here"]) {
    const at = placeWindow("slides", { x: 0, y: 0, width: 1600, height: 860 });
    const html = `<body style="margin:0;overflow:hidden;background:#fff;font:700 120px 'Microsoft JhengHei UI'"><div style="text-align:center;padding-top:90px">第 8 頁</div><div style="position:absolute;left:${at.x}px;top:${at.y}px;width:${at.width}px;box-shadow:0 0 30px #0008"><div style="height:32px;background:#f0f0f0;font:15px/32px 'Microsoft JhengHei UI';padding-left:12px">夥伴試用</div><img src="${pictures.get(name)}" style="display:block;width:100%"></div></body>`;
    const file = path.join(app.getPath("userData"), "desk.html");
    writeFileSync(file, `<!doctype html><meta charset="utf-8">${html}`);
    await desk.loadFile(file);
    await settle();
    writeFileSync(path.join(OUT, `on-slides-${name}.png`), (await desk.webContents.capturePage()).toPNG());
  }
  console.log(`${groups.size + 3} pictures in ${OUT}`);
  console.log(problems.length ? `words cut off: ${problems.join(", ")}` : "no words cut off");
}

void app.whenReady().then(main).then(() => app.exit(0), (err) => (console.error(err), app.exit(1)));
