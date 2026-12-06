// The 夥伴's own text: fixed sentences, error messages, menus and the pages, for each 夥伴語言.
// Not here: the 夥伴 tab group name 「夥伴 時:分」 and the zh-TW Chrome text (buddy-tab.ts), because they do not
// follow the 夥伴語言; the words that the teacher says (呼叫詞, 結尾口令, 插話, 確認點 answers); the text for Claude Code.

import type { PermissionSwitch } from "./permissions";

/** The 夥伴語言: 繁體中文 or English. */
export const BUDDY_LANGUAGES = ["zh-TW", "en"] as const;
export type BuddyLanguage = (typeof BUDDY_LANGUAGES)[number];

export const DEFAULT_LANGUAGE: BuddyLanguage = "zh-TW";

/** A saved or sent value as a 夥伴語言, or undefined when it is not one. */
export function knownLanguage(value: unknown): BuddyLanguage | undefined {
  return BUDDY_LANGUAGES.find((language) => language === value);
}

/** A saved or sent value as a 夥伴語言. Anything else (an old settings file, a bad value) is 繁體中文. */
export function cleanLanguage(value: unknown): BuddyLanguage {
  return knownLanguage(value) ?? DEFAULT_LANGUAGE;
}

/**
 * The text of the pages (renderer/). Plain strings only, so that it can go through IPC.
 * `{name}` in a string is a value that the page puts in.
 */
export interface PageText {
  /** The `lang` of the pages, for example zh-Hant. */
  lang: string;
  /** The 夥伴 page. */
  buddy: {
    title: string;
    pictureAlt: string;
    /** The badge while Claude Code starts. */
    starting: string;
  };
  /** The settings window. `html` fills the elements with the same `data-text` key. */
  settings: {
    html: Record<string, string>;
    keySource: { env: string; stored: string; none: string };
    keySaved: string;
    noWakeKey: string;
    keyNames: { space: string; period: string };
    wakeKey: string;
    detect: string;
    stopDetect: string;
    detecting: string;
    lastSeen: string;
    heardWordsSaved: string;
    shortcutName: string;
    shortcutTarget: string;
    remove: string;
    shortcutsSaved: string;
    timeLocale: string;
    seconds: string;
    noCommands: string;
    narration: string;
    error: string;
    result: string;
    working: string;
    slots: Record<"main" | "idle" | "listening" | "processing" | "confirming" | "error", string>;
    defaultPicture: string;
    useMainPicture: string;
    pickPng: string;
    clear: string;
  };
}

export interface BuddyText {
  /** The product name: tray tooltip, dialog titles. */
  name: string;
  settingsTitle: string;
  // ---- fixed sentences of the 夥伴核心 ----
  stillStarting: string;
  stopped: string;
  /** The 指令紀錄 error of a cancelled 指令. */
  cancelled: string;
  newConversationDone: string;
  wakeKeyLost: string;
  earphoneKeyLost: string;
  switchQuestion: string;
  /** The words of 隱私模式. */
  privateDone: string;
  privateFailed: string;
  /** The result when Claude Code says nothing after its last tool call. */
  emptyResult: string;
  permissionLabels: Record<PermissionSwitch, string>;
  /** The 確認點 question when a switched-off 權限開關 is needed. */
  permissionQuestion: (label: string) => string;
  unknownTool: string;
  // ---- error messages ----
  desktopUnavailable: (error: string) => string;
  claudeCodeFailed: (reason: string) => string;
  claudeCodeError: (failure: string) => string;
  newConversationFailed: (reason: string) => string;
  claudeCodeNotReady: string;
  claudeCodeCannotStart: (message: string) => string;
  claudeCodeExited: (code: number | null) => string;
  notLoggedIn: string;
  claudeCodeNotRunning: string;
  noAgentDesktop: string;
  noDesktopSession: string;
  agentDesktopCannotStart: (message: string) => string;
  agentDesktopError: (message: string) => string;
  agentDesktopNoAnswer: (code: number | null) => string;
  noApiKey: string;
  routerTimeout: (seconds: number) => string;
  routerStatus: (status: number, body: string) => string;
  emptyCallWords: string;
  endPhraseTwice: (word: string) => string;
  noEncryption: string;
  startFailed: string;
  cannotCreateFolder: (folder: string, message: string) => string;
  // ---- menus and dialogs ----
  menu: { settings: string; privacyMode: string; newConversation: string; quit: string };
  pickPicture: string;
  pngPictures: string;
  pages: PageText;
}

