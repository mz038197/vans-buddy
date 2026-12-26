// What the teacher agreed to in a 確認點 (ADR 0012). A 同意 belongs to the agent that asked. Each target opens the 工具關卡 one time.
import type { AgreedStep, Clock, DoneStep } from "./ports";
import { isClick, type StepInput } from "./step-check";
import type { ConfirmedAction, ConfirmedStep, ConfirmedTarget } from "./teacher-question";

/** After this, the teacher does not expect the step any more. The same time as for an answer. */
export const CONSENT_LIMIT_MS = 10 * 60_000;

/** `stopped`: the last step that the gate stopped before the teacher agreed. `several`: the teacher heard more than one target. `since`: what `by` did after the 同意. `moved`: one of these steps can have put another file at the same path. */
export interface Consent { readonly by: string; agreed: AgreedStep; untilMs: number; stopped?: string; several: boolean; since: DoneStep[]; moved: boolean }

/** A step that needs a 同意. `action`: what it does, when that is sure. */
export interface NeedsConsent { tool: string; input: StepInput; action?: ConfirmedAction }
/** What the small model gets for the comparison, beside the step itself. */
export interface ComparedWith { stoppedBefore: boolean; since: DoneStep[] }

export class Consents {
  /** Oldest first. `agreed.targets` has only the targets that no step used yet. */
  private open: Consent[] = [];
  /** The last step of each agent that had no 同意. */
  private readonly stopped = new Map<string, string>();

  constructor(private readonly clock: Clock) {}

  add(by: string, agreed: AgreedStep): void {
    this.open.push({ by, agreed, untilMs: this.clock.now() + CONSENT_LIMIT_MS, stopped: this.stopped.get(by), several: agreed.targets.length > 1, since: [], moved: false });
    this.stopped.delete(by);
  }

  /**
   * `by` does this step now. `changes`: it can change the recipient, the choice or the content that the teacher heard, so the
   * teacher must hear it again. These 同意 stay:
   * - 刪除: a file that the teacher wants to delete is still the same file.
   * - One for several targets, when the step chooses one of them. `name`: the name of the element.
   * - `used`, the 同意 for this step itself, with its other targets.
   * - When the step has a 同意 of its own: 關閉, and one for the same action when the step only does that action, for example another
   *   message (`onlyActs`). But 「other」 can be any step, also one that chooses another recipient.
   */
  did(by: string, done: DoneStep, { changes, name, used, onlyActs }: { changes: boolean; name?: string; used?: Consent; onlyActs?: boolean }): void {
    const stays = (one: Consent) => {
      const { action } = one.agreed;
      if (one === used || action === "delete" || (one.several && chooses(one.agreed, done, name))) return true;
      return used !== undefined && used.agreed.action !== "other" && (action === "close" || (onlyActs === true && action === used.agreed.action));
    };
    this.open = this.open.filter((one) => one.by !== by || !changes || stays(one));
    for (const one of this.open) {
      if (one.by !== by) continue;
      one.since.push(done);
      one.moved ||= changes && !deletedFiles(done.tool, done.input.command);
    }
  }

  clear(): void {
    this.open = [];
    this.stopped.clear();
  }

  /**
   * Take the 同意 for this step, and return it. null: there is none. `covered`: the small model compares, when the words alone do not tell it.
   * `stillAsked`: after a wait, the step can be over. Then it must not use up anything.
   */
  async use(by: string, step: NeedsConsent, { covered, stillAsked }: { covered(agreed: AgreedStep, more: ComparedWith): Promise<number[]>; stillAsked(): boolean }): Promise<Consent | null> {
    const key = JSON.stringify([step.tool, step.input]);
    for (const one of this.open.filter((consent) => consent.by === by)) {
      if (step.action !== undefined && step.action !== one.agreed.action) continue;
      const { targets } = one.agreed;
      const numbers = (one.moved && one.agreed.action === "delete" ? null : sameTargets(one.agreed, step)) ?? (await covered(one.agreed, { stoppedBefore: one.stopped === key, since: one.since }));
      // During the wait another step can have used it, and the time can be over.
      if (!stillAsked()) return null;
      if (!this.open.includes(one) || one.agreed.targets !== targets || one.untilMs <= this.clock.now()) continue;
      if (!numbers.length || numbers.some((n) => !targets[n])) continue;
      one.agreed = { ...one.agreed, targets: targets.filter((_, i) => !numbers.includes(i)) };
      if (!one.agreed.targets.length) this.open = this.open.filter((consent) => consent !== one);
      return one;
    }
    this.stopped.set(by, key);
    return null;
  }
}

// ---- is it the same thing? ----

/** A click on a target that no step used yet. More words can follow the name, for example a time, but not a longer name. A checkbox can also take it away. */
function chooses({ targets }: AgreedStep, { tool, input, element }: DoneStep, name = ""): boolean {
  if (!isClick(tool, input) || /^(?:checkbox|radio|radiobutton|switch|combobox|togglebutton)\b/i.test(element ?? "")) return false;
  const shown = name.trim().toLowerCase();
  return targets.some((target) => {
    const said = target.name.trim().toLowerCase();
    return shown.startsWith(said) && !/^[\p{L}\p{N}]/u.test(shown.slice(said.length));
  });
}

const appName = (name: unknown) => String(name).trim().toLowerCase().replace(/\.exe$/, "");
/** The teacher heard only `name`. When `exact` is not plainly the same, the program must not decide with it. */
function saidPlainly({ name, exact }: ConfirmedTarget): boolean {
  if (exact === undefined) return true;
  const said = name.trim().toLowerCase();
  return isPath(exact) ? said === fileName(exact).toLowerCase() || said === fileName(`${exact}.x`).toLowerCase() : appName(name) === appName(exact);
}

/** The numbers of the targets, [] when it is something else, or null when the words alone do not tell it. */
function sameTargets({ targets }: AgreedStep, { tool, input }: NeedsConsent): number[] | null {
  if (tool === "mcp__agent-desktop__desktop_close_app") {
    const n = targets.findIndex(({ name, exact }) => appName(exact ?? name) === appName(input.app));
    return n < 0 || !saidPlainly(targets[n]) ? null : [n];
  }
  const files = deletedFiles(tool, input.command);
  const known = targets.map(({ exact }) => (exact === undefined ? null : fullPath(exact)));
  if (!files) return null;
  const numbers = files.map((file) => known.indexOf(file));
  if (numbers.some((n) => n >= 0 && !saidPlainly(targets[n]))) return null;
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
