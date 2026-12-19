// VC-329: the first program of 「開始試用.vbs」. THROWAWAY code. Plain JavaScript, because it runs before the build.
// It opens the trial window at once with 「正在打開」, builds, and then src/trial/app.ts uses the same window.
// One window from start to end: it is always on top, so nothing can cover the first words.
//
// --check: build and load everything, open no window, and end.
// --rehearse=<n>: the window stays invisible, and a fake slide show runs on display n. See src/trial/driver.ts.
// The variable TRIAL_PORT opens the page to src/trial/driver.ts on this computer.
const { app, BrowserWindow, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { appendFileSync, mkdirSync } = require("node:fs");
const { homedir } = require("node:os");
const path = require("node:path");
const words = require("../renderer/trial-opening.json");

const ROOT = path.join(__dirname, "..");
const rehearse = Number(process.argv.find((a) => a.startsWith("--rehearse="))?.split("=")[1] ?? 0);
const check = process.argv.includes("--check");
// The same folder as trialFolder() in src/trial/result.ts. A rehearsal has its own, so its results never mix with real ones.
const DATA = path.join(homedir(), ".vansbuddy-trial", ...(rehearse ? ["rehearsal"] : []));

mkdirSync(path.join(DATA, "electron"), { recursive: true });
app.setPath("userData", path.join(DATA, "electron"));
if (process.env.TRIAL_PORT) app.commandLine.appendSwitch("remote-debugging-port", process.env.TRIAL_PORT);

/** Resolves to null, or to the first words of the error. */
const build = () =>
  new Promise((resolve) => {
    const tsc = spawn(process.execPath, [path.join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", ROOT], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true });
    let out = "";
    tsc.stdout.on("data", (d) => (out += d));
    tsc.stderr.on("data", (d) => (out += d));
    tsc.on("error", (err) => resolve(err.message));
    tsc.on("close", (code) => resolve(code ? out.slice(0, 200) || `tsc ${code}` : null));
  });

/**
 * Windows lets a program take the foreground only sometimes. isFocused() of Electron can say true when Windows refused
 * (github.com/electron/electron/issues/47749). So the helper always asks Windows, and tries another way when it must.
 * The trial works without the foreground: the window stays on top, and each button takes a click.
 */
async function comeToFront(win) {
  win.show();
  win.moveTop();
  win.focus();
  await new Promise((r) => setTimeout(r, 300));
  if (win.isDestroyed()) return;
  const helper = path.join(ROOT, "helpers", "trial-page-turn.ps1");
  const front = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper, "-FrontOnly", "-Window", String(win.getNativeWindowHandle().readBigInt64LE())], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  front.on("error", () => {});
  // What Windows answered. src/trial/driver.ts prints it.
  front.stdout.on("data", (line) => appendFileSync(path.join(DATA, "front.log"), `${new Date().toISOString()} ${line}`));
}

async function open() {
  const win = new BrowserWindow({
    show: false,
    width: 980,
    height: 720,
    title: "夥伴試用",
    autoHideMenuBar: true,
    maximizable: false,
    webPreferences: { preload: path.join(ROOT, "renderer", "trial-preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  // Above the slide show and above Chrome, so the words are always where Vans can see them.
  win.setAlwaysOnTop(true, "screen-saver");
  // The page puts the cursor in the typing box when it has the focus.
  win.on("focus", () => win.webContents.focus());
  app.on("second-instance", () => void comeToFront(win));
  await win.loadFile(path.join(ROOT, "renderer", "trial.html"));
  win.webContents.send("trial:screen", words.opening);
  if (!rehearse) void comeToFront(win);
  let problem = await build();
  if (win.isDestroyed()) return;
  if (!problem) {
    try {
      await require("../dist/trial/app.js").start(win, DATA, rehearse);
      return;
    } catch (err) {
      problem = err.message;
    }
  }
  if (win.isDestroyed()) return;
  ipcMain.on("trial:press", (_e, screenId) => screenId === words.failed.id && win.destroy());
  win.webContents.send("trial:screen", { ...words.failed, lines: [...words.failed.lines, problem] });
}

if (check) {
  void build().then((problem) => {
    if (!problem) require("../dist/trial/app.js");
    console.log(problem ?? "trial ok");
    app.exit(problem ? 1 : 0);
  });
} else if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(open);
