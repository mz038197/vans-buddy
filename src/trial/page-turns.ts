// Trial A turns the pages of a slide show with the commands of PowerPoint itself, while keys arrive in the trial window.
// It has two stages: 20 pages on the main display, then a short run on another display.
// The work on the desktop is in helpers/trial-page-turn.ps1. This file starts it and judges its events.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { HelperProcess } from "../main/helper-process";
import { quote, type TrialResult } from "./result";

/** N = next page, P = previous page. 14 forward and 6 back, so a page that does not move cannot look right. */
export const PAGE_PLAN = "NNNPNNNPNNPNNNPNNPNP";
/** The short run on the other display. */
export const OTHER_PLAN = "NNPNNP";
const rows = (n: number) => Array.from({ length: n }, (_, i) => `第${i}行換頁測試abcdefg${i}XYZ，`).join("");
/** What the helper types while the pages turn. The row number differs, so a lost part shows. */
export const TYPING_TEXT = rows(10);
export const OTHER_TEXT = rows(2);

/** The time for one page turn. */
export const TURN_SECONDS = 1.5;

export type Stage = "full" | "other";
export const STAGE_TEXT: Record<Stage, string> = { full: TYPING_TEXT, other: OTHER_TEXT };

/** The result lines of a run without an error. src/trial/driver.ts looks for them. */
export const RIGHT = {
  full: `換頁：${PAGE_PLAN.length}/${PAGE_PLAN.length} 次正確`,
  other: `另一個螢幕換頁：${OTHER_PLAN.length}/${OTHER_PLAN.length} 次正確`,
  typing: `打字：${TYPING_TEXT.length} 個字全部正確`,
  otherTyping: `另一個螢幕打字：${OTHER_TEXT.length} 個字全部正確`,
};

/** Why the trial stopped, or why there is no complete run on the other display. */
const REASONS = {
  "powerpoint-open": "PowerPoint 還開著",
  teacher: "你按了停止",
  "no-focus": "等了 40 秒，沒有點到試用視窗",
  "too-long": "時間到了，所以先停",
  time: "剩下的時間不夠，所以先停",
  "one-display": "只有一個螢幕",
  "no-powerpoint": "PowerPoint 打不開",
  "no-slides": "PowerPoint 打開了，但是做不出測試用的投影片",
  "show-not-open": "PowerPoint 打開了，但是投影片沒有開始放映",
  "no-show-window": "投影片開始放映了，但是程式找不到它的視窗",
  "old-show-open": "第一次的投影片關不掉",
  "not-moved": "投影片沒有移到另一個螢幕",
  "show-ended": "投影片中途被關掉了",
  error: "PowerPoint 在換頁時回報錯誤",
  stuck: "PowerPoint 一直沒有回應，所以停掉了",
  exited: "換頁的程式自己停了，原因不明",
} as const;
export type Reason = keyof typeof REASONS;

export type PageTurnEvent =
  /** The Presenter View setting of PowerPoint before and after. -1: on, 0: off, null: not read. */
  | { event: "presenter"; was: number | null; now: number | "unknown"; registryWas: string; registryNow: string }
  /** `x`, `y`: the middle of the slide show in screen pixels. `main`: it is on the main display. */
  | { event: "show-open"; x: number; y: number; size: string; main: boolean }
  /** `still-open`: PowerPoint did not end. */
  | { event: "focus-needed" | "done" | "still-open" }
  | { event: "stage" | "stage-end"; name: Stage }
  /** Only in a dry run: the title of each slide. */
  | { event: "slides"; titles: string[] }
  | { event: "turn"; stage: Stage; n: number; key: string; from: number; to: number; error: string }
  | { event: "foreground"; process: string }
  /** `detail`: the words of PowerPoint or Windows, when the reason does not say it all. */
  | { event: "other-skipped"; reason: Reason; detail: string }
  | { event: "stopped"; reason: Reason; detail: string };

const isRight = (t: { key: string; from: number; to: number }) => t.to === t.from + (t.key === "N" ? 1 : -1);

/** The place of the first different character, from 1, or 0 when both are the same. */
export function firstDifference(want: string, got: string): number {
  const [a, b] = [[...want], [...got]];
  const at = a.findIndex((c, i) => c !== b[i]);
  return at >= 0 ? at + 1 : b.length > a.length ? a.length + 1 : 0;
}

function typingLines(name: string, want: string, got: string | undefined): string[] {
  if (got === undefined) return [`${name}：沒有讀到收到的字`];
  const at = firstDifference(want, got);
  if (!at) return [`${name}：${[...want].length} 個字全部正確`];
  const show = (c: string | undefined) => (c === undefined ? "沒有字" : `「${c}」`);
  return [
    `${name}：不正確。第 ${at} 個字不同：應該是${show([...want][at - 1])}，收到${show([...got][at - 1])}`,
    `${name}，應該有 ${[...want].length} 個字：${want}`,
    `${name}，收到 ${[...got].length} 個字：${got}`,
  ];
}

