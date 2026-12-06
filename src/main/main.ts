// Electron shell: wires the 夥伴核心 (src/core) to the real windows, tray, microphone and router.
// No behaviour lives here. Behaviour belongs in src/core/buddy.ts.
import { app, BrowserWindow, dialog, ipcMain, nativeImage, safeStorage, screen, Tray } from "electron";
import { homedir } from "node:os";
import path from "node:path";
import { Buddy } from "../core/buddy";
import type { BuddyPorts, Clock, MicrophoneEvents } from "../core/ports";
import { buddyText } from "../core/text";
import { AcpAgent, type McpServer, type PermissionHandler } from "./acp";
import { DESKTOP_DISALLOWED_TOOLS } from "./agent-desktop";
import { wireAgentDesktop } from "./agent-desktop-ipc";
import { aiWindowTools } from "./ai-window";
import { shortcutContext, wireBuddyMcp } from "./buddy-mcp-wiring";
import { buddyGroupName, buddyTabTools } from "./buddy-tab";
import { wireEarphoneKey } from "./earphone-key-ipc";
import { BUDDY_WINDOW_STYLE } from "./look";
import { wireLook } from "./look-ipc";
import { askRulesFile, wirePermissions } from "./permission-ipc";
import { wireHeardWords } from "./heard-words-ipc";
import { wireLanguage } from "./language-ipc";
import { CHROME_OPTIONS, permissionAsk } from "./permission-settings";
import { ApiKeyStore, SettingsStore } from "./settings";
import { askTeacherTool } from "./teacher-tools";
import { loggedTranscriber, RouterTranscriber } from "./transcriber";
import { wireWakeKey } from "./wake-key-ipc";
import { fileLog, timed } from "./log";
import { PageVoice } from "./page-voice";
import { clipboardPaste } from "./paste";
import { listOpenWindows } from "./windows";
import { buddyFolderPaths, ensureBuddyFolder } from "./buddy-folder";

const ROOT = path.join(__dirname, "..", "..");
const ICON = path.join(ROOT, "assets", "fadou-superhero.png");
const PRELOAD = path.join(__dirname, "preload.js");
// The 夥伴 window. It fits the 120 px 夥伴圖案, the bubble above it and the 聽取中 glow (--inset in renderer/buddy.css): change them together.
const BUDDY_SIZE = { width: 380, height: 300 };

let buddyWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

// The 夥伴資料夾 (ADR 0005). userData moves before the single instance lock, because the lock uses userData.
// Read Electron's default userData first: it is the old data location, where the old settings.json is.
// Only paths are set here. The disk work runs in start, after the lock, so a second instance writes nothing.
const folder = buddyFolderPaths(homedir());
const oldUserData = app.getPath("userData");
app.setPath("userData", folder.electron);

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

