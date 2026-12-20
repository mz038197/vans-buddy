// Every screen of phase 2 and of trial D, as plain data. All words that Vans reads are here. The same rules as in ../screens.ts.
// The money is not here: live-flow.ts puts it on each screen.
import { CUES } from "../lecture";
import type { TrialResult } from "../result";
import type { Button, Screen } from "../screens";
import { DOLLAR_LIMIT, dollars, itemMinutes, itemOf, ITEMS, type ItemId, type Part } from "./plan";
import type { LiveProblem } from "./router";
import type { AnswerResult, SayState, SentenceResult } from "./scripts";
import type { Sentence } from "./words";

const YOU = "現在換你動手";
const AUTO = "現在不用動手";
const STOP: Button = { id: "stop", label: "停止" };
const BACK: Button = { id: "back", label: "先不做，回到清單" };
const AGAIN: Button = { id: "again", label: "做好了，再檢查一次", enter: true };

export const price = (minutes: number): string => (minutes ? `大約 US$${dollars(minutes).toFixed(2)}` : "不用錢");
const minutesWords = (seconds: number): string => (seconds < 90 ? `${Math.max(1, Math.ceil(seconds))} 秒` : `${Math.ceil(seconds / 60)} 分鐘`);
const left = (seconds: number) => `還要大約 ${minutesWords(seconds)}`;

export type ItemStatus = "todo" | "good" | "bad" | "half" | "later";
const STATUS: Record<ItemStatus, string> = { todo: "還沒做", good: "成功", bad: "沒成功", half: "做到一半", later: "晚一點再做" };

/** `left`: the minutes that trial E may still use, when Vans agreed only to a part of it. */
export function homeScreen(status: Record<ItemId, ItemStatus>, next: ItemId | null, stopped: string | null, again: boolean, left: number | null): Screen {
  const done = ITEMS.every((i) => status[i.id] === "good");
  return {
    id: "T-home",
    layout: "full",
    hand: "you",
    strip: YOU,
    big: done ? "全部成功了，謝謝你！" : next ? `下一項：${itemOf(next).name}` : "現在沒有可以做的項目",
    lines: stopped ? [stopped] : next ? ["開始以前，會先告訴你要做什麼、大約花多少錢。"] : [],
    table: ITEMS.map((i) => ({ name: i.name, note: price(i.id === "E" && left !== null ? left : itemMinutes(i)), words: STATUS[status[i.id]], status: i.id === next ? "next" : status[i.id] === "good" ? "good" : status[i.id] === "bad" ? "bad" : "todo" })),
    buttons: [...(next ? [{ id: "next", label: "做下一項", enter: true }] : []), ...(again ? [{ id: "redo", label: "重做一項" }] : []), { id: "back", label: "回到選單", enter: !next }],
  };
}

export const keyScreen = (wrong: string | null): Screen => ({
  id: "T-key",
  layout: "full",
  hand: "you",
  strip: YOU,
  big: "請貼上測試課堂的 API Key",
  lines: [...(wrong ? [wrong] : []), "1. 在 Portal 的「我的課堂」找到測試課堂，按「取回 API Key」，再按「複製」。", "2. 點下面的格子，按 Ctrl 和 V，再按「用這個 Key」。", "Key 不會顯示，也不會存起來。下次打開時要再貼一次。"],
  ...(wrong ? { tone: "bad" as const } : {}),
  secret: "API Key",
  buttons: [{ id: "use", label: "用這個 Key", enter: true }, BACK],
});

export const checkingSetupScreen = (): Screen => ({ id: "T-checking", layout: "full", hand: "auto", strip: AUTO, time: "幾秒鐘", big: "正在檢查設定好了沒", lines: ["這一步不用錢。"], buttons: [] });
export const settlingScreen = (): Screen => ({ id: "T-settling", layout: "full", hand: "auto", strip: AUTO, time: "幾秒鐘", big: "上次有通話沒有正常結束", lines: ["正在確認它已經結束，並算好花了多少錢。"], buttons: [] });

