// Every screen of the trial window, as plain data. All words that Vans reads are here.
// Each screen says: must I do something now, how long is it, and what comes next.
// THROWAWAY code for VC-329. The page renderer/trial.html draws a screen.
import type { ChromeProblem } from "./chrome-sessions";
import { PRESSES_EACH, type Press } from "./earphone-presses";
import type { TrialResult } from "./result";

export const ITEMS = ["A", "B", "C"] as const;
export type Item = (typeof ITEMS)[number];
export type Status = "todo" | "good" | "bad";

export interface Button { id: string; label: string; note?: string; status?: Status; enter?: boolean }

export interface Screen {
  /** Names the screenshot, and tells an old click from a new one. */
  id: string;
  /** 「full」: in the middle. 「slides」: on top of the slide show. 「corner」: small, next to the other windows. */
  layout: "full" | "slides" | "corner";
  /** 「you」: Vans must act. 「auto」: hands off. 「over」: this item ended. */
  hand: "you" | "auto" | "over";
  /** The words on the status strip. */
  strip: string;
  time?: string;
  big: string;
  lines?: string[];
  tone?: "good" | "bad";
  /** A very large number or word, for the countdown and for trial C. */
  huge?: string;
  progress?: { done: number; total: number };
  /** The money of phase 2. It is on each of its screens. */
  money?: string;
  /** A list with one line for each trial of phase 2. */
  table?: { name: string; note: string; words: string; status: Status | "next" }[];
  /** A box for the key. What Vans pastes is hidden, goes to the program one time, and is in no file. */
  secret?: string;
  /** Shows the box that trial A types into. The input method (輸入法) is off for it. */
  typing?: boolean;
  buttons: Button[];
}

const NAMES: Record<Item, string> = { A: "投影片自動換頁", B: "兩個 Claude 一起用 Chrome", C: "AirPods 按鍵" };
const MINUTES: Record<Item, string> = { A: "大約 1 分鐘，最多 2 分鐘", B: "5 到 15 分鐘", C: "大約 4 分鐘" };
const STATUS_WORDS: Record<Status, string> = { todo: "還沒做", good: "成功", bad: "沒成功，要重做" };
const YOU = "現在換你動手";
const AUTO = "現在不用動手";
const BACK: Button = { id: "back", label: "先不做，回到選單" };
const STOP: Button = { id: "stop", label: "停止" };

export function menuScreen(status: Record<Item, Status>): Screen {
  const next = ITEMS.find((i) => status[i] !== "good");
  return {
    id: "menu",
    layout: "full",
    hand: "you",
    strip: YOU,
    big: next ? "要做哪一項？點一下就開始" : "A、B、C 都成功了！接著做「跟新夥伴通話」",
    lines: next ? ["一次只做一項。開始以前會先告訴你要做什麼。"] : ["結果已經自動存好。下一步開始以前，會先告訴你大約花多少錢。"],
    buttons: [
      ...ITEMS.map((i) => ({ id: i, label: `${i}　${NAMES[i]}`, note: `${MINUTES[i]}　${STATUS_WORDS[status[i]]}`, status: status[i], enter: i === next })),
      { id: "T", label: "跟新夥伴通話", note: "要花錢，會先問你", enter: !next },
      { id: "quit", label: "關掉" },
    ],
  };
}

const INTRO: Record<Item, string[]> = {
  A: ["電腦會自己打開投影片、自己換頁、自己打字。", "有兩個螢幕時，投影片會換到另一個螢幕再做一次。", "你只要看著就好。開始後，不要碰鍵盤和滑鼠。"],
  B: ["兩個 Claude 會在你的 Chrome 各開一個測試分頁，自己填字。", "你只要等。開始後，不要用 Chrome，也不要叫夥伴做網頁的事。"],
  C: ["你要按 AirPods 的柄，跟平常暫停音樂一樣。", "先「按一下」20 次，再「按兩下」20 次。", "每一次要按的時候，這個視窗會用大字告訴你。"],
};

export const introScreen = (item: Item): Screen => ({
  id: `${item}-intro`,
  layout: "full",
  hand: "you",
  strip: YOU,
  time: MINUTES[item],
  big: `${item}　${NAMES[item]}`,
  lines: [...INTRO[item], "準備好了，就按「開始」。"],
  buttons: [{ id: "go", label: "開始", enter: true }, BACK],
});

export const checkingScreen = (item: Item): Screen => ({
  id: `${item}-checking`,
  layout: "full",
  hand: "auto",
  strip: AUTO,
  time: item === "B" ? "最多 1 分鐘" : "幾秒鐘",
  big: item === "B" ? "正在檢查 Chrome 能不能用" : "正在檢查電腦準備好了沒",
  lines: ["請等一下。檢查完，這裡會自己換成下一步。"],
  buttons: [STOP],
});

