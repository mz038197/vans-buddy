// The 指令 of the 新版: from the words of a 派工 to the result of the 大腦 (Claude Code). It knows nothing of the 通話.
// Claude Code does one 指令 at a time, so the others wait here in their order (ADR 0010, the first stage).
import { CommandHistory, type CommandRecord } from "./history";
import type { BuddyLanguage } from "./language";
import { DEFAULT_PERMISSION_SWITCHES, permissionRules, type PermissionSwitches } from "./permissions";
import type { CallBuddyPorts, DispatchWords } from "./ports";
import { TEXT } from "./text";

/** One 指令. `Source`: where it came from. */
export interface CallCommand<Source> {
  readonly source: Source;
  /** The 夥伴語言 of the 指令. */
  readonly language: BuddyLanguage;
  readonly record: CommandRecord;
  said: DispatchWords;
  /** What Claude Code gets, or null while the small model reads the words. */
  text: string | null;
}

/** How a 指令 ended. `text`: the result, or the reason that it failed. Only the 大腦 decides this, not the words of the 前台. */
export interface CommandEnd { ok: boolean; text: string }

export interface CommandEvents<Source> {
  onStart(command: CallCommand<Source>): void;
  onNarration(command: CallCommand<Source>, text: string): void;
  onEnd(command: CallCommand<Source>, end: CommandEnd): void;
}

/** The longest wait for the small model. After it, the words as heard are the 指令. */
export const READ_LIMIT_MS = 8000;

export class CallCommands<Source> {
  private readonly records = new CommandHistory();
  private waiting: CallCommand<Source>[] = [];
  private running: CallCommand<Source> | null = null;
  private ready = false;
  /** Why Claude Code did not start. */
  private problem: string | null = null;
  private switches: PermissionSwitches = { ...DEFAULT_PERMISSION_SWITCHES };

  constructor(private readonly ports: CallBuddyPorts, private readonly events: CommandEvents<Source>) {}

  /** Claude Code does not work yet. The 指令 wait for it. */
  get starting(): boolean {
    return !this.ready && this.problem === null;
  }
  /** Claude Code works on a 指令, or it is the turn of one. */
  get busy(): boolean {
    return this.running !== null || (this.ready && this.waiting.length > 0);
  }

  /** Claude Code is ready. */
  begin(): void {
    this.ready = true;
    this.next();
  }
  /** Claude Code did not start, so no 指令 can run. */
  fail(problem: string): void {
    this.problem = problem;
    const waiting = this.waiting;
    this.waiting = [];
    for (const command of waiting) this.end(command, { ok: false, text: problem });
  }

  add(source: Source, said: DispatchWords, language: BuddyLanguage): CallCommand<Source> {
    const command: CallCommand<Source> = { source, language, said, text: null, record: this.records.begin(said.words, this.ports.clock.now()) };
    if (this.problem !== null) this.end(command, { ok: false, text: this.problem });
    else {
      this.waiting.push(command);
      void this.read(command);
    }
    return command;
  }

  /** More words of the same sentence came. Returns false when the small model already read the words. */
  moreWords(command: CallCommand<Source>, words: string): boolean {
    if (command.text !== null || command.record.finishedAt !== undefined) return false;
    command.said = { ...command.said, words };
    command.record.text = words;
    return true;
  }

  permissionsChanged(patch: Partial<PermissionSwitches>): void {
    Object.assign(this.switches, patch);
  }
  history(): CommandRecord[] {
    return this.records.list();
  }

  /** Let the small model make a clear 指令 of the words. When it fails or is too slow, the words are the 指令. */
  private async read(command: CallCommand<Source>) {
    let said: DispatchWords;
    let text: string;
    do {
      said = command.said;
      text = await this.clearText(said);
    } while (said !== command.said);
    command.text = text;
    this.next();
  }

  private async clearText(said: DispatchWords): Promise<string> {
    const { clock, dispatchReader, log } = this.ports;
    let timer: unknown;
    try {
      const limit = new Promise<never>((_, reject) => (timer = clock.setTimeout(() => reject(new Error(TEXT.routerTimeout(READ_LIMIT_MS / 1000))), READ_LIMIT_MS)));
      const dispatch = await Promise.race([dispatchReader.read(said), limit]);
      return dispatch.text.trim() || said.words;
    } catch (err) {
      log?.(`dispatch: the words as heard, because ${reasonOf(err)}`);
      return said.words;
    } finally {
      clock.clearTimeout(timer);
    }
  }

  private next() {
    const command = this.waiting[0];
    if (!this.ready || this.running || !command || command.text === null) return;
    this.waiting.shift();
    void this.run(command, command.text);
  }

  private async run(command: CallCommand<Source>, text: string) {
    const { agent, clock, permissions } = this.ports;
    const { entries } = command.record;
    this.running = command;
    this.events.onStart(command);
    /** The newest step did not work. */
    let stepFailed = false;
    let end: CommandEnd;
    try {
      permissions?.apply(permissionRules(this.switches));
      const reply = (await agent.prompt(text, {
        onStep: ({ title }) => {
          stepFailed = false;
          entries.push({ kind: "step", title, at: clock.now() });
        },
        onStepFailed: () => void (stepFailed = true),
        onNarration: (narration) => {
          entries.push({ kind: "narration", text: narration, at: clock.now() });
          this.events.onNarration(command, narration);
        },
      }, command.language)).trim();
      // Without a word of Claude Code after a step that did not work, nobody can say that it is done.
      end = reply || !stepFailed ? { ok: true, text: reply || TEXT.emptyResult } : { ok: false, text: TEXT.stepNotDone };
    } catch (err) {
      end = { ok: false, text: TEXT.claudeCodeError(reasonOf(err)) };
    }
    this.running = null;
    this.end(command, end);
    this.next();
  }

  private end(command: CallCommand<Source>, end: CommandEnd) {
    command.record.finishedAt = this.ports.clock.now();
    if (end.ok) command.record.result = end.text;
    else command.record.error = end.text;
    this.events.onEnd(command, end);
  }
}

export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