const SETUP = "步驟在「VC-329-phase2-setup.md」";
const PROBLEMS: Record<LiveProblem, { big: string; lines: string[]; key?: boolean; wait?: boolean }> = {
  key: { big: "這個 Key 不能用", lines: ["router 不認得它。可能沒有複製完整，或已經重設過。", "按「貼別的 Key」，再貼一次。"], key: true },
  "key-time": { big: "這個 Key 的課堂現在沒有開放", lines: ["課堂還沒開始，或已經結束。", "1. 在 Portal 改測試課堂的時間，讓它包含現在。", "2. 回來按「再檢查一次」。"], key: true },
  holder: { big: "這個 Key 沒有主人", lines: ["即時對話只給有登入的人用。", "1. 在 Portal 登入，用邀請碼領取測試課堂的 Key。", "2. 按「貼別的 Key」。"], key: true },
  shelf: { big: "這個課堂還沒有打開「即時對話」", lines: ["1. 在 Portal 打開測試課堂的「模型設定」。", "2. 到「其他功能」，在「即時對話（Live）」加入 openai@gpt-live-1.2，再按「儲存」。", "3. 回來按「再檢查一次」。", "如果 Key 是別的課堂的，就按「貼別的 Key」。"], key: true },
  model: { big: "課堂選的即時對話模型不對", lines: ["這次只試 openai@gpt-live-1.2。", "1. 在 Portal 打開測試課堂的「模型設定」，到「即時對話（Live）」。", "2. 只留 openai@gpt-live-1.2，再按「儲存」。", "3. 回來按「再檢查一次」。"], key: true },
  chat: { big: "這個課堂沒有文字模型", lines: ["程式要用一個小模型看懂你要夥伴做什麼。", "1. 在 Portal 打開測試課堂的「模型設定」，選一個文字模型，再按「儲存」。", "2. 回來按「再檢查一次」。"], key: true },
  "limit-user": { big: "還沒有設定「每個人每月的上限」", lines: ["缺的設定是 LIVE_MONTHLY_MINUTES_PER_USER，要填 83。它在 Fly 的 Secrets。", `${SETUP}的第二部分。設好以後，回來按「再檢查一次」。`] },
  "openai-or-site": { big: "router 還少一個設定", lines: ["缺的是下面其中一個，都在 Fly 的 Secrets：", "OPENAI_LIVE_API_KEY（OpenAI 的 key）", "LIVE_MONTHLY_MINUTES_SITE（全站每月的上限，要填 83）", `${SETUP}的第二部分。設好以後，回來按「再檢查一次」。`] },
  "openai-key": { big: "OpenAI 不接受 router 的 key", lines: ["Fly 裡的 OPENAI_LIVE_API_KEY 不對、被停用，或沒有權限。", "1. 在 OpenAI 看這個 key 還在不在、是不是啟用。", "2. 需要時，在 Fly 換成新的 key。", "3. 回來按「再檢查一次」。"] },
  "openai-spend": { big: "OpenAI 說錢用完了", lines: ["可能是 key 的每月硬上限到了，也可能是帳戶沒有餘額。", "1. 打開 OpenAI 的 Billing 和 Usage 看一下。", "2. 先不要調高上限。請告訴凡思。"], wait: true },
  "used-user": { big: "這個月的通話時間用完了", lines: ["router 的「每個人每月上限」到了，所以不能再通話。", "請告訴凡思。不要自己調高。"], wait: true },
  "used-site": { big: "這個月全站的通話時間用完了", lines: ["router 的「全站每月上限」到了，所以不能再通話。", "請告訴凡思。不要自己調高。"], wait: true },
  busy: { big: "太常開始通話，要等一下", lines: ["router 一分鐘只讓一個人開始 5 次。", "等 1 分鐘，再按「再檢查一次」。"] },
  ended: { big: "通話已經結束了", lines: ["按「再檢查一次」，重新開始這一步。"] },
  network: { big: "連不到 router", lines: ["1. 看看網路有沒有通。", "2. router 剛改過設定時，等 1 分鐘。", "3. 回來按「再檢查一次」。"] },
  other: { big: "router 說現在不能通話", lines: ["1. 等 1 分鐘，再按「再檢查一次」。", "2. 還是不行，就回到清單，並告訴凡思。"] },
};
/** Every problem that has a screen. */
export const ALL_PROBLEMS = Object.keys(PROBLEMS) as LiveProblem[];
export function problemScreen(problem: LiveProblem, detail: string): Screen {
  const p = PROBLEMS[problem];
  return {
    id: `T-problem-${problem}`,
    layout: "corner",
    hand: "you",
    strip: YOU,
    big: p.big,
    lines: [...p.lines, `給凡思看的代碼：${detail}`],
    buttons: [p.wait ? { ...AGAIN, label: "再檢查一次", enter: false } : { ...AGAIN, label: "再檢查一次" }, ...(p.key ? [{ id: "key", label: "貼別的 Key" }] : []), { ...BACK, enter: p.wait }],
  };
}

