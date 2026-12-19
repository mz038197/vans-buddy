// The offline voice of Windows, as sound files. The rest of the trials uses it in place of Vans.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Clip } from "./call";
import { readWav, trim, writeWav } from "./lecture-mix";

const LIMIT_MS = 30_000;

/** Make the sound files that are missing. `helper`: helpers/trial-voice.ps1. */
export async function speakToFiles(helper: string, folder: string, texts: string[]): Promise<Clip[]> {
  mkdirSync(folder, { recursive: true });
  const clips = texts.map((text) => ({ text, file: path.join(folder, `${createHash("sha256").update(text).digest("hex").slice(0, 16)}.wav`) }));
  const missing = clips.filter((c, i) => !existsSync(c.file) && clips.findIndex((x) => x.file === c.file) === i);
  if (!missing.length) return clips;
  const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const limit = setTimeout(() => proc.kill(), LIMIT_MS);
  const ended = new Promise<void>((resolve) => proc.on("close", () => resolve()).on("error", () => resolve()));
  proc.stdin.on("error", () => {});
  proc.stdin.end(missing.map((c) => `${JSON.stringify({ text: c.text, file: `${c.file}.new` })}\n`).join(""));
  const answers: string[] = [];
  for await (const line of createInterface({ input: proc.stdout })) answers.push(line);
  await ended;
  clearTimeout(limit);
  for (const [i, c] of missing.entries()) {
    // The voice adds silence at the end. A paid call must not wait for it.
    const short = answers[i] === "ok" ? trim(readWav(`${c.file}.new`)) : null;
    rmSync(`${c.file}.new`, { force: true });
    if (!short) throw new Error(answers[i]?.includes("no zh-TW") ? "這台電腦沒有台灣中文的離線語音" : "電腦的離線語音沒有念出來");
    writeWav(`${c.file}.tmp`, short);
    renameSync(`${c.file}.tmp`, c.file);
  }
  return clips;
}
