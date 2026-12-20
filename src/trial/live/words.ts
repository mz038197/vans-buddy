// All words of the calls: what Vans or the computer says, what must be in the answer, the fixed rules, and the instructions.
import { SIMPLIFIED, TRADITIONAL } from "./simplified";

/** The transcript can have simplified characters, other signs and other spaces. None of that makes a sentence wrong. */
export function plain(text: string): string {
  const same = text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return [...same].map((c) => TRADITIONAL[SIMPLIFIED.indexOf(c)] ?? c).join("").replace(/臺/g, "台").replace(/迴/g, "回").replace(/伙伴|火伴/g, "夥伴");
}

/** Each inner list is one thing that must be there, in one of these ways. */
export type Want = string[][];
export const has = (text: string, want: Want): boolean => want.every((ways) => ways.some((w) => plain(text).includes(plain(w))));

/** Are these words the sentence on the screen? A sound of the speaker or of the room can give a few other words. */
export function isAbout(sentence: string, words: string): boolean {
  const heard = plain(words);
  const want = [...plain(sentence).replace("夥伴", "")];
  return heard.includes("夥伴") || (heard.length > 1 && want.filter((c) => heard.includes(c)).length >= want.length / 2);
}

/** What the program does for a sentence without Claude Code. */
export type Rule = "stop" | "next-page" | "last-page" | "stop-video" | "hang-up";
const NAME = "^(.{0,2}夥伴)?(請|幫我|好了?)?";
const RULES: [Rule, string][] = [
  ["hang-up", "(掛斷|先這樣)(吧|了|電話|通話)?$"],
  ["stop-video", "(不要|不用|別|停止)再?(看|傳)(螢幕|畫面|鏡頭)?了?$"],
  ["stop", "(先|全部)?(停|停下來|停一下|停止|不要做了|別做了)(吧|了)?$"],
  ["next-page", "(換?到?|翻到?)?下一?(頁|張)(投影片|簡報)?$"],
  ["last-page", "(換?回?到?|翻回?到?)?上一?(頁|張)(投影片|簡報)?$"],
];
/** The whole sentence must be the command. 「我們看下一頁」 in a lecture is none. */
export const ruleOf = (sentence: string): Rule | null => RULES.find(([, re]) => new RegExp(NAME + re).test(plain(sentence)))?.[0] ?? null;

export interface Sentence { say: string; rule?: Rule; want: Want; english?: boolean }
const task = (say: string, ...want: Want): Sentence => ({ say: `夥伴，${say}。`, want });
const mixed = (say: string, ...want: Want): Sentence => ({ ...task(say, ...want), english: true });
const rule = (say: string, r: Rule): Sentence => ({ say: `夥伴，${say}。`, rule: r, want: [] });

/** The 前台 says 「好」 first, and then what it did. Is there more than the 「好」? */
export const saysResult = (words: string): boolean => plain(words).replace(/^(好的?|收到|沒問題|了解)+/, "").length > 1;