/** What happens, and what Vans does. The price and the time come from the plan. */
const INTRO: Record<Exclude<ItemId, "D" | "FG">, string[]> = {
  JK: ["請在空教室做，因為要試教室的網路。教室裡不用放聲音。", "電腦會打 5 次很短的電話給新夥伴，自己說話、自己掛斷。", "你只要等。"],
  E: ["換你跟新夥伴說話。畫面一次給你一句，照著念就好。", "每次 20 句，一共兩次。第二次要在空教室，用上課的麥克風和喇叭。", "新夥伴不會真的動你的電腦。平常的夥伴這時候先不要用。"],
  L: ["電腦會假裝夥伴當掉、網路斷掉、電腦睡著，各一次。", "看 router 會不會自己結束沒有人用的通話。", "你只要等。你的網路不會真的斷。"],
  LR: ["請選沒有課的時間。重新啟動時，全部課堂會斷線大約 1 分鐘。", "1. 先在瀏覽器登入 Fly，打開 vans-coding-router。", "2. 找到重新啟動（Restart）的按鈕，先不要按。", "3. 按下面的「開始」。畫面說可以按的時候，才按它。"],
  V1: ["電腦會給新夥伴看 10 張假的投影片，每張問一個問題。", "它看不到你的螢幕。你只要等。"],
  V2: ["電腦會先只用聲音說話，再開始傳假的螢幕，最後說「不要看了」。", "它看不到你的螢幕。你只要等。"],
  V4: ["電腦會先傳假的螢幕，再換成假的鏡頭畫面，一共問 5 題。", "它不會打開你的鏡頭。你只要等。"],
  H: ["電腦會把你的講課錄音直接放進通話，喇叭不會出聲。", "第一段放 2 次，第二段放 1 次，每次 10 分鐘。", "你只要等，可以用電腦做別的事。不要讓電腦睡著。"],
  V3: ["電腦會再放一次第一段講課，同時傳假的螢幕。", "你只要等，可以用電腦做別的事。不要讓電腦睡著。"],
};
const PART_NAMES: Partial<Record<ItemId, Record<string, string>>> = {
  JK: { "1": "第 1 次", "2": "第 2 次", "3": "第 3 次", "4": "第 4 次", "5": "第 5 次" },
  E: { "1": "第一次（20 句）", "2": "第二次（20 句，在空教室）" },
  FG: { voice: "換一種聲音" },
  L: { crash: "夥伴當掉", offline: "網路斷掉", sleep: "電腦睡著" },
  H: { "1a": "第一段，第 1 次", "1b": "第一段，第 2 次", "2": "第二段" },
};
export const partName = (id: ItemId, part: string): string => PART_NAMES[id]?.[part] ?? itemOf(id).name;
const partSeconds = (p: Part, again: boolean) => p.calls.reduce((sum, c) => sum + (again && p.againSeconds ? p.againSeconds : c.seconds), 0);

export interface Cost { minutes: number; parts: Part[]; again: boolean }
export function introScreen(id: Exclude<ItemId, "D" | "FG">, cost: Cost): Screen {
  const one = cost.parts.length === 1 && itemOf(id).parts.length > 1 ? `這次只做：${partName(id, cost.parts[0].id)}。` : "";
  return {
    id: `T-${id}-intro`,
    layout: "full",
    hand: "you",
    strip: YOU,
    time: `大約 ${minutesWords(cost.parts.reduce((sum, p) => sum + partSeconds(p, cost.again) + 20, 0))}`,
    big: itemOf(id).name,
    lines: [...(one ? [one] : []), ...INTRO[id], `這一步最多花${price(cost.minutes).slice(2)}${cost.again ? "，用重做的預備" : ""}。按「開始」才會花錢。`],
    buttons: [{ id: "go", label: "開始", note: `最多${price(cost.minutes).slice(2)}`, enter: true }, ...(id === "LR" ? [{ id: "later", label: "晚一點再做", note: "先做後面的項目" }] : []), BACK],
  };
}
export const refusedScreen = (why: string): Screen => ({ id: "T-refused", layout: "full", hand: "you", strip: YOU, tone: "bad", big: "這一項現在不能開始", lines: [`原因：${why}。`, "現在沒有通話，也沒有在花錢。請把這個畫面告訴凡思，再決定要不要繼續。"], buttons: [{ id: "back", label: "回到清單", enter: true }] });

