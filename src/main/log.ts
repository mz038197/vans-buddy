// The 夥伴 log: <userData>/buddy.log. It records states and how long each step took.
// It never records the API Key, the teacher's words or Claude Code's replies.
import { appendFileSync, renameSync, statSync } from "node:fs";
import path from "node:path";

export type Log = (line: string) => void;

const MAX_BYTES = 1_000_000;

export function fileLog(dataDir: string): Log {
  const file = path.join(dataDir, "buddy.log");
  try {
    if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.old`);
  } catch {
    // No log yet.
  }
  return (line) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // A log that fails must not stop the 夥伴.
    }
  };
}

/** Log the start, the end and the time of one async step. Only the name goes into the log. */
export async function timed<T>(log: Log, name: string, run: () => Promise<T>): Promise<T> {
  const start = Date.now();
  log(`${name} start`);
  try {
    const value = await run();
    log(`${name} ok ${Date.now() - start}ms`);
    return value;
  } catch (err) {
    log(`${name} failed ${Date.now() - start}ms: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
}