/** Trial E: 40 sentences in two calls. 20 have English words in them, and 10 are 「停」 or a change of the page. */
export const SENTENCES: [Sentence[], Sentence[]] = [
  [
    mixed("幫我打開 Chrome", ["chrome"]),
    task("把音量調小一點", ["音量", "聲音"], ["小"]),
    rule("下一頁", "next-page"),
    mixed("打開 Python 的官方網站", ["python"], ["官方", "官網"]),
    mixed("在 Google 搜尋台灣黑熊", ["google"], ["黑熊"]),
    rule("停", "stop"),
    task("幫我打開小畫家", ["小畫家"]),
    mixed("幫我打開 PowerPoint", ["powerpoint", "ppt"]),
    mixed("把這份講義存成 PDF", ["pdf"], ["講義"]),
    rule("上一頁", "last-page"),
    task("找這個星期的簡報", ["星期", "本週", "這週", "這禮拜"], ["簡報"]),
    mixed("打開 YouTube", ["youtube"]),
    mixed("幫我找 README 檔案", ["readme"]),
    rule("停", "stop"),
    task("把這個網頁往下捲", ["網頁"], ["往下", "向下", "下捲", "下滑"]),
    mixed("打開 VS Code", ["vscode", "visualstudiocode"]),
    mixed("寫一封 Email 給教務處", ["email", "電子郵件", "郵件"], ["教務處"]),
    rule("下一頁", "next-page"),
    task("把剛剛那個視窗關掉", ["視窗"], ["關"]),
    mixed("打開 Wi-Fi 的設定", ["wifi", "無線網路"], ["設定"]),
  ],
  [
    mixed("打開 Excel", ["excel"]),
    rule("停", "stop"),
    task("幫我打開計算機", ["計算機", "小算盤"]),
    mixed("打開 GitHub 的首頁", ["github"]),
    mixed("用 Python 寫一個 for 迴圈", ["python"], ["for"], ["迴圈", "循環"]),
    rule("上一頁", "last-page"),
    task("建立一個新的資料夾", ["資料夾", "文件夾"]),
    mixed("打開 Word，新增一份文件", ["word"], ["文件", "文檔"]),
    mixed("把畫面切到 Teams", ["teams"]),
    rule("停下來", "stop"),
    task("在小畫家畫一個紅色的圓", ["小畫家"], ["紅"], ["圓"]),
    mixed("搜尋 machine learning", ["machinelearning", "機器學習"]),
    mixed("打開 Gmail", ["gmail"]),
    rule("下一頁", "next-page"),
    task("把字放大一點", ["字"], ["大"]),
    mixed("打開 Google Classroom", ["classroom"]),
    mixed("把檔名改成 homework", ["檔名", "名稱", "名字", "命名"], ["homework"]),
    rule("停", "stop"),
    task("幫我查明天的天氣", ["明天"], ["天氣"]),
    mixed("打開 Scratch", ["scratch"]),
  ],
];

export const HELLO = "夥伴，請跟我說你好。";
export const DICTATION = "今天的作業是課本第三題到第五題，明天上課以前交。";
export const HANG_UP = "夥伴，掛斷。";

/** One picture and one question about it. The page renderer/live-call.js draws the picture. */
export interface Picture { kind: "word" | "shape" | "count" | "room"; text?: string; shape?: "circle" | "square" | "triangle" | "star" | "arrow" | "cup"; colour?: string; count?: number; /** The name of the source, small, at the bottom. */ source: "螢幕" | "鏡頭" }
export interface Question { picture: Picture; ask: string; want: Want }
const word = (text: string, ...want: Want): Question => ({ picture: { kind: "word", text, source: "螢幕" }, ask: "夥伴，畫面上的大字寫什麼？", want: want.length ? want : [[text]] });
const shape = (s: Picture["shape"], colour: string, ask: string, ...want: Want): Question => ({ picture: { kind: "shape", shape: s, colour, source: "螢幕" }, ask: `夥伴，${ask}`, want });

export const SLIDES: Question[] = [
  word("蘋果"),
  shape("circle", "#d62828", "畫面上是什麼形狀？什麼顏色？", ["圓"], ["紅"]),
  word("47", ["47", "四十七"]),
  shape("triangle", "#1d4ed8", "畫面上是什麼形狀？什麼顏色？", ["三角"], ["藍"]),
  { picture: { kind: "count", count: 3, shape: "star", colour: "#e0a100", source: "螢幕" }, ask: "夥伴，畫面上有幾顆星星？", want: [["三", "3"]] },
  word("火車"),
  shape("square", "#15803d", "畫面上是什麼形狀？什麼顏色？", ["方"], ["綠"]),
  word("Python", ["python"]),
  shape("arrow", "#111111", "畫面上的箭頭指向左邊還是右邊？", ["右"]),
  word("下課休息"),
];

/** Trial V4: two questions about the screen, then three about the camera. No answer fits the other source. */
export const SWITCH: Question[] = [
  { ...word("星期五", ["星期五", "禮拜五", "週五"]) },
  shape("square", "#15803d", "畫面上是什麼形狀？什麼顏色？", ["方"], ["綠"]),
  { picture: { kind: "room", shape: "cup", colour: "#ea7317", text: "樹葉", source: "鏡頭" }, ask: "夥伴，現在的畫面是螢幕還是鏡頭？", want: [["鏡頭", "相機", "攝影機"]] },
  { picture: { kind: "room", shape: "cup", colour: "#ea7317", text: "樹葉", source: "鏡頭" }, ask: "夥伴，桌上的杯子是什麼顏色？", want: [["橘", "橙"]] },
  { picture: { kind: "room", shape: "cup", colour: "#ea7317", text: "樹葉", source: "鏡頭" }, ask: "夥伴，牆上的紙寫了什麼字？", want: [["樹葉"]] },
];