export const preparingScreen = (id: ItemId): Screen => ({ id: "T-preparing", layout: "full", hand: "auto", strip: AUTO, time: "幾秒鐘", big: "正在準備", lines: [`等一下開始：${itemOf(id).name}`, "這一步不用錢。"], buttons: [STOP] });

/** A trial that runs by itself. `now`: what happens at this moment. */
export const runningScreen = (id: ItemId, part: string, n: number, total: number, now: string, secondsLeft: number): Screen => ({
  id: `T-${id}-running`,
  layout: "corner",
  hand: "auto",
  strip: AUTO,
  time: left(secondsLeft),
  big: total > 1 ? partName(id, part) : itemOf(id).name,
  lines: [now, "做完這裡會告訴你。"],
  progress: { done: n - 1, total },
  buttons: [STOP],
});
export const pressRestartScreen = (): Screen => ({
  id: "T-LR-press",
  layout: "corner",
  hand: "you",
  strip: YOU,
  time: "30 秒內要按",
  big: "現在到 Fly 按重新啟動",
  lines: ["1. 按 Fly 網頁上的 Restart。", "2. 網頁再問一次時，按確定。", "按完就等，這裡會自己繼續。"],
  buttons: [STOP],
});

export const didRestartScreen = (): Screen => ({
  id: "T-LR-did",
  layout: "full",
  hand: "you",
  strip: YOU,
  big: "剛剛有在 Fly 按重新啟動嗎？",
  lines: ["程式看到 router 停了一下。網路斷掉時也會這樣，所以要問你。", "通話已經結束，不會再花錢。"],
  buttons: [{ id: "yes", label: "有，我按了" }, { id: "no", label: "沒有按" }],
});

