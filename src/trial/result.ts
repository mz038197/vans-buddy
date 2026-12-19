// The result of one trial item of VC-329, as Markdown that the teacher can paste into the ticket.
// THROWAWAY code for the trial. It does not go to main.
import { mkdirSync, writeFileSync } from "node:fs";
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
  lines: string[];
  /** The short lines for the end screen when the result could not be saved. Without it: `lines`. */
  short?: string[];
}

/**
 * All files of the trial. The folder is not the 夥伴資料夾 (~/.vansbuddy), and it is outside every git repo:
 * a recording can never be committed, and it stays when the worktree goes away.
 */
export const trialFolder = (home = homedir()) => path.join(home, ".vansbuddy-trial");

export function toMarkdown(result: TrialResult, at: Date): string {
  const verdict = result.pass === null ? `還沒有結論：${result.open ?? "沒有做完"}` : result.pass ? "合格" : "不合格";
  return [`### ${result.item}. ${result.title}：${verdict}`, "", `時間：${at.toLocaleString("zh-TW", { hour12: false })}`, "", ...result.lines.map((l) => `- ${l}`), ""].join("\n");
}

/** Write the result and return the file path. A new run never overwrites an old result. */
export function saveResult(dir: string, result: TrialResult, at: Date): string {
  const folder = path.join(dir, "results");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${result.item}-${at.toISOString().replace(/[:.]/g, "-")}.md`);
  writeFileSync(file, toMarkdown(result, at), { flag: "wx" });
  return file;
}
