// The trial window of VC-329, for trials A, B and C. 「開始試用.vbs」 starts it. THROWAWAY code.
// It runs apart from the 夥伴: its own process, its own folder (~/.vansbuddy-trial), and it only reads one setting.
// --check: load everything, open no window, and end. It checks the launcher by hand without touching the desktop.
import { app, BrowserWindow, ipcMain, screen as displays } from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { buddyFolderPaths } from "../main/buddy-folder";
import { EarphoneKeySource } from "../main/earphone-key";
import { launchHelper } from "../main/helper-process";
import { CHROME_OPTIONS } from "../main/permission-settings";
import { AcpSessions } from "./acp-pair";
import { readBuddyEarphoneKey, readDesk } from "./desk";
import { TrialFlow } from "./flow";
import { launchPageTurns, runPageTurns } from "./page-turns";
import { placeWindow } from "./place";
import { saveResult, trialFolder } from "./result";
import type { Screen } from "./screens";

const ROOT = path.join(__dirname, "..", "..");
const helper = (name: string) => path.join(ROOT, "helpers", name);
const DATA = trialFolder();

mkdirSync(path.join(DATA, "electron"), { recursive: true });
app.setPath("userData", path.join(DATA, "electron"));

if (process.argv.includes("--check")) {
  console.log("trial ok");
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(start);

function newSessions(): AcpSessions {
  const cwd = path.join(DATA, "workspace");
  mkdirSync(cwd, { recursive: true });
  const adapter = path.dirname(require.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
  return new AcpSessions({
    command: process.execPath,
    args: [path.join(adapter, "dist", "index.js")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    cwd,
    // Only Chrome. The trial needs no files, no commands and no other way to reach a web page.
    claudeOptions: { ...CHROME_OPTIONS, disallowedTools: ["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "Agent"] },
  });
}

async function start() {
  const win = new BrowserWindow({
    show: false,
    title: "夥伴試用",
    autoHideMenuBar: true,
    maximizable: false,
    webPreferences: { preload: path.join(__dirname, "app-preload.js"), contextIsolation: true, sandbox: true },
  });
  // Above the slide show and above Chrome, so the words are always where Vans can see them.
  win.setAlwaysOnTop(true, "screen-saver");
  // The page puts the cursor in the typing box when it has the focus.
  win.on("focus", () => win.webContents.focus());
  app.on("second-instance", () => {
    win.show();
    win.focus();
  });
  await win.loadFile(path.join(ROOT, "renderer", "trial.html"));

  let layout = "";
  /** Where the window was before it moved onto the slide show. */
  let home = win.getBounds();
  /** The slide show that runs now. */
  let slides: Promise<unknown> | null = null;
  const flow = new TrialFlow({
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    },
    show: (s: Screen) => {
      if (win.isDestroyed()) return;
      // Move only when the layout changes, so Vans can drag the window away.
      if (s.layout !== layout) {
        if (s.layout === "slides") home = win.getBounds();
        const near = layout === "slides" ? home : win.getBounds();
        layout = s.layout;
        win.setBounds(placeWindow(s.layout, displays.getDisplayMatching(near).workArea));
      }
      win.webContents.send("trial:screen", s);
      if (!win.isVisible()) win.show();
      // Vans must act here: come to the front. During trial A the helper decides that.
      if (s.hand !== "auto" && s.layout !== "slides") win.focus();
    },
    desk: () => readDesk(helper("trial-checks.ps1")),
    buddyEarphoneKey: () => readBuddyEarphoneKey(buddyFolderPaths(homedir()).root),
    startPages: (seen) => {
      const proc = launchPageTurns(helper("trial-page-turn.ps1"), ["-Window", String(win.getNativeWindowHandle().readBigInt64LE())]);
      const done = runPageTurns(proc, seen);
      slides = done;
      return { done, stop: () => void proc.stdin.end() };
    },
    takeForeground: (at) => {
      // The slide show can be on another display, for example the projector.
      if (at) win.setBounds(placeWindow("slides", displays.getDisplayNearestPoint(displays.screenToDipPoint(at)).workArea));
      win.moveTop();
      win.focus();
    },
    typed: () => win.webContents.executeJavaScript(`document.querySelector("#typing").value`) as Promise<string>,
    newSessions,
    startEarphone: ({ pressed, lost }) => {
      const source = new EarphoneKeySource(launchHelper(helper("earphone-key.ps1")), {
        pressed: () => pressed("single"),
        doublePressed: () => pressed("double"),
        exited: lost,
      });
      source.start();
      return source;
    },
    save: (result) => {
      const at = new Date();
      try {
        saveResult(DATA, result, at);
        return true;
      } catch (err) {
        try {
          appendFileSync(path.join(DATA, "trial.log"), `${at.toISOString()} result not saved: ${(err as Error).message}\n`);
        } catch {
          // The same folder can refuse the log too. The end screen tells Vans what to do.
        }
        return false;
      }
    },
  });
  ipcMain.on("trial:press", (_e, screenId: string, button: string) => flow.press(screenId, button));
  // Windows ends the helper of trial A together with this process. So wait until it closed PowerPoint.
  let closing = false;
  win.on("close", (e) => {
    e.preventDefault();
    if (closing) return;
    closing = true;
    flow.stop();
    const limit = new Promise((r) => setTimeout(r, 15_000));
    void Promise.race([slides, limit]).finally(() => setTimeout(() => win.destroy(), 300));
  });
  win.on("closed", () => app.quit());
  await flow.run();
  if (!win.isDestroyed()) win.close();
}