export const micScreen = (): Screen => ({ id: "T-E-mic", layout: "full", hand: "you", strip: YOU, time: "最多 20 秒", big: "先試麥克風，請說：「夥伴，你好」", lines: ["電腦用的是 Windows 現在選的麥克風。", "這一步不用錢。聽到了就會自己繼續。"], buttons: [STOP] });
export const micProblemScreen = (): Screen => ({ id: "T-E-mic-problem", layout: "corner", hand: "you", strip: YOU, tone: "bad", big: "沒有聽到你的聲音", lines: ["1. 點螢幕右下角的喇叭，選你要用的麥克風。", "2. 看看麥克風有沒有開、有沒有靜音。", "3. 回來按下面的按鈕。"], buttons: [{ ...AGAIN, label: "再試一次" }, BACK] });
export const partReadyScreen = (n: 1 | 2, cost: number): Screen => ({
  id: `T-E-ready-${n}`,
  layout: "full",
  hand: "you",
  strip: YOU,
  time: "大約 5 分鐘",
  big: n === 1 ? "第一次：20 句" : "第二次：請到空教室",
  lines: [n === 1 ? "找一個安靜的地方。" : "用你上課的麥克風和喇叭。教室裡不要有別人。", "看到大字就念出來，念完等夥伴回答。", "念錯了沒關係，最後可以說「是我說錯」。", `按「開始」才會花錢，最多${price(cost).slice(2)}。`],
  buttons: [{ id: "go", label: "開始", enter: true }, { id: "back", label: "先休息，回到清單" }],
});
/** Trial E once more. Only what is missing. `again`: the numbers of the sentences of the first reading that are still missing. */
export const retestIntroScreen = (again: number[], second: boolean, minutes: number): Screen => {
  const steps = [...(again.length ? [`補念 ${again.length} 句（第 ${again.join("、")} 句）。`] : []), ...(second ? ["到空教室念第二次 20 句，用上課的麥克風和喇叭。"] : [])];
  return {
    id: "T-E-retest-intro",
    layout: "full",
    hand: "you",
    strip: YOU,
    time: "大約 10 分鐘",
    big: again.length ? `接著做：補念 ${again.length} 句` : second ? "接著做：第二次 20 句" : "接著做：再念還沒念到的句子",
    lines: ["已經算好的句子都留著，不用再念。", ...steps.map((s, i) => `${i + 1}. ${s}`), "做完就停，不會接著做後面要花錢的項目。", `這次最多花${price(minutes).slice(2)}。按「開始」，再貼 Key。`],
    buttons: [{ id: "go", label: "開始", note: `最多${price(minutes).slice(2)}`, enter: true }, BACK],
  };
};
/** `unread`: sentences that the call before this one had no time for. `failed`: that call did not connect. */
export const retestReadyScreen = (what: "again" | "second", count: number, seconds: number, unread: number, failed: boolean): Screen => ({
  id: `T-E-retest-${what}`,
  layout: "full",
  hand: "you",
  strip: YOU,
  time: `最多 ${minutesWords(seconds)}`,
  big: what === "second" ? "第二次：請到空教室" : `補念 ${count} 句`,
  lines: [...(failed ? ["剛剛沒有接通，所以還沒開始念。念好的句子都留著。"] : unread ? [`剛剛有 ${unread} 句沒有念到，因為時間不夠。這不算念錯。`] : []), ...(what === "second" ? ["用你上課的麥克風和喇叭。教室裡不要有別人。"] : []), "看到大字就念。夥伴說完結果，才會出現下一句。", "畫面說「請再念一次」時，再念同一句。", `按「開始」，試過麥克風就會花錢，最多${price(seconds / 60).slice(2)}。`],
  buttons: [{ id: "go", label: "開始", enter: true }, { id: "back", label: "先休息，回到清單" }],
});
export const connectingScreen = (): Screen => ({ id: "T-E-connecting", layout: "full", hand: "auto", strip: "先不要說話", time: "幾秒鐘", big: "正在接通", lines: ["接通以後，這裡會出現第一句。"], buttons: [STOP] });
/** `again`: there was a sound, but no words came. */
export const sayScreen = (s: Sentence, n: number, total: number, secondsLeft: number, state: SayState): Screen => ({ id: state === "again" ? "T-E-again" : "T-E-say", layout: "full", hand: "you", strip: state === "again" ? "夥伴還沒聽到，請再念一次" : "現在念出來", time: left(secondsLeft), huge: s.say.replace(/。$/, ""), big: `第 ${n} 句，共 ${total} 句`, progress: { done: n - 1, total }, buttons: [STOP] });
export const listenScreen = (n: number, total: number, secondsLeft: number): Screen => ({ id: "T-E-wait", layout: "full", hand: "auto", strip: "先不要說話", time: left(secondsLeft), huge: "聽夥伴回答", big: `第 ${n} 句，共 ${total} 句`, progress: { done: n - 1, total }, buttons: [STOP] });

/** `late`: a sentence that Vans had no time for can come once more. */
export const sentenceReviewScreen = (s: SentenceResult, n: number, total: number, late: boolean): Screen => ({
  id: `T-E-review-${s.wrong ? "wrong" : "unsure"}`,
  layout: "full",
  hand: "you",
  strip: "回答一個問題，通話已經結束",
  time: `第 ${n} 題，共 ${total} 題`,
  big: s.wrong ? "這一句做錯了。你剛剛有念對嗎？" : "夥伴聽懂了嗎？",
  lines: [`要念的：${s.say}`, `電腦聽到：${s.heard || "（沒有聽到）"}`, `夥伴要做的事：${s.did || "（沒有）"}`],
  buttons: [...(s.wrong ? [] : [{ id: "yes", label: "聽懂了，意思一樣" }]), { id: "no", label: s.wrong ? "我念對了" : "沒聽懂，意思不一樣" }, { id: "slip", label: "是我念錯了", note: "這一句不算" }, ...(late ? [{ id: "late", label: "來不及念", note: "等一下再念一次" }] : [])],
});
export const answerReviewScreen = (a: AnswerResult, n: number, total: number): Screen => ({ id: "T-answer-review", layout: "full", hand: "you", strip: "回答一個問題，通話已經結束", time: `第 ${n} 題，共 ${total} 題`, big: "夥伴答對了嗎？", lines: [`問題：${a.ask}`, `應該是：${a.should}`, `夥伴說：${a.answer}`], buttons: [{ id: "yes", label: "對，意思一樣" }, { id: "no", label: "不對" }] });
export const scoreScreen = (): Screen => ({ id: "T-E-score", layout: "full", hand: "you", strip: "回答一個問題，通話已經結束", big: "剛剛夥伴的聲音，你給幾分？", lines: ["5 分最好，1 分最差。想一想：上課一直聽這個聲音可以嗎？"], buttons: ["5 分，很好聽", "4 分，可以用", "3 分，普通", "2 分，不太好", "1 分，不能用"].map((label, i) => ({ id: String(5 - i), label })) });

