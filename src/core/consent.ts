// What the teacher agreed to in a 確認點 (ADR 0012). A 同意 belongs to the agent that asked. Each target opens the 工具關卡 one time.
import type { AgreedStep, Clock } from "./ports";
import type { StepInput } from "./step-check";
import type { ConfirmedAction, ConfirmedStep } from "./teacher-question";

/** After this, the teacher does not expect the step any more. The same time as for an answer. */
export const CONSENT_LIMIT_MS = 10 * 60_000;

/** `stopped`: the last step that the gate stopped before the teacher agreed. */
interface Consent { by: string; agreed: AgreedStep; untilMs: number; stopped?: string }

/** A step that needs a 同意. `action`: what it does, when that is sure. */
export interface NeedsConsent { tool: string; input: StepInput; action?: ConfirmedAction }

export class Consents {
  /** Oldest first. `agreed.targets` has only the targets that no step used yet. */
  private open: Consent[] = [];
  /** The last step of each agent that had no 同意. */
  private readonly stopped = new Map<string, string>();

  constructor(private readonly clock: Clock) {}

  add(by: string, agreed: AgreedStep): void {
    this.open.push({ by, agreed, untilMs: this.clock.now() + CONSENT_LIMIT_MS, stopped: this.stopped.get(by) });
    this.stopped.delete(by);
  }

  /**
   * `by` changed something that the teacher can have heard. A file that the teacher wants to delete is still the same file, so
   * 刪除 stays.
   */
  contentChanged(by: string): void {
    this.open = this.open.filter((one) => one.by !== by || one.agreed.action === "delete");
  }

  clear(): void {
    this.open = [];
    this.stopped.clear();
  }

  /**
   * Take the 同意 for this step. False: there is none. `covered`: the small model compares, when the words alone do not tell it.
   * `stillAsked`: after a wait, the step can be over. Then it must not use up anything.
   */
  async use(by: string, step: NeedsConsent, { covered, stillAsked }: { covered(agreed: AgreedStep, stoppedBefore: boolean): Promise<number[]>; stillAsked(): boolean }): Promise<boolean> {
    const key = JSON.stringify([step.tool, step.input]);
    for (const one of this.open.filter((consent) => consent.by === by)) {
      if (step.action !== undefined && step.action !== one.agreed.action) continue;
      const { targets } = one.agreed;
      const numbers = sameTargets(one.agreed, step) ?? (await covered(one.agreed, one.stopped === key));
      // During the wait another step can have used it, and the time can be over.
      if (!stillAsked()) return false;
      if (!this.open.includes(one) || one.agreed.targets !== targets || one.untilMs <= this.clock.now()) continue;
      if (!numbers.length || numbers.some((n) => !targets[n])) continue;
      one.agreed = { ...one.agreed, targets: targets.filter((_, i) => !numbers.includes(i)) };
      if (!one.agreed.targets.length) this.open = this.open.filter((consent) => consent !== one);
      return true;
    }
    this.stopped.set(by, key);
    return false;
  }
}

// ---- is it the same thing? ----

/** The numbers of the targets, [] when it is something else, or null when the words alone do not tell it. */
function sameTargets({ targets }: AgreedStep, { tool, input }: NeedsConsent): number[] | null {
  if (tool === "mcp__agent-desktop__desktop_close_app") {
    const app = (name: unknown) => String(name).toLowerCase().replace(/\.exe$/, "");
    const n = targets.findIndex(({ name, exact }) => app(exact ?? name) === app(input.app));
    return n < 0 ? null : [n];
  }
  const files = deletedFiles(tool, input.command);
  const known = targets.map(({ exact }) => (exact === undefined ? null : fullPath(exact)));
  if (!files) return null;
  const numbers = files.map((file) => known.indexOf(file));
  if (numbers.every((n) => n >= 0)) return new Set(numbers).size === numbers.length ? numbers : [];
  return known.includes(null) ? null : [];
}

