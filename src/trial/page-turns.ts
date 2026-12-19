// Trial A: turn the page 20 times in a running slide show, while keys arrive in the trial window.
// The work on the desktop is in helpers/trial-page-turn.ps1. This file starts it and judges its events.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { HelperProcess } from "../main/helper-process";
import type { TrialResult } from "./result";

/** N = next page, P = previous page. 14 forward and 6 back, so a page that does not move cannot look right. */
export const PAGE_PLAN = "NNNPNNNPNNPNNNPNNPNP";
/** What the helper types while the pages turn. The row number differs, so a lost part shows. */
export const TYPING_TEXT = Array.from({ length: 10 }, (_, i) => `第${i}行換頁測試abcdefg${i}XYZ，`).join("");

/** The time for one page turn. */
export const TURN_SECONDS = 1.5;

export type PageTurnEvent =
  /** `x`, `y`: the middle of the slide show in screen pixels. */
  | { event: "show-open"; x?: number; y?: number }
  | { event: "focus-needed" | "ready" | "typing-done" | "done" }
  /** Only in a dry run: the title of each slide. */
  | { event: "slides"; titles: string[] }
  | { event: "turn"; n: number; key: string; from: number; to: number }
  | { event: "foreground"; process: string }
  | { event: "stopped"; reason: string };

const STOP_REASONS: Record<string, string> = {
  "powerpoint-open": "PowerPoint 還開著",
  teacher: "你按了停止",
  "no-focus": "等了 3 分鐘，沒有點到試用視窗",
  "show-ended": "投影片中途被關掉了",
  error: "投影片打不開，不是你的錯",
  exited: "換頁的程式提早停了，不是你的錯",
};

/** `typed`: what arrived in the box of the trial window, or null when it was never read. */
export function judgePageTurns(events: PageTurnEvent[], typed: string | null, plan = PAGE_PLAN, text = TYPING_TEXT): TrialResult {
  const turns = events.filter((e) => e.event === "turn");
  const wrong = turns.filter((t) => t.to !== t.from + (t.key === "N" ? 1 : -1));
  const thieves = events.filter((e) => e.event === "foreground").map((e) => e.process);
  const stopped = events.find((e) => e.event === "stopped");
  const finished = !stopped && turns.length === plan.length && typed !== null && events.some((e) => e.event === "done");
  const why = wrong.length ? `有 ${wrong.length} 次沒有換到對的頁` : thieves.length ? `別的視窗跳到前面（${thieves[0]}）` : "打字有漏字或多字";
  return {
    item: "A",
    title: "放映投影片時換頁 20 次",
    pass: finished ? !wrong.length && !thieves.length && typed === text : null,
    why: finished ? why : undefined,
    ...(finished ? {} : { open: STOP_REASONS[stopped?.reason ?? "exited"] ?? "沒有做完" }),
    lines: [
      `換頁：${turns.length - wrong.length}/${plan.length} 次正確`,
      ...wrong.map((t) => `第 ${t.n} 次錯：要${t.key === "N" ? "下一頁" : "上一頁"}，從第 ${t.from} 頁到第 ${t.to} 頁`),
      thieves.length ? `前景視窗被搶走 ${thieves.length} 次：${thieves.join("、")}` : "前景視窗被搶走 0 次",
      typed === text ? `打字：${text.length} 個字全部正確` : `打字：不正確。應該有 ${text.length} 個字，收到 ${typed?.length ?? 0} 個字`,
    ],
  };
}

/** Start the real helper. `extra`: ["-Window", handle], or ["-DryRun"] in a test: a fake slide show and no window. */
export function launchPageTurns(script: string, extra: string[]): HelperProcess {
  const text = Buffer.from(TYPING_TEXT, "utf8").toString("base64");
  return spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Plan", PAGE_PLAN, "-TextBase64", text, "-TurnEveryMs", String(TURN_SECONDS * 1000), ...extra],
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