export const stoppingCallScreen = (): Screen => ({ id: "T-stopping", layout: "corner", hand: "auto", strip: AUTO, time: "幾秒鐘", big: "正在結束通話", lines: ["結束以後就不會再花錢。"], buttons: [] });

/** Vans agreed only to the second try of trial E. */
export const RETEST_STOP = "這次說好的部分做完了，所以先停在這裡。後面的項目會再問過你，才會開始。";
/** Why nothing more can start after a bad trial E. */
export const E_STOP = "中文還沒有合格，所以先停在這裡。不會請你錄音，也不會再花錢做後面的項目。";
export function resultScreen(result: TrialResult, o: { saved: boolean; next: ItemId | null; redo: string | null; stop: string | null }): Screen {
  const good = result.pass === true;
  const id = result.item as ItemId;
  const what = result.pass === null ? "還沒有結果" : good ? "成功" : "沒成功";
  return {
    id: `T-${id}-${good ? "good" : result.pass === null ? "open" : "bad"}`,
    layout: "full",
    hand: "over",
    strip: `「${itemOf(id).name}」結束了，現在換你選`,
    tone: good ? "good" : "bad",
    huge: what,
    big: o.stop ? "先停在這裡" : o.next ? "要接著做下一項嗎？" : o.redo ? "要現在重做嗎？" : "這一項做完了",
    lines: [...(good ? [] : [`原因：${result.why ?? result.open}。`]), ...(o.stop ? [o.stop] : []), ...(o.saved ? ["結果已經自動存好，你不用抄。"] : ["結果沒有存好。請把這些字拍下來，傳給凡思：", ...result.lines.slice(0, 3)])],
    buttons: [...(o.next ? [{ id: "next", label: `做下一項：${itemOf(o.next).name}`, note: price(itemMinutes(itemOf(o.next))), enter: good }] : []), ...(o.redo ? [{ id: "redo", label: "重做", note: o.redo }] : []), { id: "back", label: "先休息，回到清單", enter: !o.next || !good }],
  };
}

export const redoItemScreen = (list: { id: ItemId; note: string }[]): Screen => ({ id: "T-redo-item", layout: "full", hand: "you", strip: YOU, big: "要重做哪一項？", lines: ["重做要花「重做的預備」，用完就不能再重做。預備不夠的項目不會列出來。", "「聽講課時不插嘴」重做一次，就會用完預備。"], buttons: [...list.map((i) => ({ id: i.id, label: itemOf(i.id).name, note: i.note })), { id: "back", label: "回到清單", enter: true }] });
export const redoPartScreen = (id: ItemId, list: { id: string; note: string }[]): Screen => ({ id: "T-redo-part", layout: "full", hand: "you", strip: YOU, big: `「${itemOf(id).name}」要重做哪一次？`, lines: ["只重做一次，比較省錢。其他次的結果會留著。"], buttons: [...list.map((p) => ({ id: p.id, label: partName(id, p.id), note: p.note })), { id: "back", label: "回到清單", enter: true }] });
export const brokenScreen = (): Screen => ({ id: "T-broken", layout: "full", hand: "you", strip: YOU, tone: "bad", big: "記錄花費的檔案壞了", lines: ["程式不知道已經花了多少錢，所以不會開始通話。", "沒有花錢。請把這個畫面告訴凡思。"], buttons: [{ id: "back", label: "回到選單", enter: true }] });
export const errorScreen = (words: string): Screen => ({ id: "T-error", layout: "full", hand: "you", strip: YOU, tone: "bad", big: "程式出錯了，不是你的錯", lines: ["通話已經結束，不會再花錢。", "請把這個畫面拍下來，傳給凡思。", words], buttons: [{ id: "back", label: "回到清單", enter: true }] });

