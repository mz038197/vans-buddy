// The commands of the VC-329 trial: a (page turns), b (Chrome), c (earphone), d1 and d2 (lectures).
// THROWAWAY code. The steps for the teacher are in docs/trial/VC-329-steps.md.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { EarphoneKeySource } from "../main/earphone-key";
import { launchHelper } from "../main/helper-process";
import { CHROME_OPTIONS } from "../main/permission-settings";
import { AcpSessions } from "./acp-pair";
import { judgeChromeRounds, runChromeRounds, TestSite } from "./chrome-sessions";
import { judgePresses, PressTrial } from "./earphone-presses";
import { CUES, judgeLecture, LECTURE_SECONDS, listMicrophones, measure, microphoneInput, record } from "./lecture";
import { judgePageTurns, launchPageTurns, runPageTurns } from "./page-turns";
import { saveResult, toMarkdown, trialFolder, type TrialResult } from "./result";

const HELPERS = path.join(__dirname, "..", "..", "helpers");
const DATA = trialFolder();
const show = (text: string) => console.log(text);

/** Ctrl+C stops the running trial, which then saves what it has. A second Ctrl+C ends the program. */
let stopTrial: (() => void) | null = null;
function interrupt() {
  if (!stopTrial) process.exit(130);
  show("\n正在停止…");
  const stop = stopTrial;
  stopTrial = null;
  stop();
}
process.on("SIGINT", interrupt);

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on("SIGINT", () => {
      rl.close();
      interrupt();
    });
    rl.on("close", () => resolve(""));
    rl.question(question, (answer) => {
      resolve(answer.trim());
      rl.close();
    });
  });
}

async function pageTurns(): Promise<TrialResult> {
  const proc = launchPageTurns(path.join(HELPERS, "trial-page-turn.ps1"));
  stopTrial = () => proc.stdin.end();
  const events = await runPageTurns(proc, (e) => {
    if (e.event === "focus-needed") show("請點一下「VC-329 trial A」視窗。");
    if (e.event === "ready") show("開始了，不要碰鍵盤和滑鼠。");
  });
  return judgePageTurns(events);
}

async function chrome(): Promise<TrialResult> {
  const cwd = path.join(DATA, "workspace");
  mkdirSync(cwd, { recursive: true });
  const adapter = path.dirname(require.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
  const sessions = new AcpSessions({
    command: process.execPath,
    args: [path.join(adapter, "dist", "index.js")],
    cwd,
    // Only Chrome. The trial needs no files, no commands and no other way to reach a web page.
    claudeOptions: { ...CHROME_OPTIONS, disallowedTools: ["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "Agent"] },
  });
  const site = new TestSite();
  let stopped = false;
  stopTrial = () => {
    stopped = true;
    sessions.close();
  };
  try {
    await site.start();
    await sessions.start();
    const runs = await runChromeRounds(sessions, site, show, () => stopped);
    return judgeChromeRounds(runs, site.events);
  } catch (err) {
    if (!stopped) throw err;
    return judgeChromeRounds([], site.events);
  } finally {
    sessions.close();
    site.close();
  }
}

async function earphone(): Promise<TrialResult> {
  const trial = new PressTrial({
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    },
    show,
    teacherSlipped: async () => (await ask("  是你按錯了嗎？是：輸入 y 再按 Enter。不是：直接按 Enter。")).toLowerCase() === "y",
  });
  const source = new EarphoneKeySource(launchHelper(path.join(HELPERS, "earphone-key.ps1")), {
    pressed: () => trial.pressed("single"),
    doublePressed: () => trial.pressed("double"),
    exited: () => {
      show("耳機鍵的輔助程式停了。");
      trial.stop();
    },
  });
  stopTrial = () => trial.stop();
  source.start();
  try {
    show("等 5 秒，讓耳機接上。");
    await new Promise((r) => setTimeout(r, 5000));
    return judgePresses(await trial.run());
  } finally {
    source.stop();
  }
}

async function lecture(part: 1 | 2): Promise<TrialResult> {
  const microphones = await listMicrophones();
  if (!microphones.length) throw new Error("找不到麥克風");
  microphones.forEach((m, i) => show(`${i + 1}. ${m}`));
  const chosen = microphones[Number(await ask("要用哪一個麥克風？輸入號碼：")) - 1];
  if (!chosen) throw new Error("沒有這個號碼，請重新開始");
  const folder = path.join(DATA, "recordings");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `lecture-${part}-${new Date().toISOString().replace(/[:.]/g, "-")}.wav`);
  let shown = 0;
  let minute = -1;
  const recording = record(microphoneInput(chosen), file, LECTURE_SECONDS, part === 2 ? CUES : [], (seconds, cue) => {
    if (cue) show(`\n>>> 請說（${++shown}/${CUES.length}）：${cue.text}\n`);
    else if (Math.floor(seconds / 60) > minute) show(`已經錄了 ${(minute = Math.floor(seconds / 60))} 分鐘`);
  });
  stopTrial = recording.stop;
  await recording.done;
  return judgeLecture(part, file, await measure(file), shown);
}

const TRIALS: Record<string, { about: string; run: () => Promise<TrialResult> }> = {
  a: { about: "會打開 PowerPoint 並放映，大約 1 分鐘。這段時間不要碰鍵盤和滑鼠。", run: pageTurns },
  b: { about: "會在你的 Chrome 開兩組測試分頁。這段時間不要用 Chrome。", run: chrome },
  c: { about: "會接收耳機鍵。請先戴好 AirPods，並關掉夥伴的耳機鍵和其他播放程式。", run: earphone },
  d1: { about: "會用麥克風錄 10 分鐘。教室裡不能有學生。", run: () => lecture(1) },
  d2: { about: "會用麥克風錄 10 分鐘，中間顯示 10 句話請你說。教室裡不能有學生。", run: () => lecture(2) },
};

async function main() {
  const trial = TRIALS[process.argv[2] ?? ""];
  if (!trial) {
    show("用法：node dist/trial/main.js a（或 b、c、d1、d2）。步驟在 docs/trial/VC-329-steps.md。");
    process.exitCode = 2;
    return;
  }
  // The trials use the real desktop, so only a person at the keyboard can start one.
  if (!process.stdin.isTTY) throw new Error("請在終端機裡自己執行，不能由別的程式啟動。");
  show(trial.about);
  if ((await ask("準備好了就輸入 go 再按 Enter，其他的就取消：")).toLowerCase() !== "go") return;
  const result = await trial.run();
  stopTrial = null;
  const at = new Date();
  const file = saveResult(DATA, result, at);
  show(`\n${toMarkdown(result, at)}\n結果存在：${file}`);
}

main().catch((err) => {
  console.error(`沒有做完：${(err as Error).message}`);
  process.exitCode = 1;
});