const ZH_TW: BuddyText = {
  name: "夥伴",
  settingsTitle: "夥伴設定",
  stillStarting: "我還在準備，請稍等一下。",
  stopped: "已經停下來了。",
  cancelled: "已取消",
  newConversationDone: "好，開始新的對話。",
  wakeKeyLost: "喚醒鍵停止運作了，請重新啟動夥伴。",
  earphoneKeyLost: "耳機鍵停止運作了，請重新啟動夥伴。",
  switchQuestion: "要中止目前的工作，改做新的指令嗎？",
  privateDone: "完成",
  privateFailed: "失敗",
  emptyResult: "完成了。",
  permissionLabels: {
    commands: "執行指令（Bash、PowerShell）",
    files: "修改檔案",
    desktop: "操作畫面（agent-desktop）",
    browser: "瀏覽器（Claude in Chrome、顯示夥伴分頁、加入夥伴分頁）",
    web: "上網（網路搜尋、讀取網頁）",
  },
  permissionQuestion: (label) => `「${label}」被關掉了，要臨時允許一次嗎？`,
  unknownTool: "這個工具",
  desktopUnavailable: (error) => `agent-desktop 無法使用，夥伴不能操作畫面：${error}`,
  claudeCodeFailed: (reason) => `Claude Code 連線失敗：${reason}`,
  claudeCodeError: (failure) => `Claude Code 出錯：${failure}`,
  newConversationFailed: (reason) => `開新對話失敗：${reason}`,
  claudeCodeNotReady: "Claude Code 還沒準備好",
  claudeCodeCannotStart: (message) => `Claude Code 無法啟動：${message}`,
  claudeCodeExited: (code) => `Claude Code 已結束（代碼 ${code}）`,
  notLoggedIn: "Claude 還沒登入。請在終端機執行 claude 並登入一次。",
  claudeCodeNotRunning: "Claude Code 沒有在執行",
  noAgentDesktop: "找不到 agent-desktop 程式，請重新安裝夥伴（npm install）。",
  noDesktopSession: "agent-desktop 沒有建立 session。",
  agentDesktopCannotStart: (message) => `agent-desktop 無法啟動：${message}`,
  agentDesktopError: (message) => `agent-desktop 出錯：${message}`,
  agentDesktopNoAnswer: (code) => `agent-desktop 沒有回應（代碼 ${code}）`,
  noApiKey: "沒有 API Key。請在設定輸入 Classroom API Key，或設定環境變數 VCR_API_KEY。",
  routerTimeout: (seconds) => `router 逾時：${seconds} 秒沒有回應`,
  routerStatus: (status, body) => `router 回應 ${status}：${body}`,
  emptyCallWords: "呼叫詞不能是空的，請至少填一個。",
  endPhraseTwice: (word) => `「${word}」放在兩個結尾口令裡，請只放在一個。`,
  noEncryption: "這台電腦不能加密儲存金鑰，請改用環境變數 VCR_API_KEY。",
  startFailed: "夥伴無法啟動",
  cannotCreateFolder: (folder, message) => `夥伴無法建立資料夾 ${folder}。\n${message}`,
  menu: { settings: "設定", privacyMode: "隱私模式", newConversation: "開新對話", quit: "結束" },
  pickPicture: "選擇夥伴的圖案",
  pngPictures: "PNG 圖片",
  pages: {
    lang: "zh-Hant",
    buddy: { title: "夥伴", pictureAlt: "夥伴", starting: "準備中" },
    settings: {
      html: {
        title: "夥伴設定",
        loading: "讀取中…",
        keyLabel: "輸入新的金鑰（加密存在這台電腦）",
        save: "儲存",
        wakeKeyTitle: "喚醒鍵",
        wakeKeyHint: "按住說話、放開結束，或短按一下、說完自動結束。以呼叫詞開頭是指令，其他的話照原文打到游標位置。",
        detect: "偵測按鍵",
        useKey: "設成喚醒鍵",
        clearKey: "取消喚醒鍵",
        earphoneKey: " 用耳機鍵喚醒夥伴",
        earphoneKeyHint: "開啟後，YouTube 等播放器收不到耳機和鍵盤的播放鍵。",
        desktopTitle: "操作畫面",
        cursorOverlay: " 夥伴操作畫面時顯示虛擬游標（cursor overlay）",
        languageTitle: "夥伴語言",
        languageHint: "呼叫詞和結尾口令請用這個語言設定",
        heardWordsTitle: "呼叫詞與結尾口令",
        heardWordsHint:
          "以呼叫詞開頭的話是指令，其他的話是聽寫。聽寫以結尾口令結束時，夥伴做那個動作。結尾口令前面要停頓一下（例如「今天交作業，送出」），否則是內文。每一欄可以填好幾個詞，用逗號分開。結尾口令的欄位清空時，那個動作關閉。從下一次聽取開始生效。",
        callWords: "呼叫詞",
        endSend: "送出（貼上後按 Enter）",
        endNewLine: "換行（貼上後按 Shift+Enter）",
        endClear: "清掉（不貼上）",
        permissionsTitle: "權限開關",
        permissionsHint: "關掉的能力被需要時，夥伴會用確認點問你，可以臨時允許一次。從下一個指令開始生效。",
        shortcutsTitle: "捷徑清單",
        shortcutsHint: "說出名稱，夥伴就直接打開對應的網址或檔案。夥伴不會自己改這份清單。",
        addShortcut: "新增捷徑",
        saveShortcuts: "儲存捷徑",
        outputTitle: "隱私與語音",
        privacyMode: " 隱私模式（對話框與語音只說「完成」或「失敗」）",
        voiceReplies: " 念出一般回覆（確認點的問題一定會念出）",
        picturesTitle: "夥伴的圖案",
        picturesHint: "只能用 PNG。沒有設定圖的狀態使用主圖案。",
        historyTitle: "指令紀錄（最近 20 個，結束夥伴後清空）",
      },
      keySource: {
        env: "目前使用環境變數 VCR_API_KEY。環境變數優先於這裡輸入的金鑰。",
        stored: "目前使用這台電腦上加密儲存的金鑰。",
        none: "還沒有金鑰。請輸入 Classroom API Key。",
      },
      keySaved: "已加密儲存。",
      noWakeKey: "未設定",
      keyNames: { space: "空白鍵", period: "句點" },
      wakeKey: "目前的喚醒鍵：{key}",
      detect: "偵測按鍵",
      stopDetect: "停止偵測",
      detecting: "偵測中…請按簡報筆上的一個按鍵。",
      lastSeen: "最近按下：{key}",
      heardWordsSaved: "已儲存。下一次聽取開始使用。",
      shortcutName: "名稱，例如 課程網站",
      shortcutTarget: "網址或檔案路徑",
      remove: "刪除",
      shortcutsSaved: "已儲存 {count} 個捷徑。",
      timeLocale: "zh-TW",
      seconds: "{seconds} 秒",
      noCommands: "還沒有指令。",
      narration: "旁白「{text}」",
      error: "錯誤：{error}（{time}）",
      result: "結果：{result}（{time}）",
      working: "處理中…",
      slots: { main: "主圖案", idle: "待命", listening: "聽取中", processing: "處理中", confirming: "確認中", error: "出錯" },
      defaultPicture: "預設（法鬥超人）",
      useMainPicture: "使用主圖案",
      pickPng: "選擇 PNG",
      clear: "清除",
    },
  },
};

