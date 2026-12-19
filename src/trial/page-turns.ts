// Trial A has three stages. It compares the ways to turn a page in the background.
// Then it turns 20 pages with the first way that works. Then it does a short run on the other display.
// Keys arrive in the trial window all the time.
// The work on the desktop is in helpers/trial-page-turn.ps1. This file starts it and judges its events.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { HelperProcess } from "../main/helper-process";
import type { TrialResult } from "./result";

/** N = next page, P = previous page. 14 forward and 6 back, so a page that does not move cannot look right. */
export const PAGE_PLAN = "NNNPNNNPNNPNNNPNNPNP";
/** The short run on the other display. */
export const OTHER_PLAN = "NNPNNP";
const rows = (n: number) => Array.from({ length: n }, (_, i) => `第${i}行換頁測試abcdefg${i}XYZ，`).join("");
/** What the helper types while the pages turn. The row number differs, so a lost part shows. */
export const TYPING_TEXT = rows(10);
export const OTHER_TEXT = rows(2);
/** Typed into a box where the input method (輸入法) works. It shows if the input method changes the text of a program. */
export const PROBE_TEXT = "第0行abc，第1行「好」def。XYZ";

/** The time for one page turn. */
export const TURN_SECONDS = 1.5;

export type Stage = "compare" | "full" | "other";
export const STAGE_TEXT: Record<Stage, string> = { compare: PROBE_TEXT, full: TYPING_TEXT, other: OTHER_TEXT };

export const METHODS = {
  com: "PowerPoint 自己的命令",
  "key-post": "按鍵放進子視窗的訊息佇列（PostMessage）",
  "key-send": "按鍵直接交給子視窗（SendMessageTimeout）",
  wheel: "滾輪訊息放進子視窗的訊息佇列（PostMessage）",
} as const;
export type Method = keyof typeof METHODS;

/** The result lines of a run without an error. src/trial/driver.ts looks for them. */
export const RIGHT = {
  full: `換頁：${PAGE_PLAN.length}/${PAGE_PLAN.length} 次正確`,
  other: `另一個螢幕換頁：${OTHER_PLAN.length}/${OTHER_PLAN.length} 次正確`,
  typing: `打字（輸入法關著）：${TYPING_TEXT.length} 個字全部正確`,
  otherTyping: `打字（另一個螢幕，輸入法關著）：${OTHER_TEXT.length} 個字全部正確`,
};

/** What arrived in the box. `compositions`: each text that the input method held back before it was final. */
export interface Typed { text: string; compositions: string[] }

/** Why there was no run on the other display. */
export type SkipReason = "one-display" | "time" | "not-moved";

export type PageTurnEvent =
  /** The Presenter View setting of PowerPoint before and after. -1: on, 0: off. */
  | { event: "presenter"; was: number | null; now: number | "unknown"; registryWas: string; registryNow: string }
  /** `layout`: the Windows language number, 0404 is Chinese (Taiwan). `mode`: 1 in the last bit is Chinese. -1: no answer. */
  | { event: "input-method"; layout: string; open: number; mode: number }
  /** `x`, `y`: the middle of the slide show in screen pixels. */
  | { event: "show-open"; x?: number; y?: number }
  | { event: "target"; focus: string; children: string }
  | { event: "focus-needed" | "done" }
  | { event: "stage" | "stage-end"; name: Stage }
  | { event: "try"; method: Method; key: string; from: number; to: number; target: string; error: string; stolen: string }
  | { event: "chosen"; method: Method | "" }
  /** Only in a dry run: the title of each slide. */
  | { event: "slides"; titles: string[] }
  | { event: "turn"; stage: "full" | "other"; n: number; key: string; from: number; to: number; error?: string }
  | { event: "foreground"; process: string }
  | { event: "other-skipped"; reason: SkipReason }
  | { event: "stopped"; reason: string };

