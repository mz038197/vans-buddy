// Trial D: record two lectures of 10 minutes with ffmpeg. In the second one, the screen shows 10 sentences
// for the teacher to say to the 夥伴. Nothing goes to the network.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { TrialResult } from "./result";

export const LECTURE_SECONDS = 600;
/** Below this peak, the microphone was probably wrong or muted. */
const QUIET_PEAK_DB = -30;

export interface Cue { atSeconds: number; text: string }

/** 10 sentences for the 夥伴, one every 55 seconds. No 「掛斷」 or 「先這樣」: in trial H they would end the 通話. */
export const CUES: Cue[] = [
  "夥伴，下一頁。",
  "夥伴，幫我打開小畫家。",
  "夥伴，現在幾點？",
  "夥伴，回到上一頁。",
  "夥伴，幫我搜尋台灣黑熊的圖片。",
  "夥伴，把視窗切到 Chrome。",
  "夥伴，幫我找本週的簡報檔案。",
  "夥伴，打開 Python 的官方網站。",
  "夥伴，把這個網頁往下捲。",
  "夥伴，剛剛那件事做好了嗎？",
].map((text, i) => ({ atSeconds: 45 + i * 55, text }));

/** The microphone names in the output of `ffmpeg -list_devices true -f dshow -i dummy`. */
export function microphoneNames(ffmpegOutput: string): string[] {
  return [...ffmpegOutput.matchAll(/"([^"]+)" \([^)]*\baudio\b[^)]*\)/g)].map((m) => m[1]);
}

/** Run ffmpeg to its end and return what it wrote to stderr. */
function ffmpegText(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", ["-hide_banner", "-nostdin", ...args], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let text = "";
    proc.stderr.setEncoding("utf8").on("data", (d) => (text += d));
    proc.on("error", reject);
    proc.on("close", () => resolve(text));
  });
}

export const listMicrophones = async () => microphoneNames(await ffmpegText(["-list_devices", "true", "-f", "dshow", "-i", "dummy"]));
export const microphoneInput = (name: string) => ["-f", "dshow", "-i", `audio=${name}`];

export interface Recording { done: Promise<void>; stop(): void }

/**
 * Record to `file` (WAV, mono). The cues follow the time in the recording, not the clock on the wall.
 * `seen` gets the recorded seconds about twice a second. An existing file is never overwritten.
 */
export function record(input: string[], file: string, seconds: number, cues: Cue[], seen: (seconds: number, cue?: Cue) => void): Recording {
  const proc = spawn(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-n", ...input, "-t", String(seconds), "-ac", "1", "-ar", "48000", file],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  if (cues.length) writeFileSync(file.replace(/\.wav$/, ".json"), JSON.stringify(cues, null, 2));
  const waiting = [...cues];
  let problem = "";
  proc.stderr.setEncoding("utf8").on("data", (d) => (problem += d));
  proc.stdin.on("error", () => {}); // ffmpeg can end before the 「q」.
  createInterface({ input: proc.stdout }).on("line", (line) => {
    const at = /^out_time_us=(\d+)/.exec(line);
    if (!at) return;
    const now = Number(at[1]) / 1e6;
    seen(now);
    while (waiting.length && waiting[0].atSeconds <= now) seen(now, waiting.shift());
  });
  return {
    done: new Promise((resolve, reject) => {
      proc.on("error", reject);
      proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(problem.trim() || `ffmpeg 結束（${code}）`))));
    }),
    stop: () => void proc.stdin.write("q"),
  };
}

export interface Measured { seconds: number; peakDb: number }

export async function measure(file: string): Promise<Measured> {
  const text = await ffmpegText(["-i", file, "-af", "volumedetect", "-f", "null", "-"]);
  const length = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
  const peak = /max_volume: (-?[\d.]+|-inf) dB/.exec(text);
  if (!length || !peak) throw new Error("讀不到錄音檔的長度和音量");
  return {
    seconds: Number(length[1]) * 3600 + Number(length[2]) * 60 + Number(length[3]),
    peakDb: peak[1] === "-inf" ? -Infinity : Number(peak[1]),
  };
}

/** The program checks the length and the volume. Only a person can hear if there is another voice. */
export function judgeLecture(part: 1 | 2, file: string, m: Measured, shown: number): TrialResult {
  const whole = m.seconds >= LECTURE_SECONDS - 1;
  const quiet = m.peakDb < QUIET_PEAK_DB;
  const open = !whole ? "提早停止，長度不夠" : quiet ? "聲音太小，請檢查麥克風後重錄" : "請 Vans 從頭聽到尾，確認沒有別人的聲音";
  return {
    item: `D${part}`,
    title: `講課錄音第 ${part} 段`,
    pass: null,
    open,
    lines: [
      `長度：${Math.floor(m.seconds / 60)} 分 ${Math.floor(m.seconds % 60)} 秒`,
      `最大音量：${m.peakDb} dB${quiet ? "（太小）" : ""}`,
      ...(part === 2 ? [`顯示了 ${shown}/${CUES.length} 句對夥伴說的話`] : []),
      `檔案：${file}`,
    ],
  };
}