// Short, plain English: the 夥伴 speaks some of it aloud.
const EN: BuddyText = {
  name: "Buddy",
  settingsTitle: "Buddy settings",
  stillStarting: "I am still getting ready. Please wait.",
  stopped: "Stopped.",
  cancelled: "Cancelled",
  newConversationDone: "OK. A new conversation starts.",
  wakeKeyLost: "The wake key stopped working. Please restart Buddy.",
  earphoneKeyLost: "The earphone key stopped working. Please restart Buddy.",
  switchQuestion: "Stop the current work and do the new command?",
  privateDone: "Done",
  privateFailed: "Failed",
  emptyResult: "Done.",
  permissionLabels: {
    commands: "Run commands (Bash, PowerShell)",
    files: "Change files",
    desktop: "Use the screen (agent-desktop)",
    browser: "Browser (Claude in Chrome, show Buddy tabs, add Buddy tabs)",
    web: "Internet (web search, read web pages)",
  },
  permissionQuestion: (label) => `"${label}" is off. Allow it one time?`,
  unknownTool: "This tool",
  desktopUnavailable: (error) => `agent-desktop does not work, so Buddy cannot use the screen: ${error}`,
  claudeCodeFailed: (reason) => `Cannot connect to Claude Code: ${reason}`,
  claudeCodeError: (failure) => `Claude Code error: ${failure}`,
  newConversationFailed: (reason) => `Cannot start a new conversation: ${reason}`,
  claudeCodeNotReady: "Claude Code is not ready",
  claudeCodeCannotStart: (message) => `Claude Code cannot start: ${message}`,
  claudeCodeExited: (code) => `Claude Code stopped (code ${code})`,
  notLoggedIn: "Claude is not logged in. Run claude in a terminal and log in one time.",
  claudeCodeNotRunning: "Claude Code is not running",
  noAgentDesktop: "Cannot find agent-desktop. Please install Buddy again (npm install).",
  noDesktopSession: "agent-desktop did not make a session.",
  agentDesktopCannotStart: (message) => `agent-desktop cannot start: ${message}`,
  agentDesktopError: (message) => `agent-desktop error: ${message}`,
  agentDesktopNoAnswer: (code) => `agent-desktop did not answer (code ${code})`,
  noApiKey: "No API key. Enter the Classroom API Key in the settings, or set the environment variable VCR_API_KEY.",
  routerTimeout: (seconds) => `The router did not answer in ${seconds} seconds`,
  routerStatus: (status, body) => `The router answered ${status}: ${body}`,
  emptyCallWords: "Enter at least one call word.",
  endPhraseTwice: (word) => `"${word}" is in two end phrases. Put it in one only.`,
  noEncryption: "This computer cannot encrypt the key. Use the environment variable VCR_API_KEY.",
  startFailed: "Buddy cannot start",
  cannotCreateFolder: (folder, message) => `Buddy cannot make the folder ${folder}.\n${message}`,
  menu: { settings: "Settings", privacyMode: "Privacy mode", newConversation: "New conversation", quit: "Quit" },
  pickPicture: "Choose a Buddy picture",
  pngPictures: "PNG pictures",
  pages: {
    lang: "en",
    buddy: { title: "Buddy", pictureAlt: "Buddy", starting: "Starting" },
    settings: {
      html: {
        title: "Buddy settings",
        loading: "Loading…",
        keyLabel: "Enter a new key (encrypted on this computer)",
        save: "Save",
        wakeKeyTitle: "Wake key",
        wakeKeyHint:
          "Hold to talk and release to end, or press once and Buddy stops when you finish. Words that start with a call word are a command. Other words are typed at the cursor as you said them.",
        detect: "Detect a key",
        useKey: "Use as the wake key",
        clearKey: "Remove the wake key",
        earphoneKey: " Wake Buddy with the earphone key",
        earphoneKeyHint: "When this is on, players such as YouTube do not get the play key of the earphones and the keyboard.",
        desktopTitle: "Screen",
        cursorOverlay: " Show a virtual cursor when Buddy uses the screen (cursor overlay)",
        languageTitle: "Buddy language",
        languageHint: "Set the call words and the end phrases in this language",
        heardWordsTitle: "Call words and end phrases",
        heardWordsHint:
          'Words that start with a call word are a command. Buddy types other words at the cursor. When they end with an end phrase, Buddy does that action. Stop a moment before the end phrase (for example "homework is due today, send"), or it is part of the text. Put more than one word in a field with commas between them. Clear an end phrase field to turn that action off. The change starts at the next listening.',
        callWords: "Call words",
        endSend: "Send (paste, then press Enter)",
        endNewLine: "New line (paste, then press Shift+Enter)",
        endClear: "Clear (do not paste)",
        permissionsTitle: "Permission switches",
        permissionsHint: "When Buddy needs a switched-off ability, it asks you. You can allow it one time. The change starts at the next command.",
        shortcutsTitle: "Shortcuts",
        shortcutsHint: "Say a name, and Buddy opens its web address or file. Buddy does not change this list.",
        addShortcut: "Add a shortcut",
        saveShortcuts: "Save the shortcuts",
        outputTitle: "Privacy and voice",
        privacyMode: ' Privacy mode (the bubble and the voice say only "Done" or "Failed")',
        voiceReplies: " Speak the replies (Buddy always speaks its questions)",
        picturesTitle: "Buddy pictures",
        picturesHint: "PNG only. A state with no picture uses the main picture.",
        historyTitle: "Recent commands (last 20, cleared when Buddy quits)",
      },
      keySource: {
        env: "Buddy uses the environment variable VCR_API_KEY. It comes before the key that you enter here.",
        stored: "Buddy uses the key that is encrypted on this computer.",
        none: "There is no key. Enter the Classroom API Key.",
      },
      keySaved: "Saved and encrypted.",
      noWakeKey: "Not set",
      keyNames: { space: "Space", period: "Period" },
      wakeKey: "Wake key: {key}",
      detect: "Detect a key",
      stopDetect: "Stop",
      detecting: "Detecting… Press a key on the presenter.",
      lastSeen: "Last key: {key}",
      heardWordsSaved: "Saved. It starts at the next listening.",
      shortcutName: "Name, for example class site",
      shortcutTarget: "Web address or file path",
      remove: "Remove",
      shortcutsSaved: "Saved {count} shortcuts.",
      timeLocale: "en-US",
      seconds: "{seconds} s",
      noCommands: "No commands yet.",
      narration: 'Said "{text}"',
      error: "Error: {error} ({time})",
      result: "Result: {result} ({time})",
      working: "Working…",
      slots: { main: "Main picture", idle: "Idle", listening: "Listening", processing: "Working", confirming: "Asking", error: "Error" },
      defaultPicture: "Default (French bulldog hero)",
      useMainPicture: "Use the main picture",
      pickPng: "Choose a PNG",
      clear: "Clear",
    },
  },
};

/** The text table, keyed by the 夥伴語言. */
const BUDDY_TEXT: Record<BuddyLanguage, BuddyText> = { "zh-TW": ZH_TW, en: EN };

/** The 夥伴's own text in a 夥伴語言. */
export function buddyText(language: BuddyLanguage = DEFAULT_LANGUAGE): BuddyText {
  return BUDDY_TEXT[language];
}
