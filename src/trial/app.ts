// The trial window of VC-329. helpers/trial-open.js opens the window and calls start(). THROWAWAY code.
// It runs apart from the 夥伴: its own process, its own folder (~/.vansbuddy-trial), and it only reads one setting.
// Phase 2 and trial D are in live/.
import { app, ipcMain, powerMonitor, screen as displays, type BrowserWindow } from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { buddyFolderPaths } from "../main/buddy-folder";
import { CHROME_OPTIONS } from "../main/permission-settings";
import { AcpSessions } from "./acp-pair";
import type { Press } from "./earphone-presses";
import { readBuddyEarphoneKey, readDesk } from "./desk";
import { launchEarphone, startEarphone } from "./earphone-source";
import { FakeDesktop } from "./fake-desktop";
import { TrialFlow } from "./flow";
import { launchPageTurns, runPageTurns, STAGE_TEXT, type PageTurnEvent } from "./page-turns";
import { placeWindow } from "./place";
import { LiveFlow } from "./live/live-flow";
import { livePorts, rehearsalPorts, type Seed } from "./live/ports";
import { lastPass, saveResult, type TrialResult } from "./result";
import { ITEMS, type Screen } from "./screens";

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
  const fake = rehearse ? new FakeDesktop() : null;
  /** A rehearsal waits less: the 40 presses of trial C take 100 seconds. The limits of a hanging helper stay. */
  const wait = (ms: number) => (rehearse && ms <= 8000 ? ms / 4 : ms);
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
  let shownId = "";
  const show = (s: Screen) => {
    if (win.isDestroyed()) return;
    // Move only when the layout changes, so Vans can drag the window away.
    if (s.layout !== layout) {
      if (s.layout === "slides") home = win.getBounds();
      const near = layout === "slides" ? home : win.getBounds();
      layout = s.layout;
      move(placeWindow(s.layout, displays.getDisplayMatching(near).workArea));
    }
    win.webContents.send("trial:screen", s);
    // Vans must act here: come to the front. During trial A the helper decides that. A screen that only counts does not
    // take the keys away again: Vans turns the slides while the lecture is recorded.
    if (s.id !== shownId && s.hand !== "auto" && s.layout !== "slides" && !rehearse) win.focus();
    shownId = s.id;
  };
  const save = (result: TrialResult) => {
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
  };
  const seed = process.env.TRIAL_SEED as Seed | undefined;
  const live = new LiveFlow(rehearse ? await rehearsalPorts(win, data, { show, save }, seed ?? "JK") : livePorts(win, data, { show, save }));
  const flow = new TrialFlow({
    last: () => Object.fromEntries(ITEMS.flatMap((i) => (rehearse && !seed ? [] : [[i, { true: "good", false: "bad", null: "todo" }[String(lastPass(data, i))]]]))),
    live,
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, wait(ms)),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    },
    show: (s) => {
      show(s);
      const want = /^C-press-(single|double)$/.exec(s.id)?.[1] as Press | undefined;
      if (fake && want) setTimeout(() => fake.press(want), 30);
    },
    desk: fake ? fake.desk : () => readDesk(helper("trial-checks.ps1")),
    buddyEarphoneKey: fake ? fake.buddyEarphoneKey : () => readBuddyEarphoneKey(buddyFolderPaths(homedir()).root),
    startPages: (seen) => {
      const window = ["-Window", String(win.getNativeWindowHandle().readBigInt64LE())];
      const proc = launchPageTurns(helper("trial-page-turn.ps1"), rehearse ? ["-DryRun", "-FakeDisplay", String(rehearse)] : window);
      const done = runPageTurns(proc, (e) => {
        seen(e);
        if (rehearse) void rehearseInput(win, e, () => proc.stdin.write("click\n"));
      });
      slides = done;
      return { done, go: () => void setTimeout(() => proc.stdin.writable && proc.stdin.write("go\n"), DRAW_MS), stop: () => void proc.stdin.end(), kill: () => void proc.kill() };
    },
    takeForeground: (at) => {
      // The slide show can be on another display, for example the projector.
      // `at` is in real pixels. Electron knows the scale of each display.
      move(placeWindow("slides", displays.getDisplayNearestPoint(displays.screenToDipPoint(at)).workArea));
      toFront();
    },
    takeTyped: () => win.webContents.executeJavaScript("takeTyped()") as Promise<string>,
    newSessions: () => (fake ? fake.newSessions() : newSessions(data)),
    startEarphone: (on) => startEarphone(fake ? fake.launchEarphone : launchEarphone(helper("earphone-key.ps1")), on),
    save,
  });
  ipcMain.on("trial:press", (_e, screenId: string, button: string, text: unknown) => flow.press(screenId, button, typeof text === "string" ? text : undefined));
  // A call must not stay open while the computer sleeps. When this is too late, the router ends it after 45 seconds.
  powerMonitor.on("suspend", () => void live.interrupt());
  // Windows ends the helper of trial A together with this process. So wait until it closed PowerPoint, and until no call
  // is open.
  let closing = false;
  win.on("close", (e) => {
    e.preventDefault();
    if (closing) return;
    closing = true;
    flow.stop();
    const limit = new Promise((r) => setTimeout(r, 25_000));
    void Promise.race([Promise.all([slides, live.close()]), limit]).finally(() => setTimeout(() => win.destroy(), 300));
  });
  win.on("closed", () => app.quit());
  await flow.run();
  if (!win.isDestroyed()) win.close();
}
