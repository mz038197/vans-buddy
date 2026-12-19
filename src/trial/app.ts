// The trial window of VC-329, for trials A, B and C. helpers/trial-open.js opens the window and calls start(). THROWAWAY code.
// It runs apart from the 夥伴: its own process, its own folder (~/.vansbuddy-trial), and it only reads one setting.
import { app, ipcMain, screen as displays, type BrowserWindow } from "electron";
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
import { launchPageTurns, runPageTurns, STAGE_TEXT, type PageTurnEvent, type Typed } from "./page-turns";
import { placeWindow } from "./place";
import { saveResult } from "./result";
import type { Screen } from "./screens";

/**
 * src/trial/driver.ts gives the whole run 100 seconds. The run on the other display needs about 15, so it must begin
 * before this many seconds of the life of this program. Vans alone has no such limit.
 */
const OTHER_BEFORE_SECONDS = 83;
/** The page needs a moment to draw the next screen and to put the cursor in the right box. */
const DRAW_MS = 300;

const ROOT = path.join(__dirname, "..", "..");
const helper = (name: string) => path.join(ROOT, "helpers", name);

function newSessions(data: string): AcpSessions {
  const cwd = path.join(data, "workspace");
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

/** The fake slide show has no real keys and no real foreground. This stands for both, without a key or a mouse of the desktop. */
async function rehearseInput(win: BrowserWindow, e: PageTurnEvent, clicked: () => void) {
  if (e.event === "focus-needed") {
    await win.webContents.executeJavaScript(`new Promise((done) => addEventListener("mousedown", () => done(1), { once: true }))`);
    clicked();
  } else if (e.event === "stage") {
    // The whole text arrives before the pages of the stage end.
    for (const c of STAGE_TEXT[e.name]) {
      await win.webContents.insertText(c);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

/** `data`: the folder for the files. `rehearse`: 0, or the display of the fake slide show; the window stays invisible then. */
export async function start(win: BrowserWindow, data: string, rehearse: number): Promise<void> {
  const toFront = () => {
    if (rehearse) return;
    win.moveTop();
    win.focus();
  };
  /** When the window goes to a display with another scale, Windows resizes it once more. So set it until it stays. */
  const move = (to: Electron.Rectangle) => {
    for (let i = 0; i < 3; i++) {
      win.setBounds(to);
      const now = win.getBounds();
      if (now.x === to.x && now.y === to.y && now.width === to.width && now.height === to.height) return;
    }
  };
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
        move(placeWindow(s.layout, displays.getDisplayMatching(near).workArea));
      }
      win.webContents.send("trial:screen", s);
      // Vans must act here: come to the front. During trial A the helper decides that.
      if (s.hand !== "auto" && s.layout !== "slides" && !rehearse) win.focus();
    },
    // Another PowerPoint does not disturb a rehearsal.
    desk: async () => ({ ...(await readDesk(helper("trial-checks.ps1"))), ...(rehearse ? { powerPointOpen: false } : {}) }),
    buddyEarphoneKey: () => readBuddyEarphoneKey(buddyFolderPaths(homedir()).root),
    startPages: (seen) => {
      const window = ["-Window", String(win.getNativeWindowHandle().readBigInt64LE())];
      const limit = process.env.TRIAL_PORT ? ["-OtherBeforeSeconds", String(Math.max(0, Math.round(OTHER_BEFORE_SECONDS - process.uptime())))] : [];
      const proc = launchPageTurns(helper("trial-page-turn.ps1"), [...(rehearse ? ["-DryRun", "-FakeDisplay", String(rehearse)] : window), ...limit]);
      const done = runPageTurns(proc, (e) => {
        seen(e);
        if (rehearse) void rehearseInput(win, e, () => proc.stdin.write("click\n"));
      });
      slides = done;
      return { done, go: () => void setTimeout(() => proc.stdin.writable && proc.stdin.write("go\n"), DRAW_MS), stop: () => void proc.stdin.end() };
    },
    takeForeground: (at) => {
      // The slide show can be on another display, for example the projector.
      // `at` is in real pixels. Electron knows the scale of each display.
      if (at) move(placeWindow("slides", displays.getDisplayNearestPoint(displays.screenToDipPoint(at)).workArea));
      toFront();
    },
    takeTyped: () => win.webContents.executeJavaScript("takeTyped()") as Promise<Typed>,
    newSessions: () => newSessions(data),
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
        saveResult(data, result, at);
        return true;
      } catch (err) {
        try {
          appendFileSync(path.join(data, "trial.log"), `${at.toISOString()} result not saved: ${(err as Error).message}\n`);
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
    const limit = new Promise((r) => setTimeout(r, 25_000));
    void Promise.race([slides, limit]).finally(() => setTimeout(() => win.destroy(), 300));
  });
  win.on("closed", () => app.quit());
  await flow.run();
  if (!win.isDestroyed()) win.close();
}
