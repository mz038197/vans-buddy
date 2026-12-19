// The commands of trial D of VC-329: d1 and d2 (lectures). Trials A, B and C have a window: helpers/trial-open.js.
// THROWAWAY code. The steps for the teacher are in docs/trial/VC-329-steps.md.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { CUES, judgeLecture, LECTURE_SECONDS, listMicrophones, measure, microphoneInput, record } from "./lecture";
import { saveResult, toMarkdown, trialFolder, type TrialResult } from "./result";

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
  d1: { about: "會用麥克風錄 10 分鐘。教室裡不能有學生。", run: () => lecture(1) },
  d2: { about: "會用麥克風錄 10 分鐘，中間顯示 10 句話請你說。教室裡不能有學生。", run: () => lecture(2) },
};

async function main() {
  const trial = TRIALS[process.argv[2] ?? ""];
  if (!trial) {
    show("用法：node dist/trial/main.js d1（或 d2）。A、B、C 請點兩下「開始試用.vbs」。步驟在 docs/trial/VC-329-steps.md。");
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