/** `typed`: what arrived in the box of the trial window in each stage. */
export function judgePageTurns(events: PageTurnEvent[], typed: Partial<Record<Stage, string>>): TrialResult {
  const turns = events.filter((e) => e.event === "turn");
  const full = turns.filter((t) => t.stage === "full");
  const other = turns.filter((t) => t.stage === "other");
  const wrong = turns.filter((t) => !isRight(t));
  const thieves = events.filter((e) => e.event === "foreground").map((e) => e.process);
  const shows = events.filter((e) => e.event === "show-open");
  const skipped = events.find((e) => e.event === "other-skipped");
  const done = events.some((e) => e.event === "done");
  // The helper can end without a word, for example when Windows ends it.
  const stopped = events.find((e) => e.event === "stopped") ?? (done ? undefined : { reason: "exited" as Reason, detail: "" });
  const badText = (stage: Stage) => typed[stage] !== undefined && typed[stage] !== STAGE_TEXT[stage];
  // The stage "full" belongs on the main display. When the show stayed elsewhere, the names change places.
  const stayedOnOther = shows[0]?.main === false;
  const [first, second] = stayedOnOther ? ["另一個螢幕", "主螢幕"] : ["主螢幕", "另一個螢幕"];
  const leftOpen = events.some((e) => e.event === "still-open" || (e.event === "stopped" && e.reason === "stuck"));
  const unread = typed.full === undefined || (!skipped && typed.other === undefined);
  const why = wrong.length
    ? `有 ${wrong.length} 次沒有換到對的頁`
    : thieves.length
      ? `別的視窗跳到前面（${thieves[0]}）`
      : badText("full") || (!skipped && badText("other"))
        ? "打字有漏字或多字"
        : undefined;
  const open = stopped
    ? REASONS[stopped.reason]
    : skipped && skipped.reason !== "one-display"
      ? `${first}做完了。${second}沒有做完：${REASONS[skipped.reason]}`
      : unread
        ? "沒有讀到打進去的字"
        : stayedOnOther
          ? "20 次都在另一個螢幕做，因為投影片沒有移到主螢幕"
          : undefined;
  const failed = !stopped && !!why;
  const details = [...new Set([stopped?.detail, skipped?.detail])].filter(Boolean).map((d) => `錯誤訊息：${quote(d!)}`);
  const where = (n: number, name: string) => (shows[n] ? [`${name}在${shows[n].main ? "主螢幕" : "另一個螢幕"}（${shows[n].size}）`] : []);
  const pages = [
    `換頁：${full.filter(isRight).length}/${PAGE_PLAN.length} 次正確${full.length < PAGE_PLAN.length ? `，只做了 ${full.length} 次` : ""}`,
    ...(skipped ? [`${second}：沒有做完。${REASONS[skipped.reason]}`] : []),
    ...(other.length ? [`${second}換頁：${other.filter(isRight).length}/${OTHER_PLAN.length} 次正確`] : []),
  ];
  const front = thieves.length ? `前景視窗被搶走 ${thieves.length} 次：${thieves.join("、")}` : "前景視窗被搶走 0 次";
  const text = typingLines("打字", TYPING_TEXT, typed.full);
  const presenter = events.find((e) => e.event === "presenter");
  const at = (t: { stage: Stage; n: number }) => `${t.stage === "other" ? second : ""}第 ${t.n} 次`;
  return {
    item: "A",
    title: "放映投影片時換頁 20 次",
    pass: failed ? false : open ? null : true,
    ...(failed ? { why } : open ? { open } : {}),
    short: [...pages, front, text[0]],
    ...(leftOpen ? { todo: "PowerPoint 可能還開著。請自己關掉它，不用存檔。" } : {}),
    lines: [
      ...details,
      "換頁的方法：PowerPoint 自己的命令",
      ...where(0, "第一次放映"),
      ...where(1, "第二次放映"),
      ...pages,
      ...wrong.map((t) => `${at(t)}錯：要${t.key === "N" ? "下一頁" : "上一頁"}，從第 ${t.from} 頁到第 ${t.to} 頁`),
      ...turns.filter((t) => t.error).map((t) => `${at(t)}換頁有回報錯誤：${quote(t.error)}`),
      front,
      ...text,
      ...(other.length ? typingLines(`${second}打字`, OTHER_TEXT, typed.other) : []),
      ...(presenter
        ? [`PowerPoint 的「使用簡報者檢視畫面」：${presenter.now === presenter.was && presenter.registryNow === presenter.registryWas ? "和測試前一樣" : "和測試前不一樣，請檢查"}`]
        : []),
    ],
  };
}

/** Start the real helper. `extra`: ["-Window", handle], or ["-DryRun"]: a fake slide show that nobody can see. */
export function launchPageTurns(script: string, extra: string[]): HelperProcess {
  const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
  return spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Plan", PAGE_PLAN, "-OtherPlan", OTHER_PLAN, "-TurnEveryMs", String(TURN_SECONDS * 1000),
      "-TextBase64", base64(TYPING_TEXT), "-OtherBase64", base64(OTHER_TEXT), ...extra],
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
