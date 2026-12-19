// Trial A: turn the page 20 times in a running slide show, while keys arrive in another window.
// The work on the desktop is in helpers/trial-page-turn.ps1. This file starts it and judges its events.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { HelperProcess } from "../main/helper-process";
import type { TrialResult } from "./result";

/** N = next page, P = previous page. 14 forward and 6 back, so a page that does not move cannot look right. */
export const PAGE_PLAN = "NNNPNNNPNNPNNNPNNPNP";
/** What the helper types while the pages turn. The row number differs, so a lost part shows. */
export const TYPING_TEXT = Array.from({ length: 10 }, (_, i) => `第${i}行換頁測試abcdefg${i}XYZ，`).join("");

export type PageTurnEvent =
  | { event: "focus-needed" | "ready" | "done" }
  /** Only in a dry run: the title of each slide. */
  | { event: "slides"; titles: string[] }
  | { event: "turn"; n: number; key: string; from: number; to: number }
  | { event: "foreground"; process: string }
  | { event: "typed"; base64: string }
  | { event: "stopped"; reason: string };

const STOP_REASONS: Record<string, string> = {
  "powerpoint-open": "PowerPoint 已經開著。請先存檔並關掉 PowerPoint，再重新開始",
  teacher: "中途停止，或試用視窗沒有拿到前景",
  error: "程式出錯，原因在上面的訊息",
  exited: "輔助程式提早結束",
};

export function judgePageTurns(events: PageTurnEvent[], plan = PAGE_PLAN, text = TYPING_TEXT): TrialResult {
  const turns = events.filter((e) => e.event === "turn");
  const wrong = turns.filter((t) => t.to !== t.from + (t.key === "N" ? 1 : -1));
  const thieves = events.filter((e) => e.event === "foreground").map((e) => e.process);
  const typedEvent = events.find((e) => e.event === "typed");
  const typed = typedEvent ? Buffer.from(typedEvent.base64, "base64").toString("utf8") : "";
  const stopped = events.find((e) => e.event === "stopped");
  const finished = !stopped && turns.length === plan.length && !!typedEvent && events.some((e) => e.event === "done");
  return {
    item: "A",
    title: "放映投影片時換頁 20 次",
    pass: finished ? !wrong.length && !thieves.length && typed === text : null,
    ...(finished ? {} : { open: STOP_REASONS[stopped?.reason ?? "exited"] ?? "沒有做完" }),
    lines: [
      `換頁：${turns.length - wrong.length}/${plan.length} 次正確`,
      ...wrong.map((t) => `第 ${t.n} 次錯：要${t.key === "N" ? "下一頁" : "上一頁"}，從第 ${t.from} 頁到第 ${t.to} 頁`),
      thieves.length ? `前景視窗被搶走 ${thieves.length} 次：${thieves.join("、")}` : "前景視窗被搶走 0 次",
      typed === text ? `打字：${text.length} 個字全部正確` : `打字：不正確。應該有 ${text.length} 個字，收到 ${typed.length} 個字`,
    ],
  };
}

/** Start the real helper. `extra` is for tests: ["-DryRun"] uses a fake slide show and no window. */
export function launchPageTurns(script: string, extra: string[] = []): HelperProcess {
  const text = Buffer.from(TYPING_TEXT, "utf8").toString("base64");
  return spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Plan", PAGE_PLAN, "-TextBase64", text, ...extra],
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
