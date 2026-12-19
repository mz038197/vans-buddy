// The result of one trial item of VC-329, as Markdown that the teacher can paste into the ticket.
// THROWAWAY code for the trial. It does not go to main.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** `pass` is null when a person must decide, or when the trial did not finish. */
export interface TrialResult {
  item: string;
  title: string;
  pass: boolean | null;
  /** Why `pass` is null. */
  open?: string;
  /** Why it did not pass, in words for the teacher. */
  why?: string;
  /** What Vans must still do, also after a good result. */
  todo?: string;
  lines: string[];
  /** The short lines for the end screen when the result could not be saved. Without it: `lines`. */
  short?: string[];
}

/**
 * All files of the trial. The folder is not the 夥伴資料夾 (~/.vansbuddy), and it is outside every git repo:
 * a recording can never be committed, and it stays when the worktree goes away.
 */
export const trialFolder = (home = homedir()) => path.join(home, ".vansbuddy-trial");

/**
 * Words of another program for the result file, which goes to Jira: no address of another page, no path, not too long.
 * Claude says the cause at the end, so the end stays.
 */
export function quote(text: string): string {
  const clean = text.replace(/https?:\/\/(?!127\.0\.0\.1)\S+/g, "（網址）").replace(/(?<![A-Za-z])[A-Za-z]:[\\/](?:[^\\/:"'，。]*[\\/])*[^\s\\/:"'，。]*/g, "（路徑）").replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 50)}…${clean.slice(-110)}` : clean;
}

export function toMarkdown(result: TrialResult, at: Date): string {
  const verdict = result.pass === null ? `還沒有結論：${result.open ?? "沒有做完"}` : result.pass ? "合格" : "不合格";
  return [`### ${result.item}. ${result.title}：${verdict}`, "", `時間：${at.toLocaleString("zh-TW", { hour12: false })}`, "", ...[...(result.todo ? [result.todo] : []), ...result.lines].map((l) => `- ${l}`), ""].join("\n");
}

/** The newest result of one item. null: none yet. */
export function lastPass(dir: string, item: string): boolean | null {
  const folder = path.join(dir, "results");
  if (!existsSync(folder)) return null;
  const newest = readdirSync(folder).filter((f) => new RegExp(`^${item}-\\d`).test(f)).sort().at(-1);
  return newest ? readFileSync(path.join(folder, newest), "utf8").split("\n")[0].endsWith("：合格") : null;
}

/** Write the result and return the file path. A new run never overwrites an old result. */
export function saveResult(dir: string, result: TrialResult, at: Date): string {
  const folder = path.join(dir, "results");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${result.item}-${at.toISOString().replace(/[:.]/g, "-")}.md`);
  writeFileSync(file, toMarkdown(result, at), { flag: "wx" });
  return file;
}