function start() {
  let copyError: Error | undefined;
  try {
    copyError = ensureBuddyFolder(folder, oldUserData);
  } catch (err) {
    // The settings may be in a folder that was there before; without it, the text is 繁體中文.
    const words = buddyText(new SettingsStore(folder.root).load().language);
    dialog.showErrorBox(words.startFailed, words.cannotCreateFolder(folder.root, (err as Error).message));
    app.quit();
    return;
  }
  const settings = new SettingsStore(folder.root);
  const apiKeys = new ApiKeyStore(folder.root, safeStorage, process.env, () => settings.load().language);
  const text = () => buddyText(settings.load().language);

  buddyWindow = createBuddyWindow(settings);
  const send = (channel: string, value?: unknown) => buddyWindow?.webContents.send(channel, value);
  const voice = new PageVoice(send, () => settings.load().language);

  const clock: Clock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  };
  const desktop = wireAgentDesktop(settings);
  // The 夥伴 MCP runs in this process. Claude Code gets it at every session/new.
  let vans: McpServer | null = null;
  // ask_teacher (#7) reaches the 夥伴核心. Claude Code calls it only after buddy.start(), so `buddy` exists then.
  // The 夥伴分頁 tools, show_buddy_tab (VC-13) and adopt_tab (VC-14), run fixed agent-desktop steps through the
  // agent-desktop command port. adopt_tab takes its time limit from the clock. Each 對話 gets its own 夥伴 tab group
  // name, 「夥伴 時:分」 from the time its ACP session started (ADR-0004).
  let groupName = buddyGroupName(clock.now());
  const tabTools = buddyTabTools(desktop.command, clock, () => groupName);
  // The AI 窗 tool, go_to_ai_window (VC-55), moves the real cursor to an AI 窗 in Orca through the same command port.
  const mcpReady = wireBuddyMcp(settings, [askTeacherTool({ askTeacher: (q) => buddy.askTeacher(q) }), ...tabTools, ...aiWindowTools(desktop.command)])
    .then((mcp) => void (vans = mcp.entry()))
    .catch((err) => console.error("夥伴 MCP did not start:", err));
  // agent-desktop (#5) and the 夥伴 MCP (#6) both reach every ACP session.
  // 權限開關 (#9): a permission request becomes a 確認點 in the 夥伴核心.
  const agent = createAgent(
    folder.workspace,
    settings,
    () => [...desktop.mcpServers(), ...(vans ? [vans] : [])],
    (req) => buddy.permissionRequest(permissionAsk(req)),
    () => void (groupName = buddyGroupName(clock.now())),
  );
  app.on("will-quit", () => agent.close());
  const log = fileLog(folder.root);
  log("夥伴 started");
  if (copyError) log(`old settings.json not copied: ${copyError.message}`);
  const transcriber = new RouterTranscriber({ apiKey: () => apiKeys.get() });
  // The page reports when the microphone of the current listening opens or fails (buddy:mic-ready, buddy:mic-failed).
  let microphone: MicrophoneEvents | null = null;
  const ports: BuddyPorts = {
    clock,
    recorder: {
      start: (mic) => {
        microphone = mic;
        send("buddy:record", true);
      },
      stop: () => send("buddy:record", false),
    },
    transcriber: loggedTranscriber(log, transcriber),
    windows: { list: () => listOpenWindows(() => app.getAppMetrics().map((m) => m.pid)) },
    agent: {
      start: () => timed(log, "agent.start", () => agent.start()),
      prompt: (text, progress) =>
        timed(log, "agent.prompt", () =>
          agent.prompt(text, { ...progress, onStep: (step) => (log(`step ${step.title}`), progress.onStep(step)) }),
        ),
      cancel: () => (log("agent.cancel"), agent.cancel()),
      newConversation: () => timed(log, "agent.newConversation", () => agent.newConversation()),
    },
    desktop,
    permissions: askRulesFile(folder.workspace),
    speech: voice,
    // 聽寫: agent-desktop sends Ctrl+V as real key input (SendInput) to the window that has the focus.
    paste: clipboardPaste((combo) => desktop.command(["press", combo, "--headed"]).then(() => undefined)),
    log,
    view: {
      setState: (s) => (log(`state ${s}`), send("buddy:state", s)),
      showBubble: (text) => send("buddy:bubble", text),
      hideBubble: () => send("buddy:bubble", null),
      playCue: (cue) => send("buddy:cue", cue),
    },
  };
  const buddy = new Buddy(ports);
  wireWakeKey(ROOT, buddy, settings);
  wireEarphoneKey(ROOT, buddy, settings);
  wirePermissions(settings, buddy);
  wireHeardWords(settings, buddy);
  // A new 夥伴語言: the tray, the menus and the pages show the new text. The settings window gets its text, and its title, again by itself.
  wireLanguage(settings, buddy, () => {
    tray?.setToolTip(text().name);
    look.refreshMenu();
    buddyWindow?.webContents.send("text:changed");
  });
  // Start Claude Code when the page can show the 準備中 state.
  buddyWindow.webContents.once("did-finish-load", () => void mcpReady.then(() => buddy.start()));

  ipcMain.on("buddy:click", () => buddy.click());
  ipcMain.on("buddy:speech-ended", () => buddy.speechEnded());
  ipcMain.on("buddy:mic-ready", () => {
    log("microphone ready");
    microphone?.ready();
  });
  ipcMain.on("buddy:mic-failed", () => {
    log("microphone failed");
    microphone?.failed();
  });
  ipcMain.on("buddy:spoken", (_e, id: number) => voice.ended(id));
  // The page's warnings and errors (for example 麥克風無法使用) go into the log too.
  buddyWindow.webContents.on("console-message", (e) => {
    if (e.level === "warning" || e.level === "error") log(`page ${e.level}: ${e.message}`);
  });
  ipcMain.on("buddy:recorded", (_e, data: ArrayBuffer, mime: string) => {
    log(`recording ${data.byteLength} bytes ${mime}`);
    void buddy.recorded({ data: new Uint8Array(data), mime });
  });
  ipcMain.on("buddy:hover", (_e, over: boolean) => buddyWindow?.setIgnoreMouseEvents(!over, { forward: true }));
  wireDrag(settings);

  ipcMain.handle("settings:history", () => buddy.history());
  // The pages (renderer/*.js) ask for their text in the 夥伴語言.
  ipcMain.handle("text:pages", () => buddyText(settings.load().language).pages);
  ipcMain.handle("settings:key-source", () => apiKeys.source());
  ipcMain.handle("settings:save-key", (_e, key: string) => {
    try {
      apiKeys.save(String(key));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip(text().name);
  // The tray and the right click on the picture share one menu (設定、隱私模式、開新對話、結束).
  const look = wireLook({
    root: ROOT,
    buddy,
    settings,
    buddyWindow,
    tray,
    actions: {
      openSettings: () => openSettings(text().settingsTitle),
      // The 夥伴核心 ends a running 指令 or question, opens a new session and tells the teacher.
      newConversation: () => void buddy.newConversation(),
      quit: () => app.quit(),
    },
  });
}

/** Claude Code over ACP: the adapter runs on the Node inside Electron, in the 工作資料夾 of the 夥伴. */
function createAgent(
  workDir: string,
  settings: SettingsStore,
  mcpServers: () => McpServer[],
  onPermission: PermissionHandler,
  onSession: () => void,
): AcpAgent {
  const adapterDir = path.dirname(require.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
  return new AcpAgent({
    command: process.execPath,
    args: [path.join(adapterDir, "dist", "index.js")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    cwd: workDir,
    mcpServers,
    // CHROME_OPTIONS turns on Claude in Chrome (the 瀏覽器 switch).
    claudeOptions: () => ({ disallowedTools: [...DESKTOP_DISALLOWED_TOOLS], ...CHROME_OPTIONS }),
    onPermission,
    onSession,
    language: () => settings.load().language,
    promptContext: shortcutContext(settings),
  });
}

function createBuddyWindow(settings: SettingsStore): BrowserWindow {
  const win = new BrowserWindow({
    ...BUDDY_SIZE,
    ...startPosition(settings),
    ...BUDDY_WINDOW_STYLE,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  // Transparent parts let clicks through; the page turns this off while the pointer is on the picture.
  win.setIgnoreMouseEvents(true, { forward: true });
  void win.loadFile(path.join(ROOT, "renderer", "buddy.html"));
  return win;
}

/** The saved position if it is still on a screen, otherwise the bottom-right corner of the main screen. */
function startPosition(settings: SettingsStore): { x: number; y: number } {
  const saved = settings.load().position;
  if (saved) {
    const area = screen.getDisplayMatching({ ...saved, ...BUDDY_SIZE }).workArea;
    const visible =
      saved.x + BUDDY_SIZE.width > area.x && saved.x < area.x + area.width && saved.y >= area.y - 20 && saved.y < area.y + area.height - 40;
    if (visible) return saved;
  }
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + area.width - BUDDY_SIZE.width - 24, y: area.y + area.height - BUDDY_SIZE.height - 24 };
}

function wireDrag(settings: SettingsStore) {
  let origin: { mouseX: number; mouseY: number; winX: number; winY: number } | null = null;
  ipcMain.on("buddy:drag-start", (_e, mouseX: number, mouseY: number) => {
    if (!buddyWindow) return;
    const [winX, winY] = buddyWindow.getPosition() as [number, number];
    origin = { mouseX, mouseY, winX, winY };
  });
  ipcMain.on("buddy:drag-move", (_e, mouseX: number, mouseY: number) => {
    if (!buddyWindow || !origin) return;
    buddyWindow.setBounds({ x: origin.winX + mouseX - origin.mouseX, y: origin.winY + mouseY - origin.mouseY, ...BUDDY_SIZE });
  });
  ipcMain.on("buddy:drag-end", () => {
    origin = null;
    if (!buddyWindow) return;
    const [x, y] = buddyWindow.getPosition() as [number, number];
    settings.update({ position: { x, y } });
  });
}

function openSettings(title: string) {
  if (settingsWindow) return settingsWindow.focus();
  settingsWindow = new BrowserWindow({
    width: 460,
    height: 760,
    title,
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  void settingsWindow.loadFile(path.join(ROOT, "renderer", "settings.html"));
  settingsWindow.on("closed", () => (settingsWindow = null));
}

// The 夥伴 lives in the tray: closing the settings window must not quit the app.
app.on("window-all-closed", () => {});