const STOP_REASONS: Record<string, string> = {
  "powerpoint-open": "PowerPoint 還開著",
  teacher: "你按了停止",
  "no-focus": "等了 3 分鐘，沒有點到試用視窗",
  "show-ended": "投影片中途被關掉了",
  error: "投影片打不開，不是你的錯",
  exited: "換頁的程式提早停了，不是你的錯",
};
const SKIP_REASONS: Record<SkipReason, string> = { "one-display": "只有一個螢幕", time: "時間不夠，所以先停", "not-moved": "投影片沒有移到另一個螢幕" };

const isRight = (t: { key: string; from: number; to: number }) => t.to === t.from + (t.key === "N" ? 1 : -1);
const KEY_NAMES: Record<string, string> = { N: "下一頁", P: "上一頁" };

/** The place of the first different character, from 1, or 0 when both are the same. */
export function firstDifference(want: string, got: string): number {
  const [a, b] = [[...want], [...got]];
  const at = a.findIndex((c, i) => c !== b[i]);
  return at >= 0 ? at + 1 : b.length > a.length ? a.length + 1 : 0;
}

function typingLines(name: string, want: string, typed: Typed | undefined): string[] {
  if (!typed) return [`${name}：沒有讀到收到的字`];
  const at = firstDifference(want, typed.text);
  const held = typed.compositions.length ? `輸入法先留住 ${typed.compositions.length} 次：${typed.compositions.map((c) => `「${c}」`).join("、")}` : "輸入法沒有留住字";
  if (!at) return [`${name}：${[...want].length} 個字全部正確。${held}`];
  const show = (c: string | undefined) => (c === undefined ? "沒有字" : `「${c}」`);
  return [
    `${name}：不正確。第 ${at} 個字不同：應該是${show([...want][at - 1])}，收到${show([...typed.text][at - 1])}。${held}`,
    `${name}，應該有 ${[...want].length} 個字：${want}`,
    `${name}，收到 ${[...typed.text].length} 個字：${typed.text}`,
  ];
}