/** Something that Vans must do before the item can start. The window stays small, so other windows are easy to reach. */
function todoScreen(id: string, big: string, lines: string[], skip?: string): Screen {
  const onward: Button[] = skip ? [{ id: "skip", label: skip }] : [];
  return { id, layout: "corner", hand: "you", strip: YOU, big, lines, buttons: [{ id: "again", label: "做好了，再檢查一次", enter: true }, ...onward, BACK] };
}

export const powerPointOpenScreen = () =>
  todoScreen("A-powerpoint-open", "請先關掉 PowerPoint", ["1. 把你的簡報存檔。", "2. 關掉所有 PowerPoint 視窗。", "3. 回來按下面的按鈕。", "都關了還是看到這一頁，就重新開機再試。"]);

export function chromeProblemScreen(problem: ChromeProblem): Screen {
  switch (problem) {
    case "chrome-closed":
      return todoScreen("B-chrome-closed", "請先打開 Chrome", ["1. 打開 Chrome，開著就好，不用打開網頁。", "2. 回來按下面的按鈕。"]);
    case "extension":
      return todoScreen("B-extension", "Chrome 裡的 Claude 沒有連上", ["1. 在 Chrome 右上角點拼圖圖示，再點「Claude」。", "2. 看到要登入，就登入。", "3. 回來按下面的按鈕。", "還是不行，就關掉 Chrome 再打開，再按一次。"]);
    case "several-browsers":
      return todoScreen("B-several-browsers", "有好幾個 Chrome 同時連著 Claude", ["1. 關掉別台電腦的 Chrome。", "2. 這台電腦有兩個 Chrome 使用者時，只留一個。", "3. 回來按下面的按鈕。"]);
    case "limit":
      return todoScreen("B-limit", "Claude 的用量用完了", ["1. 打開 Claude Code，看什麼時候可以再用。", "2. 到了那個時間，再按下面的按鈕。"]);
    case "login":
      return todoScreen("B-login", "Claude Code 還沒登入", ["1. 打開你平常用的 Claude Code。", "2. 照它的畫面登入。", "3. 回來按下面的按鈕。"]);
    case "unknown":
      return todoScreen("B-unknown", "Claude 現在不能用 Chrome", ["1. 關掉 Chrome，再打開。", "2. 等 10 秒。", "3. 回來按下面的按鈕。", "試兩次還是不行，就回到選單，並告訴凡思。"]);
  }
}

export const buddyKeyScreen = () =>
  todoScreen("C-buddy-key", "請先關掉夥伴的耳機鍵", ["夥伴會把你的按鍵搶走，所以要先關。", "1. 在夥伴的圖案上按右鍵，點「設定」。", "2. 把「用耳機鍵喚醒夥伴」的勾勾拿掉。", "3. 回來按下面的按鈕。"], "夥伴沒有開著，直接繼續");
/** `apps` is null when Windows did not say. Then Vans looks. */
export const playingScreen = (apps: string[] | null) =>
  todoScreen("C-playing", apps ? "請先停掉正在播的聲音" : "電腦查不到有沒有聲音在播", [apps ? `正在播放的是：${apps.join("、")}` : "請你看一下：有音樂或影片在播嗎？", "1. 把它暫停或關掉。", "2. 回來按下面的按鈕。"], "我確定沒有聲音，直接繼續");
export const microphoneScreen = (apps: string[] | null) =>
  todoScreen("C-microphone", apps ? "有程式正在用麥克風" : "電腦查不到有沒有程式在用麥克風", [apps ? `正在用的是：${apps.join("、")}` : "請你看一下：有會議或錄音開著嗎？", "麥克風開著時，電腦收不到耳機的按鍵。", "1. 關掉那個程式，或結束會議。", "2. 回來按下面的按鈕。"], "我確定沒有在用，直接繼續");
export const outputScreen = (name: string): Screen => ({
  id: "C-output",
  layout: "corner",
  hand: "you",
  strip: YOU,
  big: "聲音要從 AirPods 出來",
  lines: [`現在的聲音從這裡出來：${name || "找不到"}`, "不是你的 AirPods：點螢幕右下角的喇叭，選 AirPods，再按「再檢查一次」。", "這就是你的 AirPods：按「這就是我的 AirPods」。"],
  buttons: [{ id: "again", label: "再檢查一次", enter: true }, { id: "mine", label: "這就是我的 AirPods" }, BACK],
});
export const wearScreen = (): Screen => ({
  id: "C-wear",
  layout: "full",
  hand: "you",
  strip: YOU,
  big: "請戴好 AirPods",
  lines: ["兩耳都戴好，再按下面的按鈕。", "按下去以後先倒數 5 秒，然後開始。"],
  buttons: [{ id: "go", label: "戴好了", enter: true }, BACK],
});