/** A Windows path from its drive on, always written the same way. null: a relative path, or not a path. */
function fullPath(path: string): string | null {
  const windows = path.replace(/^\/([a-z])\//i, "$1:/").replace(/[\\/]+/g, "\\").toLowerCase();
  return /^[a-z]:\\/.test(windows) && !/(?:^|\\)\.\.?(?:\\|$)/.test(windows) ? windows.replace(/\\$/, "") : null;
}

/** The files of a plain delete command. null: the command does more, or it is not plain, for example with a wildcard. */
function deletedFiles(tool: string, command: unknown): string[] | null {
  if (typeof command !== "string" || /[*?[\]$`;&|<>(){}~\n]/.test(command)) return null;
  const powershell = tool === "PowerShell";
  if (tool !== "Bash" && !powershell) return null;
  const [name, rest] = [/^\s*(\S+)/.exec(command)?.[1] ?? "", command.replace(/^\s*\S+/, "")];
  if (!(powershell ? /^(?:remove-item|ri|rm|del|erase)$/i : /^(?:rm|unlink)$/).test(name)) return null;
  const files: string[] = [];
  const word = powershell ? /[\s,]+(?:"([^"]*)"|'([^']*)'|([^\s"',]+))(?=[\s,]|$)/y : /\s+(?:"([^"]*)"|'([^']*)'|([^\s"'\\]+))(?=\s|$)/y;
  const end = rest.trimEnd().length;
  while (word.lastIndex < end) {
    const found = word.exec(rest);
    if (!found) return null;
    const [, double, single, bare] = found;
    if (bare?.startsWith("-")) {
      if (!/^(?:-f|--|-force|-literalpath|-path)$/i.test(bare)) return null;
      continue;
    }
    const file = fullPath(double ?? single ?? bare);
    if (file === null) return null;
    files.push(file);
  }
  return files.length ? files : null;
}

// ---- can the teacher know what the question is about? ----

/** One of these words must be in the question. The question is in the 夥伴語言. */
const ACTION_WORDS: Record<ConfirmedAction, RegExp> = {
  pay: /付|買|購|訂|結帳|下單|pay|buy|purchase|order|book|check ?out/i,
  send: /送|寄|傳|發|貼|提交|交出|send|submit|post|publish|share|reply/i,
  delete: /刪|移除|清空|清除|丟|覆蓋|取代|delete|remove|erase|clear|overwrite|replace/i,
  close: /關|結束|離開|不儲存|不存|close|quit|exit|discard|without saving/i,
  other: /./,
};
const ACTION_NAMES: Record<ConfirmedAction, string> = { pay: "付款", send: "送出", delete: "刪除", close: "關閉", other: "" };

const isPath = (exact: string) => /^(?:[a-z]:)?[\\/]/i.test(exact);
/** The file name without its folder and its ending. */
const fileName = (path: string) => path.replace(/[\\/]+$/, "").replace(/^.*[\\/]/, "").replace(/(?!^)\.\w+$/, "");

/** Why the question does not tell the teacher what the step does, for Claude Code. null: it does. */
export function unclearQuestion(question: string, step: Partial<ConfirmedStep>): string | null {
  const { action, targets } = step;
  if (!action) return "沒有填 action。";
  if (!targets?.length) return "沒有填 targets。";
  if (!ACTION_WORDS[action].test(question)) return `問題沒有說要「${ACTION_NAMES[action]}」。`;
  // The longest name first: 「報告」 is also in 「報告2」.
  let rest = question.toLowerCase();
  for (const { name, exact } of [...targets].sort((a, b) => b.name.length - a.name.length)) {
    const said = name.trim().toLowerCase();
    if (!said || !rest.includes(said)) return `問題沒有說出「${name}」。`;
    rest = rest.replace(said, () => "\n");
    if (exact !== undefined && isPath(exact) && !sameName(said, exact)) return `「${name}」和「${exact}」不是同一個名稱。`;
  }
  return null;
}
const sameName = (said: string, path: string) => {
  const file = fileName(path).toLowerCase();
  return file.includes(said) || said.includes(file);
};
