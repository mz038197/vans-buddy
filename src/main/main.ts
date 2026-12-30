// Electron shell: wires the 夥伴核心 (src/core) to the real windows, tray, microphone and router.
// No behaviour lives here. Behaviour belongs in src/core/team-buddy.ts.
import { app, BrowserWindow, dialog, ipcMain, nativeImage, powerMonitor, safeStorage, screen, Tray } from "electron";
import { homedir } from "node:os";
import path from "node:path";
import { TeamBuddy } from "../core/team-buddy";
import { TEXT } from "../core/text";
import type { CallBuddyPorts, Clock, MicrophoneEvents } from "../core/ports";
import { AcpAgent, type AcpAgentOptions, type McpServer } from "./acp";
import { loggedAgent } from "./logged-agent";
import { DESKTOP_DISALLOWED_TOOLS } from "./agent-desktop";
import { AgentBrowser, BROWSER_DISALLOWED_TOOLS, findAgentBrowser } from "./agent-browser";
import { BuddyPages, buddyPageTools } from "./buddy-pages";
import { findChrome } from "./desk-system";
import { wireAgentDesktop } from "./agent-desktop-ipc";
import { aiWindowTools } from "./ai-window";
import { wireCalls } from "./call-page";
import { monthlyUsageText } from "./live-usage";
import { commandContext, wireBuddyMcp } from "./buddy-mcp-wiring";
import { buddyGroupName, buddyTabTools } from "./buddy-tab";
import { wireEarphoneKey } from "./earphone-key-ipc";
import { BUDDY_SIZE, previewBounds } from "./preview-bounds";
import { BUDDY_WINDOW_STYLE } from "./look";
import { wireLook } from "./look-ipc";
import { askRulesFile, wirePermissions } from "./permission-ipc";
import { wireHeardWords } from "./heard-words-ipc";
import { wireLanguage } from "./language-ipc";
import { CHROME_OPTIONS } from "./permission-settings";
import { ApiKeyStore, SettingsStore } from "./settings";
import { teamTools } from "./teacher-tools";
import { teamAgentOptions } from "./team-session";
import { RouterTranscriber } from "./transcriber";
import { RouterTranslator } from "./translator";
import { ToolGateHook } from "./tool-gate-hook";
import { wireWakeKey } from "./wake-key-ipc";
import { fileLog } from "./log";
import { PictureClick } from "./picture-click";
import { flashScreen } from "./screen-flash";
import { videoSources } from "./screens";
import { launchHelper } from "./helper-process";
import { PowerPointSlides } from "./slides";
import { clipboardPaste } from "./paste";
import { listOpenWindows } from "./windows";
import { buddyFolderPaths, ensureBuddyFolder } from "./buddy-folder";