const COUNTDOWN: Record<Item | "C-double", { big: string; line: string }> = {
  A: { big: "手離開鍵盤和滑鼠", line: "等一下會出現投影片，這是正常的。" },
  B: { big: "手離開 Chrome", line: "等一下 Chrome 會自己動，這是正常的。" },
  C: { big: "準備按 AirPods：按一下", line: "先不要按。看到大字「按一下」才按。" },
  "C-double": { big: "接下來換成：按兩下", line: "「按一下」做完了。看到大字「按兩下」才按，要連續快按兩下。" },
};
export const countdownScreen = (what: Item | "C-double", seconds: number): Screen => ({
  id: `${what}-countdown`,
  layout: "full",
  hand: "auto",
  strip: "現在先不要動手",
  time: `${seconds} 秒後開始`,
  big: COUNTDOWN[what].big,
  huge: String(seconds),
  lines: [COUNTDOWN[what].line],
  buttons: [STOP],
});

export const openingSlidesScreen = (): Screen => ({
  id: "A-opening",
  layout: "slides",
  hand: "auto",
  strip: AUTO,
  time: "還要大約 1 分鐘",
  big: "正在打開投影片",
  lines: ["不要碰鍵盤和滑鼠。打開以後會自己開始。"],
  typing: true,
  buttons: [STOP],
});
export const clickHereScreen = (): Screen => ({
  id: "A-click-here",
  layout: "slides",
  hand: "you",
  strip: YOU,
  time: "點了就開始",
  big: "請用滑鼠點這裡一下",
  lines: ["點完，手就離開鍵盤和滑鼠。"],
  typing: true,
  buttons: [STOP],
});
export const turningScreen = (done: number, total: number, secondsLeft: number): Screen => ({
  id: "A-running",
  layout: "slides",
  hand: "auto",
  strip: "不要碰鍵盤和滑鼠",
  time: `還要大約 ${secondsLeft} 秒`,
  big: `正在自己換頁：${done} / ${total}`,
  progress: { done, total },
  typing: true,
  buttons: [STOP],
});
export const changingDisplayScreen = (): Screen => ({
  id: "A-changing",
  layout: "slides",
  hand: "auto",
  strip: "不要碰鍵盤和滑鼠",
  time: "還要大約 15 秒",
  big: "接下來看另一個螢幕",
  lines: ["投影片會關掉，再打開一次。這是正常的。"],
  typing: true,
  buttons: [STOP],
});
export const otherDisplayScreen = (done: number, total: number): Screen => ({
  id: "A-other",
  layout: "slides",
  hand: "auto",
  strip: "不要碰鍵盤和滑鼠",
  time: `還要大約 ${total - done + 3} 秒`,
  big: `在另一個螢幕換頁：${done} / ${total}`,
  progress: { done, total },
  typing: true,
  buttons: [STOP],
});
export const closingSlidesScreen = (): Screen => ({
  id: "A-closing",
  layout: "slides",
  hand: "auto",
  strip: AUTO,
  time: "幾秒鐘",
  big: "換頁結束，正在關掉投影片",
  lines: ["關好以後，這裡會告訴你結果。"],
  typing: true,
  buttons: [],
});

export const roundScreen = (round: number, total: number): Screen => ({
  id: "B-running",
  layout: "corner",
  hand: "auto",
  strip: "不要用 Chrome",
  time: `還要大約 ${total - round + 1} 分鐘，最多 ${(total - round + 1) * 3} 分鐘`,
  big: `兩個 Claude 正在用 Chrome：第 ${round} 輪，共 ${total} 輪`,
  lines: ["你可以用別的程式。做完這裡會告訴你。"],
  progress: { done: round - 1, total },
  buttons: [STOP],
});