/** `typed`: what arrived in the box of the trial window in each stage. */
export function judgePageTurns(events: PageTurnEvent[], typed: Partial<Record<Stage, Typed>>): TrialResult {
  const turns = events.filter((e) => e.event === "turn");
  const full = turns.filter((t) => t.stage === "full");
  const other = turns.filter((t) => t.stage === "other");
  const wrong = turns.filter((t) => !isRight(t));
  const thieves = events.filter((e) => e.event === "foreground").map((e) => e.process);
  const stopped = events.find((e) => e.event === "stopped");
  const skipped = events.find((e) => e.event === "other-skipped")?.reason;
  const noMethod = stopped?.reason === "no-method";
  const ran = (stage: Stage, done: unknown[], plan: string) => done.length === plan.length && !!typed[stage];
  const ended = !stopped && events.some((e) => e.event === "done") && ran("full", full, PAGE_PLAN) && (!!skipped || ran("other", other, OTHER_PLAN));
  const badText = (stage: Stage) => typed[stage] !== undefined && typed[stage].text !== STAGE_TEXT[stage];
  const why = noMethod
    ? "每一種換頁的方法都沒有用"
    : wrong.length
      ? `有 ${wrong.length} 次沒有換到對的頁`
      : thieves.length
        ? `別的視窗跳到前面（${thieves[0]}）`
        : badText("full") || badText("other")
          ? "打字有漏字或多字"
          : undefined;
  const tries = events.filter((e) => e.event === "try");
  const presenter = events.find((e) => e.event === "presenter");
  const open = !ended ? (STOP_REASONS[stopped?.reason ?? "exited"] ?? "沒有做完") : skipped && skipped !== "one-display" ? `另一個螢幕還沒試到：${SKIP_REASONS[skipped]}` : undefined;
  const failed = noMethod || (ended && !!why);
  const chosen = events.find((e) => e.event === "chosen");
  const pages = [
    ...(chosen ? [chosen.method ? `用「${METHODS[chosen.method]}」做完整的測試` : "沒有可以用的方法，所以沒有做完整的測試"] : []),
    `換頁：${full.filter(isRight).length}/${PAGE_PLAN.length} 次正確`,
    skipped ? `另一個螢幕：沒有做。${SKIP_REASONS[skipped]}` : `另一個螢幕換頁：${other.filter(isRight).length}/${OTHER_PLAN.length} 次正確`,
  ];
  const front = thieves.length ? `前景視窗被搶走 ${thieves.length} 次：${thieves.join("、")}` : "前景視窗被搶走 0 次";
  const text = typingLines("打字（輸入法關著）", TYPING_TEXT, typed.full);
  return {
    item: "A",
    title: "放映投影片時換頁 20 次",
    pass: failed ? false : open ? null : true,
    ...(failed ? { why } : open ? { open } : {}),
    short: [...pages, front, text[0]],
    lines: [
      ...(Object.keys(METHODS) as Method[]).flatMap((m) => {
        const mine = tries.filter((t) => t.method === m);
        if (!mine.length) return [];
        const works = mine.length === 2 && mine.every((t) => isRight(t) && !t.stolen);
        const each = mine.map((t) => `${KEY_NAMES[t.key]}：第 ${t.from} 頁到第 ${t.to} 頁，${t.error ? `回報錯誤：${t.error}` : "沒有回報錯誤"}，${t.stolen ? `前景變成 ${t.stolen}` : "前景沒有變"}`);
        return [`方法「${METHODS[m]}」：${works ? "可以用" : "不能用"}。送到 ${mine[0].target || "（找不到視窗）"}。${each.join("；")}`];
      }),
      ...events.filter((e) => e.event === "target").map((t) => `投影片的視窗：接收按鍵的是 ${t.focus || "（沒有）"}；子視窗有 ${t.children || "（沒有）"}`),
      ...pages,
      ...wrong.map((t) => `${t.stage === "other" ? "另一個螢幕" : ""}第 ${t.n} 次錯：要${KEY_NAMES[t.key]}，從第 ${t.from} 頁到第 ${t.to} 頁`),
      ...turns.filter((t) => t.error).map((t) => `${t.stage === "other" ? "另一個螢幕" : ""}第 ${t.n} 次換頁有回報錯誤：${t.error}`),
      front,
      ...text,
      ...(other.length ? typingLines("打字（另一個螢幕，輸入法關著）", OTHER_TEXT, typed.other) : []),
      ...(typed.compare ? typingLines("查輸入法用的打字（輸入法開著，不算成績）", PROBE_TEXT, typed.compare) : []),
      ...events.filter((e) => e.event === "input-method").map((m) => `開始打字時的輸入法：語言 ${m.layout}，開關 ${m.open}，模式 ${m.mode}`),
      ...(presenter
        ? [`PowerPoint 的「使用簡報者檢視畫面」：${presenter.now === presenter.was && presenter.registryNow === presenter.registryWas ? "和測試前一樣" : "和測試前不一樣，請檢查"}（${presenter.was} 到 ${presenter.now}，登錄檔「${presenter.registryWas}」到「${presenter.registryNow}」）`]
        : []),
    ],
  };
}

/** Start the real helper. `extra`: ["-Window", handle], or ["-DryRun"] in a test: a fake slide show and no window. */
export function launchPageTurns(script: string, extra: string[]): HelperProcess {
  const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
  return spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Plan", PAGE_PLAN, "-OtherPlan", OTHER_PLAN, "-TurnEveryMs", String(TURN_SECONDS * 1000),
      "-TextBase64", base64(TYPING_TEXT), "-ProbeBase64", base64(PROBE_TEXT), "-OtherBase64", base64(OTHER_TEXT), ...extra],
    { stdio: ["pipe", "pipe", "inherit"], windowsHide: true },
  );
}

/** Read the events of the helper until it ends. `proc.stdin` stays open: the helper stops when it closes. */
export function runPageTurns(proc: HelperProcess, seen: (e: PageTurnEvent) => void = () => {}): Promise<PageTurnEvent[]> {
  return new Promise((resolve, reject) => {
    const events: PageTurnEvent[] = [];
    const lines = createInterface({ input: proc.stdout });
    lines.on("line", (line) => {
      if (!line.startsWith("{")) return;
      const event = JSON.parse(line) as PageTurnEvent;
      events.push(event);
      seen(event);
    });
    proc.on("error", reject);
    lines.on("close", () => resolve(events));
  });
}
