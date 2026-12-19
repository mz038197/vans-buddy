// Draws every screen of the trial window as a PNG. The windows are offscreen: nothing shows on the desktop.
// Run: npm run build, then node_modules\electron\dist\electron.exe dist\trial\screenshots.js
import { app, BrowserWindow } from "electron";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { placeWindow, WINDOW_SIZE } from "./place";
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

async function main() {
  mkdirSync(OUT, { recursive: true });
  const runs = await Promise.all(EVERY_SCREEN.map(rehearse));
  // One picture for each screen. A screen that counts is more useful in the middle than at its start.
  const groups = new Map<string, Screen[]>();
  for (const s of runs.flatMap((r) => r.screens)) {
    const count = (status: string) => s.buttons.filter((b) => b.status === status).length;
    // A bad end has one picture for each reason, and one with the plain name.
    const key = s.id === "menu" ? `menu-${count("good")}good-${count("bad")}bad` : /-bad$/.test(s.id) ? `${s.id}-${s.lines![0].replace(/^原因：|[。；「」（），\s].*$/g, "")}` : s.id;
    for (const k of new Set([key, ...(/-bad$/.test(s.id) ? [s.id] : [])])) groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  const problems: string[] = [];
  const win = offscreen(980, 720, path.join(__dirname, "app-preload.js"));
  await win.loadFile(path.join(ROOT, "renderer", "trial.html"));
  const pictures = new Map<string, string>();
  for (const [name, all] of groups) {
    const screen = all[Math.floor(all.length / 2)];
    const size = WINDOW_SIZE[screen.layout];
    win.setContentSize(size.width, size.height - 32); // 32: the title bar of the real window
    win.webContents.send("trial:screen", screen);
    await settle();
    if (screen.id === "A-running" || screen.id === "A-closing") await win.webContents.executeJavaScript(`document.querySelector("#typing").value = "第0行換頁測試abcdefg0XYZ，第1行換頁測試abc"`);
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