export const startingEarphoneScreen = (): Screen => ({
  id: "C-starting",
  layout: "full",
  hand: "auto",
  strip: "先不要按 AirPods",
  time: "幾秒鐘",
  big: "正在準備接收 AirPods 的按鍵",
  lines: ["好了會先倒數，再請你按。"],
  buttons: [STOP],
});
const PRESS_NAMES: Record<Press, string> = { single: "按一下", double: "按兩下" };
const pressTime = (want: Press, n: number) => {
  const left = PRESSES_EACH - n + 1 + (want === "single" ? PRESSES_EACH : 0);
  return left > 15 ? `還要大約 ${Math.round((left * 5) / 60)} 分鐘` : `還有 ${left} 次`;
};
const pressProgress = (want: Press, done: number) => ({ done: done + (want === "double" ? PRESSES_EACH : 0), total: PRESSES_EACH * 2 });
export const pressScreen = (want: Press, n: number): Screen => ({
  id: `C-press-${want}`,
  layout: "full",
  hand: "you",
  strip: "現在按 AirPods",
  time: pressTime(want, n),
  huge: PRESS_NAMES[want],
  big: `第 ${n} 次，共 ${PRESSES_EACH} 次`,
  lines: ["按完就等，這裡會告訴你收到了沒。"],
  progress: pressProgress(want, n - 1),
  buttons: [STOP],
});
export const pressHeardScreen = (want: Press, n: number): Screen => ({
  id: "C-heard",
  layout: "full",
  hand: "auto",
  strip: "先不要按",
  time: pressTime(want, n),
  huge: "等一下",
  big: "電腦收到按鍵了，正在看對不對",
  progress: pressProgress(want, n - 1),
  buttons: [STOP],
});
export const pressGoodScreen = (want: Press, n: number): Screen => ({
  id: "C-received",
  layout: "full",
  hand: "auto",
  strip: "先不要按",
  time: pressTime(want, n),
  huge: "收到了",
  big: "對了！等下一次",
  tone: "good",
  progress: pressProgress(want, n),
  buttons: [STOP],
});
export function pressWrongScreen(want: Press, got: Press[]): Screen {
  const heard = got.length ? got.map((g) => `「${PRESS_NAMES[g]}」`).join("和") : "沒有收到按鍵";
  return {
    id: "C-wrong",
    layout: "full",
    hand: "you",
    strip: "先不要按 AirPods，回答一個問題",
    big: `你剛剛有${PRESS_NAMES[want]}嗎？`,
    lines: [`這次要${PRESS_NAMES[want]}。電腦${got.length ? `收到的是${heard}` : heard}。`],
    tone: "bad",
    buttons: [
      { id: "pressed", label: `有，我真的${PRESS_NAMES[want]}了`, note: "記成電腦沒收對，繼續下一次", enter: true },
      { id: "slipped", label: "沒有，是我按錯或沒按到", note: "這次不算，重做一次" },
      STOP,
    ],
  };
}

export const stoppingScreen = (item: Item): Screen => ({
  id: `${item}-stopping`,
  layout: "corner",
  hand: "auto",
  strip: AUTO,
  time: "幾秒鐘",
  big: "正在停止",
  lines: ["收拾好以後，這裡會自己換成下一步。"],
  buttons: [],
});

/** The end of one item, and the question about the next one. `buddyKeyWasOn`: Vans turned a setting of the 夥伴 off for it. */
export function endScreen(item: Item, result: TrialResult, next: Item | null, notes: { saved: boolean; buddyKeyWasOn: boolean }): Screen {
  const good = result.pass === true;
  const after = item === "B" ? ["測試分頁的標題是「試用 甲」和「試用 乙」，你可以關掉它們。"] : notes.buddyKeyWasOn ? ["你剛才關掉的夥伴耳機鍵，現在可以開回來：夥伴圖案按右鍵 → 設定。"] : [];
  const forward: Button[] = next ? [{ id: "next", label: `做下一項：${next}　${NAMES[next]}`, note: MINUTES[next], enter: good }] : [];
  return {
    id: `${item}-${good ? "good" : "bad"}`,
    layout: "full",
    hand: "over",
    strip: `${item} 結束了，現在換你選`,
    tone: good ? "good" : "bad",
    huge: good ? "成功" : "沒成功，要重做",
    big: good ? (next ? "要接著做下一項嗎？" : "A、B、C 都成功了，謝謝你！") : "要現在重做嗎？",
    lines: [...(result.todo ? [result.todo] : []), ...(good ? [] : [`原因：${result.why ?? result.open ?? "沒有做完"}。`]), ...(notes.saved ? ["結果已經自動存好，你不用抄。"] : ["結果沒有存好。請把這些字拍下來，傳給凡思：", ...(result.short ?? result.lines).filter((l) => !/第 \d+ [次輪]/.test(l))]), ...after],
    buttons: good ? [...forward, { id: "back", label: next ? "先休息，回到選單" : "回到選單", enter: !next }] : [{ id: "redo", label: `重做 ${item}`, enter: true }, ...forward, { id: "back", label: "先休息，回到選單" }],
  };
}