const ROOT = path.join(__dirname, "..", "..");
const ICON = path.join(ROOT, "assets", "fadou-superhero.png");
const PRELOAD = path.join(__dirname, "preload.js");
// The 夥伴 window. It fits the 120 px 夥伴圖案, the bubble above it and the 聽取中 glow (--inset in renderer/buddy.css): change them together.
let previewWidth = 0;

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
    dialog.showErrorBox(TEXT.startFailed, TEXT.cannotCreateFolder(folder.root, (err as Error).message));
    app.quit();
    return;
  }
  const log = fileLog(folder.root);
  const settings = new SettingsStore(folder.root);
  const apiKeys = new ApiKeyStore(folder.root, safeStorage);

  buddyWindow = createBuddyWindow(settings);
  const send = (channel: string, value?: unknown) => buddyWindow?.webContents.send(channel, value);

  const clock: Clock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  };
  const desktop = wireAgentDesktop(settings, folder.agentDesktop);
  // The 夥伴 MCP runs in this process. Claude Code gets it at every session/new.
  let vans: McpServer | null = null;
  // The tools of the 組長 reach the 夥伴核心. Claude Code calls them only after buddy.start(), so `buddy` exists then.
  // The pages of the 夥伴 are in its 專用 Chrome (ADR 0013). It stays open when the 夥伴 ends, so nothing closes it here.
  const browser = new AgentBrowser({ exe: findAgentBrowser(), chrome: findChrome(), home: folder.agentBrowser });
  try {
    browser.prepare();
  } catch (err) {
    log(`Agent Browser not prepared: ${(err as Error).message}`);
  }
  const pages = new BuddyPages(browser.command, browser.facts, desktop.command);
  // adopt_tab (VC-14) works in the Chrome of the teacher: fixed agent-desktop steps through the agent-desktop command port.
  // It takes its time limit from the clock. Each 對話 gets its own 夥伴 tab group name, 「夥伴 時:分」 from the time its ACP session started (ADR-0004).
  let groupName = buddyGroupName(clock.now());
  const tabTools = buddyTabTools(desktop.command, clock, () => groupName, pages);
  // The AI 窗 tool, go_to_ai_window (VC-55), moves the real cursor to an AI 窗 in Orca through the same command port.
  const team = () => buddy;
  const mcpReady = wireBuddyMcp(settings, [...teamTools(team), ...buddyPageTools(pages), ...tabTools, ...aiWindowTools(desktop.command)], (file, stopped) => pages.openFile(file, stopped), (call) => team().toolGate.stopSignal(call))
    .then((mcp) => void (vans = mcp.entry()))
    .catch((err) => console.error("夥伴 MCP did not start:", err));
  const toolGate = new ToolGateHook(() => team().toolGate);
  const gateReady = toolGate.start().catch((err) => console.error("工具關卡 did not start:", err));
  app.on("will-quit", () => toolGate.close());
  // agent-desktop (#5), Agent Browser (VC-792) and the 夥伴 MCP (#6) reach every ACP session.
  // 權限開關 (#9): a permission request goes to the 夥伴核心, and the 組長 asks the teacher.
  const agent = createAgent(
    folder.workspace,
    settings,
    () => [...desktop.mcpServers(), ...browser.mcpServers(), ...(vans ? [vans] : [])],
    () => {
      groupName = buddyGroupName(clock.now());
      pages.newConversation();
    },
    teamAgentOptions(team, toolGate.agentOptions, log),
  );
  app.on("will-quit", () => agent.close());
  log("夥伴 started");
  if (copyError) log(`old settings.json not copied: ${copyError.message}`);
  // The page reports when the microphone of the current listening opens or fails (buddy:mic-ready, buddy:mic-failed).
  let microphone: MicrophoneEvents | null = null;
  const slides = new PowerPointSlides(launchHelper(path.join(ROOT, "helpers", "slides.ps1")), clock);
  slides.start();
  app.on("will-quit", () => slides.stop());
  const ports: CallBuddyPorts = {
    clock,
    recorder: {
      start: (mic) => {
        microphone = mic;
        send("buddy:record", true);
      },
      stop: () => send("buddy:record", false),
    },
    transcriber: new RouterTranscriber({ apiKey: () => apiKeys.get() }),
    translator: new RouterTranslator({ apiKey: () => apiKeys.get() }),
    windows: { list: () => listOpenWindows(() => app.getAppMetrics().map((m) => m.pid)) },
    agent: loggedAgent(log, agent),
    desktop,
    permissions: askRulesFile(folder.workspace),
    // 聽寫: agent-desktop sends Ctrl+V as real key input (SendInput) to the window that has the focus.
    paste: clipboardPaste((combo) => desktop.command(["press", combo, "--headed"]).then(() => undefined)),
    log,
    view: {
      setState: (s) => (log(`state ${s}`), send("buddy:state", s)),
      showBubble: (text) => send("buddy:bubble", text),
      hideBubble: () => send("buddy:bubble", null),
      playCue: (cue) => send("buddy:cue", cue),
      setPreviewWidth: resizeBuddy,
      showVideo: (source) => {
        log(source ? `video ${source.name}` : "video off");
        const camera = source?.id.startsWith("camera:");
        if (!camera && previewWidth) resizeBuddy(0);
        send("buddy:video", source && { text: TEXT.sendingVideo(source.name), camera });
        if (source && !camera) flashScreen(source.id);
      },
    },
    call: wireCalls({ apiKey: () => apiKeys.get(), clock, log, voice: settings.callVoice }, (frame) => send("buddy:preview", frame)),
    slides,
    screens: { list: () => videoSources(screen.getAllDisplays(), screen.getPrimaryDisplay().id, (bounds) => screen.dipToScreenRect(null, bounds)) },
  };
  const buddy: TeamBuddy = new TeamBuddy(ports);
  wireWakeKey(ROOT, buddy, settings);
  wireEarphoneKey(ROOT, buddy, settings);
  powerMonitor.on("suspend", () => buddy.computerSleeps());
  powerMonitor.on("resume", () => buddy.computerWoke());
  wirePermissions(settings, buddy);
  wireHeardWords(settings, buddy);
  wireLanguage(settings, buddy);
  // Start Claude Code when the page can show the 準備中 state.
  buddyWindow.webContents.once("did-finish-load", () => void Promise.all([mcpReady, gateReady]).then(() => buddy.start()));

  const picture = new PictureClick(clock, () => buddy.click("picture"), log);
  ipcMain.on("buddy:drag-start", () => picture.pressed());
  ipcMain.on("buddy:click", () => picture.clicked());
  ipcMain.on("buddy:speech-ended", () => buddy.speechEnded());
  ipcMain.on("buddy:mic-ready", () => {
    log("microphone ready");
    microphone?.ready();
  });
  ipcMain.on("buddy:mic-failed", () => {
    log("microphone failed");
    microphone?.failed();
  });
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
  // The settings window (renderer/settings.js) asks for its text.
  ipcMain.handle("text:settings", () => TEXT.settingsWindow);
  ipcMain.handle("settings:call-voice", settings.callVoice);
  ipcMain.handle("settings:set-call-voice", (_e, voice: unknown) => settings.setCallVoice(voice));
  ipcMain.handle("settings:live-usage", () => monthlyUsageText({ apiKey: () => apiKeys.get() }, log));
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
  tray.setToolTip(TEXT.name);
  // The tray and the right click on the picture share one menu (全部停止、傳視訊、設定、隱私模式、開新對話、結束).
  wireLook({
    root: ROOT,
    buddy,
    settings,
    screens: ports.screens,
    buddyWindow,
    tray,
    picture,
    actions: {
      stopAll: () => buddy.stopAll(),
      openSettings,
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
  onSession: () => void,
  /** What makes the session one of a 組長 (teamAgentOptions). */
  core: Partial<AcpAgentOptions>,
): AcpAgent {
  const adapterDir = path.dirname(require.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
  return new AcpAgent({
    ...core,
    command: process.execPath,
    args: [path.join(adapterDir, "dist", "index.js")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    cwd: workDir,
    mcpServers,
    // CHROME_OPTIONS turns on Claude in Chrome (the 瀏覽器 switch).
    claudeOptions: () => {
      const { disallowedTools = [], ...more } = core.claudeOptions?.() ?? {};
      return { disallowedTools: [...DESKTOP_DISALLOWED_TOOLS, ...BROWSER_DISALLOWED_TOOLS, ...(disallowedTools as string[])], ...CHROME_OPTIONS, ...more };
    },
    onSession,
    promptContext: commandContext(settings),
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

function resizeBuddy(width: number) {
  if (!buddyWindow) return;
  previewWidth = width;
  const bounds = buddyWindow.getBounds();
  const area = screen.getDisplayNearestPoint({ x: bounds.x + bounds.width - 108, y: bounds.y + bounds.height - 108 }).workArea;
  buddyWindow.setBounds(previewBounds(bounds, area, width));
}

function wireDrag(settings: SettingsStore) {
  screen.on("display-metrics-changed", () => { if (previewWidth) resizeBuddy(previewWidth); });
  let origin: { mouseX: number; mouseY: number; winX: number; winY: number } | null = null;
  ipcMain.on("buddy:drag-start", (_e, mouseX: number, mouseY: number) => {
    if (!buddyWindow) return;
    const [winX, winY] = buddyWindow.getPosition() as [number, number];
    origin = { mouseX, mouseY, winX, winY };
  });
  ipcMain.on("buddy:drag-move", (_e, mouseX: number, mouseY: number) => {
    if (!buddyWindow || !origin) return;
    const bounds = { ...buddyWindow.getBounds(), x: origin.winX + mouseX - origin.mouseX, y: origin.winY + mouseY - origin.mouseY };
    buddyWindow.setBounds(previewWidth ? previewBounds(bounds, screen.getDisplayNearestPoint({ x: mouseX, y: mouseY }).workArea, previewWidth) : bounds);
  });
  ipcMain.on("buddy:drag-end", () => {
    origin = null;
    if (!buddyWindow) return;
    const bounds = buddyWindow.getBounds();
    const x = bounds.x + bounds.width - BUDDY_SIZE.width;
    const y = bounds.y + bounds.height - BUDDY_SIZE.height;
    settings.update({ position: { x, y } });
  });
}

function openSettings() {
  if (settingsWindow) return settingsWindow.focus();
  settingsWindow = new BrowserWindow({
    width: 460,
    height: 760,
    title: TEXT.settingsTitle,
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  void settingsWindow.loadFile(path.join(ROOT, "renderer", "settings.html"));
  settingsWindow.on("closed", () => (settingsWindow = null));
}

// The 夥伴 lives in the tray: closing the settings window must not quit the app.
app.on("window-all-closed", () => {});
