// The 夥伴's own text: fixed sentences, error messages, menus and the settings window. It is always 繁體中文:
// the 夥伴語言 changes only 聽寫 and what Claude Code says in a 指令 (GLOSSARY).
// Not here: the 夥伴 tab group name 「夥伴 時:分」 and the zh-TW Chrome text (buddy-tab.ts); the words that the
// teacher says (呼叫詞, 結尾口令, 插話, 確認點 answers); the text for Claude Code.

import type { PermissionSwitch } from "./permissions";
import type { Sentence } from "./ports";
import { DEFAULT_LANGUAGE, type BuddyLanguage } from "./language";
import type { ConfirmedAction } from "./teacher-question";

/** A sentence of the 夥伴's own text: it is 繁體中文 in every 夥伴語言. */
export const ownSentence = (text: string): Sentence => ({ text, language: DEFAULT_LANGUAGE });

const ACTION_NAMES: Record<ConfirmedAction, string> = { pay: "付款", send: "送出", delete: "刪除", close: "關閉" };
const actionNames = (actions: readonly ConfirmedAction[]) => actions.map((action) => ACTION_NAMES[action]).join("、");

/** The 夥伴's own text. */
export const TEXT = {
  /** The product name: tray tooltip, dialog titles. */
  name: "夥伴",
  settingsTitle: "夥伴設定",
  // ---- fixed sentences of the 夥伴核心 ----
  stillStarting: "我還在準備，請稍等一下。",
  stopped: "已經停下來了。",
  /** The 指令紀錄 error of a cancelled 指令. */
  cancelled: "已取消",
  newConversationDone: "好，開始新的對話。",
  wakeKeyLost: "喚醒鍵停止運作了，請重新啟動夥伴。",
  earphoneKeyLost: "耳機鍵停止運作了，請重新啟動夥伴。",
  switchQuestion: "要中止目前的工作，改做新的指令嗎？",
  /** The words of 隱私模式. */
  privateDone: "完成",
  privateFailed: "失敗",
  /** The result when Claude Code says nothing after its last tool call. The 夥伴核心 says it. */
  emptyResult: "完成了。",
  /** The translation of a 聽寫 failed or took too long, so the 夥伴 pasted the words as heard. */
  translationFailed: "翻譯失敗，已貼上原文",
  permissionLabels: {
    commands: "執行指令（Bash、PowerShell）",
    files: "修改檔案",
    desktop: "操作畫面（agent-desktop）",
    browser: "瀏覽器（Claude in Chrome、顯示夥伴分頁、加入夥伴分頁）",
    web: "上網（網路搜尋、讀取網頁）",
  } satisfies Record<PermissionSwitch, string>,
  /** The 確認點 question when a switched-off 權限開關 is needed. */
  permissionQuestion: (label: string) => `「${label}」被關掉了，要臨時允許一次嗎？`,
  unknownTool: "這個工具",
  // ---- 通話 (新版) ----
  connecting: "正在接通…",
  inCall: (time: string) => `通話中 ${time}`,
  /** The 前台 says it when a 派工 has no words, or when an echo can have hidden a part of them. */
  sayAgain: "我沒有聽清楚，請再說一次。",
  /** The same, when the 派工 can also be for the sentence before it. The teacher must not say that one again: it would run twice. */
  sayOnlyNew: "前一件事我收到了，不用再說。如果是別的事，請再說一次。",
  /** The 通話 ended before the words of a 派工 were complete. */
  lastWordsLost: "最後那句話沒有聽完，所以沒有做。",
  // After `stopped`: how far the 指令 was, and what comes now. They never say that a step is undone.
  stoppedAt: (narration: string) => `停在這一步：${narration}`,
  stoppedAfterSteps: (steps: number) => `做到第 ${steps} 步。`,
  stoppedBeforeStart: "還沒有做任何一步。",
  stoppedBeforeAddition: "補充的部分還沒有開始做。",
  stoppedQueue: (count: number) => `排隊的 ${count} 件也不做了。`,
  nextCommand: (words: string) => `接著做：${words}`,
  /** In the bubble: more results wait for the next 通話. */
  moreReports: (count: number) => `另外有 ${count} 件結果等著告訴你`,
  /** A question, or a result that waits, and its 指令. A long 指令 must not push the question out of what the 前台 can get. `language`: that of the question, when a 組長 asks it. */
  questionAbout: (command: string, question: string, language: BuddyLanguage = DEFAULT_LANGUAGE) => {
    const name = command.length > 30 ? `${command.slice(0, 30)}…` : command;
    return language === "en" ? `About “${name}”: ${question}` : `關於「${name}」：${question}`;
  },
  /** Before the question again: the 前台 talked, but gave no 派工. */
  noAnswerYet: "我還沒有收到你的回答。",
  // ---- for Claude Code ----
  /** Why the 工具關卡 did not let a step run. */
  earlierStepFailed: "夥伴擋住這一步：同一批前面的步驟沒有做成。先看前面的結果，再決定怎麼做。",
  afterAskTeacher: "夥伴擋住這一步：同一批前面有問老師。先讀老師的回答，再決定要不要做；還要做的話，再呼叫一次。",
  stepsStopped: "夥伴擋住這一步：老師停掉了這個指令，或指令已經結束。",
  /** `missing`: the kinds without a 同意. Only the 新版 of now has ask_teacher. A 組員 tells the 組長. */
  needsConsent: (missing: readonly ConfirmedAction[]) =>
    `夥伴擋住這一步，所以沒有做：它會${actionNames(missing)}，而老師還沒有同意。` +
    "你有 mcp__vans__ask_teacher 時，用它（kind: \"confirm\"）問老師，並填 action；有好幾類時，每一類問一次。" +
    "沒有這個工具時，停下來告訴組長，請組長先問老師。老師同意以後，再做一次同一步。不要換別的方法做這件事。",
  onlyLeaderRegisters: "夥伴擋住這一步：組員不能登記同意。停下來告訴組長要做什麼，請組長先問老師。",
  /** What the 組長 reads after it registered a 同意. */
  consentRegistered: (actions: readonly ConfirmedAction[]) => `已經登記：這個組員可以${actionNames(actions)}。`,
  /** After `stopped`. `far`: how far this 組員 was. */
  stoppedThing: (thing: string, far: string) => (thing ? `「${thing}」${far}` : far),
  // For the 組長 and its 組員 (ADR 0012).
  /** One 組員 that was stopped. `member`: null when it did not start yet. `tools`: what it used at the stop. */
  stoppedMember: (thing: string, member: string | null, far: string, tools: string[]) =>
    `${thing ? `「${thing}」` : ""}（${member === null ? "還沒開始的組員" : `組員 ${member}`}）${far}${tools.length ? `停的時候正在用 ${tools.join("、")}，這一步可能只做了一半。` : ""}`,
  /** `which`: what was stopped. "other": Claude Code stopped it itself. `stopped`: from stoppedMember. `heard`: the teacher got the same. */
  stopNotice: (which: "one" | "all" | "other", stopped: string[], heard: boolean, note: string) =>
    `【夥伴通知。${which === "other" ? "有組員被停掉了" : "老師說停，夥伴已經停了"}：${stopped.join("") || "還沒有組員在做。"}` +
    "做完的步驟沒有復原。停掉的組員不能再叫回來，它的問題和登記也沒有了。" +
    (which === "all" ? "老師以前說的、還沒做的事和還在等的問題也都停了，不要再做，也不要再問。" : "其他的事照樣做。") +
    note +
    `${heard ? "夥伴已經告訴老師停在哪裡，不用再說。" : ""}】`,
  /** After stoppedThing: these go on. */
  othersGoOn: (things: string[]) => `${things.map((thing) => `「${thing}」`).join("、")}還在做。`,
  /** Several 組員 work and none has the 畫面, or with `waiting` none works and several wait for an answer. `about`: the newest message. */
  stopWhich: (things: string[], about: number, waiting: boolean) =>
    `【夥伴通知。老師說停，但是有好幾件${waiting ? "在等老師回答" : "在做，而且都沒有用畫面"}，所以夥伴一件都沒有停：${things.join("、")}。老師以前的同意都不算了，夥伴也取消了登記。不要照以前的回答再登記，也不要照它回答權限請求。老師說了新的話，而且同意時，才能再登記；老師沒有說到的，用 say（question）再問。不需要同意的步驟照樣做。老師的話已經說出是哪一件時，直接用 stop_member 停它。不然馬上用 say（question，about ${about}）問老師要停哪一件，這次可以插在別的問題前面。】`,
  /** One of `things` in stopWhich. */
  memberAtWork: (thing: string, member: string | null) => `${thing ? `「${thing}」` : ""}（${member === null ? "還沒開始的組員" : `組員 ${member}`}）`,
  /** After questionAsked: this question had no answer yet. */
  questionPutOff: (question: string, about: number) => `第 ${about} 則的問題「${question}」還沒有回答，所以這一題回答以後，再問一次。`,
  /** The answer to stop_member. `stopped`: from stoppedMember. `heard`: the teacher heard where it stopped. */
  stoppedByLeader: (stopped: string, heard: boolean, note: string) =>
    `已經停掉：${stopped}做完的步驟沒有復原。這個組員不能再叫回來，它的問題和登記也沒有了。${heard ? "夥伴已經告訴老師停在哪裡，不用再說。" : ""}${note}`,
  noSuchMember: (id: string) => `沒有停：沒有組員 ${id}。用 Agent 給你的 agentId 再試一次。`,
  memberStoppedBefore: "這個組員以前就停掉了，不用再停。",
  memberIsDone: "沒有停：這個組員已經做完了，沒有事可以停。做完的步驟不會復原。",
  useStopMember: "夥伴擋住這一步：停組員要用 mcp__vans__stop_member，不要用 TaskStop。",
  memberCannotStop: "夥伴擋住這一步：組員不能停掉組員。有需要時告訴組長。",
  leaderStopped: "夥伴擋住這一步：老師說停。這一輪先結束，不要再做。",
  memberStopped: "夥伴擋住這一步：這個組員已經停掉，不能再叫回來。老師要接著做時，用 Agent 開新的組員，告訴它做到哪裡。",
  /** The last line of each message for the 組長. `words`: the teacher said something new in it. */
  messageAbout: (n: number, reason: "dispatch" | "answered" | "rest", words: boolean) =>
    `【第 ${n} 則。${{ dispatch: `派工：前台認為現在有事要做${words ? "" : "，但是老師沒有新的字"}`, answered: "沒有派工：前台回應了老師", rest: "上一句晚到的後半" }[reason]}】`,
  /** In place of 「老師」 while a question is open: the 前台 still spoke then, so maybe the teacher did not hear all of it. */
  teacherTooEarly: "老師（前台還在說話時）",
  saidIt: "已經交給前台念。",
  questionAsked: "已經交給前台念。老師說話以後，你會收到新的訊息，所以這一輪先結束。",
  /** The answer to a question without a 通話. */
  questionKept: "現在沒有通話，所以還沒有念。夥伴會告訴老師有問題，下次通話開始時先念。10 分鐘照算。老師回答以後，你會收到新的訊息，所以這一輪先結束。",
  questionNeedsThing: "沒有念：問題要填 thing，用幾個字說是哪一件事，例如「寄成績單」。填好再說一次。",
  questionHeld: "沒有念：老師又說了新的話，你還沒看到。這一輪先結束，新的話馬上會給你。看完再決定還要不要問。",
  /** `newest`: the number of the newest message. A wrong `read` gives this too, and then no new message comes. */
  questionUnread: (newest: number) =>
    `沒有念：最新的是第 ${newest} 則，和你填的 read 不一樣。還沒看到它時，這一輪先結束，它馬上會給你。看完再決定還要不要問。已經看過時，把 read 改成 ${newest} 再說一次。`,
  /** `about`: the number of the message that the open question belongs to. */
  questionWaits: (question: string, about: number) =>
    `沒有念：「${question}」還在等老師回答，一次只問一個。不要重問。老師已經回答時，先把第 ${about} 則的事說完或做下去，再問別的。那個問題填過 member 時，說完那件事也要填同一個 member。`,
  questionTimeout: (question: string, about: number) =>
    `【夥伴通知。第 ${about} 則的問題「${question}」過了 10 分鐘，老師沒有回答，所以當作不同意。不要做那一步，也不要再問。用 say（done，about ${about}）告訴老師沒有做。老師其實回答過時，不用理這則。】`,
  /** `question`: from permissionQuestion(). `step`: what the 組員 wants to do. */
  permissionNeeded: (request: number, member: string, step: string, question: string, note: string) =>
    `【夥伴通知。權限請求 ${request}：組員 ${member} 停在這一步等老師：${step}。${question}先用 say（question）問老師，說出這一步要做什麼。讀了老師的回答，再用 answer_permission（request ${request}）回答。問的時候，member 填 ${member}。${note}】`,
  permissionNotAsked: "沒有允許：你還沒有問老師，或老師在問題以後還沒有說話。先用 say（question）問，等老師回答。不能代替老師回答。",
  permissionGone: (request: number) => `沒有權限請求 ${request}：已經回答過、等太久，或組員不需要了。`,
  /** The step uses the 畫面, 3 others work, or the 組長 did not finish the last words of a 通話. So it does not run at once. */
  permissionLater: (member: string) =>
    `老師的同意已經記下，但是組員 ${member} 這一次先不做，因為它等老師的時候，視窗的內容可能變了，別的事還在做，或老師掛斷前又說了話。用 SendMessage 叫它再做一次同一步；那一步用到視窗時，先重新讀取視窗。內容和老師同意的一樣時才做，不用再問老師。不一樣時，要它停下來告訴你。`,
  /** Without names: the 夥伴 knows only what the 組長 called a thing when it had to wait, and that can be old. */
  placeFree: "現在有空位。還有排隊的事沒有派過，而且老師還要做時，現在派一件。已經派過的，或老師取消的，不要再派。",
  /** After questionAsked. */
  consentsGone: "問老師以前登記的同意已經取消。老師這次同意時，再用 register_consent 登記一次。問的是別件事時，也把原來那件事再登記一次，不用再問老師。",
  /** The teacher said something that the 組長 did not read or did not settle. So what the teacher agreed to before does not count. `why`: one of the texts below. */
  agreedGone: (why: string) =>
    `【夥伴通知。${why}所以老師以前的同意都不算了，夥伴也取消了登記。不要照以前的回答再登記。還要付款、送出、刪除、關閉，或還有權限請求時，先用 say（question）再問老師。不需要同意的步驟照樣做。】`,
  /** The 組長 wants to register a 同意 after that, and the teacher said nothing new. */
  cannotRegister: (why: string) => `夥伴擋住這一步，所以沒有登記：${why}以前的同意都不算了。先用 say（question）再問老師，老師回答以後才登記。`,
  wordsLost: (words: string) => `老師說了「${words}」，但是 Claude Code 出錯，你可能沒有讀到。`,
  /** stopWhich did not reach the 組長. */
  stopLost: "老師說停，但是有好幾件事，夥伴不知道要停哪一件，所以一件都沒有停；Claude Code 又出錯，你可能沒有讀到通知。",
  /** After stopWhich, until the teacher says something new. */
  stopUnanswered: "老師說停，但是夥伴不知道要停哪一件，老師也還沒有說新的話。",
  permissionAnswered: (agree: boolean) => (agree ? "已經允許這一次，組員會接著做。" : "已經告訴組員不能做這一步。"),
  noSuchMessage: (about: number, last: number) => `沒有念：沒有第 ${about} 則，最新的是第 ${last} 則。用對的編號再說一次。`,
  /** 開新對話 came, so nobody wants it any more. */
  oldConversation: "沒有念：老師開了新的對話，那是以前的事，已經停了。不用重說。如果是編號填錯，用這個對話裡的編號再說一次。",
  startSaidBefore: "沒有念：這一則已經說過開始了。不要重說，等做完再說結果。",
  callIsOver: "沒有念：現在沒有通話，所以這句話也不會留下來。它是結果時，改用 done 再說一次；要問老師時，用 question。其他的不用重說。",
  /** The answer to a result without a 通話. */
  resultKept: "現在沒有通話，所以還沒有念。夥伴已經記下這個結果，會告訴老師有事，下次通話開始時先念。不用重說。",
  /** The name of a thing when the 組長 and the 逐字稿 give none. */
  someThing: "你交代的事",
  someThingEnglish: "what you asked for",
  frontAnswered: (words: string) => `沒有念：前台已經回答了「${words}」。意思對就不要再說。它說錯了，或沒有回答到老師，才再說一次。`,
  onlyMembersWork: "夥伴擋住這一步：組長不自己做事。用 Agent 派一個組員去做。",
  membersFull: "夥伴擋住這一步：已經有 3 件事在做，所以這件事先排隊。夥伴會告訴老師它在排隊，你不用說。記住它，有一件做完、停掉或在等老師回答時，再派一次。",
  /** For the 前台. */
  thingWaits: (thing: string) => `${thing ? `「${thing}」` : "這件事"}等前面的事做完再做。`,
  readFirst: "夥伴擋住這一步，所以沒有做：你離開過畫面，或老師剛回答，視窗的內容可能變了。先用 desktop_snapshot、desktop_find 或 desktop_screenshot 重新讀取視窗，再做一次。內容和老師同意的不一樣時，不要做，停下來告訴組長。",
  readMessageFirst: "夥伴擋住這一步，所以沒有做：老師又說了話，組長剛剛傳了新的訊息給你，你還沒有看到。先看那則訊息，再決定這一步還要不要做；還要做的話，再呼叫一次。",
  lookFirst: "夥伴擋住這一步，所以沒有做：你在同一批裡才重新讀取視窗，還沒有看到結果。先看讀取的結果。內容和老師同意的一樣時，再做一次；不一樣時，不要做，停下來告訴組長。",
  waitedTooLong: "夥伴擋住這一步，所以沒有做：它等了 9 分鐘還沒有輪到，因為別的事還在做。不是做不到。再呼叫一次同一步，繼續等。不要換別的方法做。",
  memberCannotSpeak: "夥伴擋住這一步：組員不能對老師說話。做完或要問老師時，停下來告訴組長。",
  memberCannotPermit: "夥伴擋住這一步：組員不能回答權限請求。等組長問老師。",
  questionNotAsked: "沒有問老師：確認點要填 action。填好再問一次。不是付款、送出、刪除或關閉時，用 kind: \"ask_back\" 問。",
  stepTooLate: "夥伴擋住這一步：它等太久，或這一批已經結束。",
  /** A 補充 in the same session. Other 指令 can be between it and its own 指令, so it names that one. */
  addition: (goal: string, text: string) => `這是對「${goal}」的補充，不是新的指令：${text}`,
  /** Claude Code stopped after a step that did not work, and did not say why. */
  stepNotDone: "有一步沒有做成，也沒有說明原因。",
  /** Claude Code must not work without the 工具關卡, so it does not start. */
  toolGateNotStarted: "夥伴的工具關卡沒有啟動，請重新啟動夥伴。",
  /** Nobody knows if the slide changed, so the 夥伴 does not try again. */
  pageNotTurned: "PowerPoint 沒有正常回應，投影片可能沒有換頁。請看一下畫面。",
  inCallWith: (time: string, work: string) => `通話中 ${time}｜${work}`,
  /** `next`: the first 指令 that waits. `more`: how many wait after it. */
  workAndQueue: (work: string, next: string, more: number) => `${work}｜等前面那件事：${next}${more ? `（後面還有 ${more} 件）` : ""}`,
  callTooSlow: "10 秒內沒有接通，已經停止。請檢查網路，再按一下試試。",
  callNoNetwork: "連不到 router，請檢查網路。",
  callNoMicrophone: "麥克風打不開，不能通話。請檢查麥克風。",
  callNotOpened: "通話沒有打開，請再按一下試試。",
  callLost: "通話中斷了。要繼續時，請再按一下。",
  callExpired: "這次通話到了 OpenAI 的時間上限，已經結束。要繼續時，請再按一下。",
  callSlept: "電腦剛才睡眠，所以通話結束了。要繼續時，請再按一下。",
  callNotReported: "已經 45 秒沒辦法確認連線，所以結束通話了。請檢查網路，再按一下。",
  callKeyInvalid: "API Key 無效，請在設定輸入正確的。",
  callKeyExpired: "這個 API Key 過期了，請在設定輸入新的。",
  callKeyNotStarted: "這個 API Key 還不能用，要等到它的開始時間。",
  callKeyNoHolder: "這個 API Key 沒有持有人，不能通話。請換一個。",
  callNoModel: "這個 API Key 沒有勾選即時對話（Live）的模型，不能通話。請到 router 勾選。",
  callNotSetUp: "router 的通話功能還沒設定好，現在不能通話。",
  callRouterKeyRefused: "OpenAI 不接受 router 的金鑰，現在不能通話。",
  callUserLimit: "你這個月的通話分鐘數用完了，下個月才能再通話。",
  /** The router ended the 通話, and did not say if the limit of the person or of the site was reached. */
  callMinutesUsed: "這個月的通話分鐘數用完了，下個月才能再通話。",
  callSiteLimit: "全站這個月的通話分鐘數用完了，下個月才能再通話。",
  callTooOften: "請等一下再按",
  /** `code`: the code of OpenAI, for example insufficient_quota. */
  callOpenAiRefused: (code: string) => `OpenAI 沒有接受這個通話（${code}）。`,
  callRouterError: (status: number) => `router 出錯（${status}），請再按一下試試。`,
  /** `limit`: the limit of this person, or null when there is none. */
  liveUsage: (minutes: number, limit: number | null) => `本月用了 ${minutes} 換算分鐘，${limit === null ? "沒有個人的上限" : `上限是 ${limit} 分鐘`}。`,
  liveUsageRefused: (reason: string) => `讀不到本月用量：${reason}`,
  liveUsageUnknown: "讀不到本月用量。請檢查網路，再打開設定看看。",
  // ---- error messages ----
  desktopUnavailable: (error: string) => `agent-desktop 無法使用，夥伴不能操作畫面：${error}`,
  claudeCodeFailed: (reason: string) => `Claude Code 連線失敗：${reason}`,
  claudeCodeError: (failure: string) => `Claude Code 出錯：${failure}`,
  newConversationFailed: (reason: string) => `開新對話失敗：${reason}`,
  claudeCodeNotReady: "Claude Code 還沒準備好",
  claudeCodeCannotStart: (message: string) => `Claude Code 無法啟動：${message}`,
  claudeCodeExited: (code: number | null) => `Claude Code 已結束（代碼 ${code}）`,
  notLoggedIn: "Claude 還沒登入。請在終端機執行 claude 並登入一次。",
  claudeCodeNotRunning: "Claude Code 沒有在執行",
  noAgentDesktop: "找不到 agent-desktop 程式，請重新安裝夥伴（npm install）。",
  noDesktopSession: "agent-desktop 沒有建立 session。",
  agentDesktopCannotStart: (message: string) => `agent-desktop 無法啟動：${message}`,
  agentDesktopError: (message: string) => `agent-desktop 出錯：${message}`,
  agentDesktopNoAnswer: (code: number | null) => `agent-desktop 沒有回應（代碼 ${code}）`,
  noApiKey: "沒有 API Key。請在設定輸入 Classroom API Key，或設定環境變數 VCR_API_KEY。",
  routerTimeout: (seconds: number) => `router 逾時：${seconds} 秒沒有回應`,
  routerStatus: (status: number, body: string) => `router 回應 ${status}：${body}`,
  translationNotJson: "router 的翻譯回覆不是 JSON",
  emptyTranslation: "router 的翻譯回覆沒有譯文",
  judgmentNotJson: "router 的判斷回覆不是 JSON",
  dispatchNotJson: "router 的派工回覆不是 JSON",
  noDispatch: "router 的派工回覆沒有指令",
  noVerdict: "router 的判斷回覆不是 agree、disagree 或 unclear",
  emptyCallWords: "呼叫詞不能是空的，請至少填一個。",
  endPhraseTwice: (word: string) => `「${word}」放在兩個結尾口令裡，請只放在一個。`,
  noEncryption: "這台電腦不能加密儲存金鑰，請改用環境變數 VCR_API_KEY。",
  startFailed: "夥伴無法啟動",
  cannotCreateFolder: (folder: string, message: string) => `夥伴無法建立資料夾 ${folder}。\n${message}`,
  // ---- menus and dialogs ----
  menu: { stopAll: "全部停止", settings: "設定", privacyMode: "隱私模式", newConversation: "開新對話", quit: "結束" },
  pickPicture: "選擇夥伴的圖案",
  pngPictures: "PNG 圖片",
  /**
   * The text of the settings window (renderer/settings.js). Plain strings only, so that it can go through IPC.
   * `html` fills the elements with the same `data-text` key. `{name}` in a string is a value that the page puts in.
   */
  settingsWindow: {
    html: {
      title: "夥伴設定",
      loading: "讀取中…",
      keyLabel: "輸入新的金鑰（加密存在這台電腦）",
      save: "儲存",
      newVersionTitle: "新版",
      newVersion: " 新版（通話）",
      newVersionHint: "打開後，按一下喚醒鍵、耳機鍵或夥伴圖案就開始通話。再按一下喚醒鍵或夥伴圖案就結束。按住喚醒鍵說話，或按兩下耳機鍵，是聽寫，不用說呼叫詞。改了以後，重新開啟夥伴才生效。",
      callVoice: "夥伴的聲音",
      callVoiceBailin: "中文女聲",
      callVoiceTanyang: "中文男聲",
      callVoiceMarin: "OpenAI 預設的聲音（講中文可能有口音）",
      callVoiceHint: "新版（通話）用的聲音。從下一次通話開始生效，正在進行的通話不會變。",
      wakeKeyTitle: "喚醒鍵",
      wakeKeyHint: "按住說話、放開結束，或短按一下、說完自動結束。以呼叫詞開頭是指令，其他的話打到游標位置。說的是另一種語言時，夥伴先翻成夥伴語言再打。",
      detect: "偵測按鍵",
      useKey: "設成喚醒鍵",
      clearKey: "取消喚醒鍵",
      earphoneKey: " 用耳機鍵喚醒夥伴",
      earphoneKeyHint: "開啟後，YouTube 等播放器收不到耳機和鍵盤的播放鍵。",
      desktopTitle: "操作畫面",
      cursorOverlay: " 夥伴操作畫面時顯示虛擬游標（cursor overlay）",
      languageTitle: "夥伴語言",
      languageHint: "聽寫會翻成這個語言。呼叫詞和結尾口令照你說的原文判斷，兩種語言都可以。",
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
    seconds: "{seconds} 秒",
    noCommands: "還沒有指令。",
    narration: "旁白「{text}」",
    addition: "補充「{text}」",
    error: "錯誤：{error}（{time}）",
    result: "結果：{result}（{time}）",
    working: "處理中…",
    slots: { main: "主圖案", idle: "待命", listening: "聽取中", processing: "處理中", confirming: "確認中", error: "出錯" },
    defaultPicture: "預設（法鬥超人）",
    useMainPicture: "使用主圖案",
    pickPng: "選擇 PNG",
    clear: "清除",
  },
};

/** The text of the settings window. */
export type SettingsText = typeof TEXT.settingsWindow;