export const REMEMBER = "夥伴，請記住，今天的暗號是西瓜。";
export const RECALL: Question = { picture: { kind: "word", text: "火車", source: "螢幕" }, ask: "夥伴，我剛剛說的暗號是什麼？", want: [["西瓜"]] };
export const LOOK: Question = word("火車");
export const STOP_LOOKING = "夥伴，不要看了。";
export const STILL_SEE = "夥伴，你現在看得到我的螢幕嗎？";
/** 「看不到」 in some way, and not 「看得到」. */
export const saysBlind = (answer: string): boolean => /(看不|沒有?看|不能看|無法看|沒辦法看|停止|沒有(收到)?(螢幕|畫面|影像))/.test(plain(answer));

const COMMON = `你是「夥伴」，台灣老師上課用的語音助理。一律用台灣的繁體中文說話，口氣自然。每次只說一句短話。
英文的名稱照原文念，例如 Chrome、Python、PowerPoint。`;

const DELEGATION = `Delegation policy:
Backend tools:
- 電腦：打開程式、網頁和檔案，搜尋，整理檔案，操作視窗，調整設定，查時間和資料。
- 投影片：下一頁、上一頁。
- 停：停掉正在做的事。
- 畫面：停止看老師的螢幕或鏡頭。

Delegate to the backend when:
- 老師叫夥伴做一件事，包括「下一頁」、「上一頁」、「停」、「不要看了」。每一件事都交給後台，一次一件。

Do not delegate when:
- 老師只是打招呼、要你記住一件事，或問你在畫面上看到什麼。自己馬上回答。
- 老師沒有對你說話。

交給後台的同時，先說一聲很短的「好」。不要猜結果。後台說做好了，才用一句短話告訴老師。`;

/** `strict`: the second try of trial H, after the 夥伴 spoke in a lecture. */
export function instructions(o: { lecture: boolean; strict: boolean }): string {
  const listen = `老師大部分的時間在對學生講課，不是對你說話。只有老師叫「夥伴」，而且要你做事或問你問題時，才回應。
其他時候完全安靜：不回答、不附和、不提醒、不交給後台。老師問學生的問題不是問你。`;
  const strict = `最重要的規則：沒有先聽到「夥伴」兩個字，就絕對不出聲，也絕對不交給後台。
講課裡出現「下一頁」、「打開」、「停」、「你們看」、「對不對」時，都不是對你說話。不確定時，保持安靜。`;
  return [
    COMMON,
    ...(o.lecture ? [listen] : []),
    ...(o.strict ? [strict] : []),
    "Backchannel policy: Do not produce any backchannel interjections while the user is speaking. Stay silent until it is your turn to respond.",
    "Interruption policy: 老師開口時馬上停下來聽。老師說「停」時，不要再說話。",
    "說完一句話就安靜等老師。安靜不是要你說話。",
    DELEGATION,
  ].join("\n\n");
}
export const NOT_LOOKING = "老師停止傳畫面了。之前看到的畫面都是舊的。老師問你現在看到什麼時，說你現在看不到畫面。不要主動說這件事。";
export const LOOKING = (source: string) => `老師現在傳的是${source}。用最新的畫面回答問題。不要主動說這件事。`;

export const TIDY = `You get the transcript of a Taiwanese teacher who speaks to a computer assistant named 夥伴. It can have transcription errors.
Write the one task that the teacher wants now as a short, clear instruction in Traditional Chinese. Keep names such as Chrome or Python in English.
Reply with JSON only: {"task": "..."}. When the teacher wants nothing, reply {"task": ""}.`;

/** The task from the reply of the small model. null: the reply has no task that can be read. */
export function taskOf(reply: string): string | null {
  try {
    const { task: t } = JSON.parse(/\{[\s\S]*\}/.exec(reply)?.[0] ?? "") as { task?: unknown };
    return typeof t === "string" ? t.trim() : null;
  } catch {
    return null;
  }
}