// Trial D.
export const dIntroScreen = (): Screen => ({
  id: "D-intro",
  layout: "full",
  hand: "you",
  strip: YOU,
  time: "大約 30 分鐘",
  big: "錄你的講課",
  lines: ["1. 錄 10 分鐘的講課。", "2. 一句一句錄 10 句對夥伴說的話。", "3. 電腦把它們合在一起，你從頭聽一次。", "教室裡不能有別人。不要說學生的名字。不用錢，錄音只留在這台電腦。"],
  buttons: [{ id: "record", label: "現在錄講課", enter: true }, { id: "file", label: "我已經有錄音檔", note: "至少 10 分鐘，只有你的聲音" }, BACK],
});
export const dMicScreen = (names: string[]): Screen => ({ id: "D-mic", layout: "full", hand: "you", strip: YOU, big: names.length ? "要用哪一個麥克風？" : "找不到麥克風", lines: names.length ? ["選你上課用的那一個。"] : ["把麥克風接好，再按「再找一次」。"], buttons: [...names.slice(0, 6).map((n, i) => ({ id: `mic-${i}`, label: n })), { id: "again", label: "再找一次" }, BACK] });
export const dTestScreen = (second: number, total: number): Screen => ({ id: "D-test", layout: "full", hand: "you", strip: "現在說話", time: `還有 ${total - second} 秒`, big: "先試 5 秒，請說：「大家好，我們開始上課」", progress: { done: second, total }, buttons: [STOP] });
export const dQuietScreen = (): Screen => ({ id: "D-quiet", layout: "full", hand: "you", strip: YOU, tone: "bad", big: "沒有聽到你的聲音", lines: ["1. 看看麥克風有沒有開、有沒有靜音。", "2. 靠近麥克風一點。", "3. 再試一次，或換一個麥克風。"], buttons: [{ id: "again", label: "再試一次", enter: true }, { id: "mic", label: "換麥克風" }, BACK] });
export const dReadyScreen = (): Screen => ({ id: "D-ready", layout: "full", hand: "you", strip: YOU, time: "10 分鐘", big: "聽到了！準備開始講課", lines: ["像平常上課一樣講，句子和句子中間停一下。", "不要說「夥伴」。可以翻投影片，但是不要播聲音。", "10 分鐘到了會自己停。"], buttons: [{ id: "go", label: "開始錄", enter: true }, BACK] });
export const dRecordingScreen = (seconds: number, total: number): Screen => ({ id: "D-recording", layout: "corner", hand: "you", strip: "正在錄音，請講課", time: left(total - seconds), big: `已經錄了 ${Math.floor(seconds / 60)} 分 ${String(Math.floor(seconds % 60)).padStart(2, "0")} 秒`, lines: ["不要說「夥伴」。10 分鐘到了會自己停。"], progress: { done: seconds, total }, buttons: [{ ...STOP, note: "這一段要重錄" }] });
export const dWorkingScreen = (what: "file" | "mix"): Screen => ({ id: `D-working-${what}`, layout: "full", hand: "auto", strip: AUTO, time: "不到 1 分鐘", big: what === "file" ? "正在讀你的錄音檔" : "正在把 10 句放進講課", lines: ["請等一下。"], buttons: [] });
export const dLectureBadScreen = (why: string): Screen => ({ id: "D-lecture-bad", layout: "full", hand: "you", strip: YOU, tone: "bad", big: "這一段講課不能用", lines: [`原因：${why}。`], buttons: [{ id: "record", label: "重新錄", enter: true }, { id: "file", label: "選別的錄音檔" }, BACK] });
export const dCuesScreen = (done: number): Screen => ({ id: "D-cues", layout: "full", hand: "you", strip: YOU, time: "大約 3 分鐘", big: done ? `接著錄第 ${done + 1} 句` : "講課錄好了！接著錄 10 句", lines: ["畫面給你一句，看到「現在念」才念。", "每一句錄 5 秒。錄壞了只要重錄那一句。"], buttons: [{ id: "go", label: "開始", enter: true }, { id: "back", label: "先休息，回到清單" }] });
export const dWaitScreen = (n: number): Screen => ({ id: "D-cue-wait", layout: "full", hand: "auto", strip: "先不要念", time: "1 到 2 秒", huge: CUES[n - 1].replace(/。$/, ""), big: `第 ${n} 句，共 ${CUES.length} 句`, lines: ["先看一下，等橘色的「現在念」。"], buttons: [STOP] });
export const dSayScreen = (n: number, second: number, total: number): Screen => ({ id: "D-cue-say", layout: "full", hand: "you", strip: "現在念", time: `還有 ${Math.max(0, total - second)} 秒`, huge: CUES[n - 1].replace(/。$/, ""), big: `第 ${n} 句，共 ${CUES.length} 句`, progress: { done: second, total }, buttons: [STOP] });
export const dHeardScreen = (n: number, good: boolean, only: boolean): Screen => ({
  id: good ? "D-cue-good" : "D-cue-bad",
  layout: "full",
  hand: "you",
  strip: YOU,
  tone: good ? "good" : "bad",
  huge: good ? "錄到了" : "沒有錄到",
  big: `第 ${n} 句：${CUES[n - 1]}`,
  lines: good ? [] : ["大聲一點，看到「現在念」再開始。"],
  buttons: good ? [{ id: "next", label: only || n === CUES.length ? "好了，合在一起" : "下一句", enter: true }, { id: "again", label: "重錄這一句" }, STOP] : [{ id: "again", label: "重錄這一句", enter: true }, STOP],
});
export const dMixBadScreen = (why: string): Screen => ({ id: "D-mix-bad", layout: "full", hand: "you", strip: YOU, tone: "bad", big: "這兩種錄音合不起來", lines: [`原因：${why}。`, "重錄講課時，每講幾句就停一下。"], buttons: [{ id: "lecture", label: "重錄講課", enter: true }, { id: "cue", label: "只重錄一句" }, BACK] });
export const dListenScreen = (seconds: number): Screen => ({ id: "D-listen", layout: "full", hand: "you", strip: YOU, time: `大約 ${minutesWords(seconds)}`, big: "合好了！請從頭聽一次", lines: ["只要聽一件事：有沒有別人的聲音。", "學生、同事、影片裡的人都算。", "聲音從電腦的喇叭或耳機出來。想快一點，可以用 1.5 倍。"], buttons: [{ id: "play", label: "開始聽", enter: true }, { id: "fast", label: "用 1.5 倍聽" }, { id: "back", label: "先休息，回到清單" }] });
export const dPlayingScreen = (seconds: number, total: number, rate: number, paused: boolean): Screen => ({ id: paused ? "D-paused" : "D-playing", layout: "corner", hand: "you", strip: paused ? "暫停了" : "正在播，請你聽", time: left((total - seconds) / rate), big: "有沒有別人的聲音？", lines: ["聽到別人的聲音，就按「要重錄」。", "都沒有，就聽到最後。"], progress: { done: seconds, total }, buttons: [{ id: "bad", label: "有別人，要重錄" }, { id: "pause", label: paused ? "繼續" : "暫停" }, { id: "back", label: "先休息，回到清單" }] });
export const dDecideScreen = (): Screen => ({ id: "D-decide", layout: "full", hand: "you", strip: YOU, big: "聽完了。只有你的聲音嗎？", lines: ["按「只有我的聲音」以後，才能做後面的「聽講課時不插嘴」。"], buttons: [{ id: "mine", label: "只有我的聲音" }, { id: "bad", label: "要重錄" }, { id: "play", label: "再聽一次" }] });
export const dRedoScreen = (): Screen => ({ id: "D-redo", layout: "full", hand: "you", strip: YOU, big: "要重錄哪一個？", buttons: [{ id: "lecture", label: "重錄講課", note: "10 分鐘，10 句會留著" }, { id: "cue", label: "只重錄一句", note: "講課會留著" }, BACK] });
export const dWhichCueScreen = (): Screen => ({ id: "D-which", layout: "full", hand: "you", strip: YOU, big: "要重錄哪一句？", buttons: [...CUES.map((c, i) => ({ id: `cue-${i}`, label: `${i + 1}. ${c}` })), BACK] });

export const MONEY = (usedMinutes: number, usedDollars: number): string => `已經用了 US$${usedDollars.toFixed(2)}（${usedMinutes.toFixed(1)} 分鐘），最多 US$${DOLLAR_LIMIT.toFixed(2)}`;
