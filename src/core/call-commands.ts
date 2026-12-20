// The 指令 of the 新版: from the words of a 派工 to the result of the 大腦 (Claude Code). It knows nothing of the 通話.
// Claude Code does one 指令 at a time, so the others wait here in their order (ADR 0010, the first stage).
import { CommandHistory, type CommandRecord } from "./history";
import type { BuddyLanguage } from "./language";
import { DEFAULT_PERMISSION_SWITCHES, permissionRules, type PermissionSwitches } from "./permissions";
import type { CallBuddyPorts, DialogueLine, Dispatch, DispatchWords, KnownCommand } from "./ports";
import { TEXT } from "./text";

/** One piece of work for Claude Code: a 指令, or a 補充 to one. `Source`: where it came from. */
export interface CallCommand<Source> {
  readonly source: Source;
  /** A 補充 has the id and the record of its 指令. */
  id: number;
  addition: boolean;
  /** The 夥伴語言 of the 指令. */
  readonly language: BuddyLanguage;
  record: CommandRecord;
  said: DispatchWords;
  /** What was said before `said`, for the small model. */
  readonly dialogue: DialogueLine[];
  /** What the teacher wants from the whole 指令, for the small model. */
  goal: string;
  /** The question that waited for the teacher at the 派工. Then this can be its answer, and not a 指令. */
  readonly question?: string;
  /** The answer of the small model, while an earlier one is still open. `unread`: it failed while a question waits. */
  dispatch: Reading | null;
  /** What Claude Code gets, or null while the small model reads the words. */
  text: string | null;
  /** Where its entries start in the record. */
  from: number;
  /** The 指令 that 「停」 stopped while the small model still read this one. As a 補充 to one of them, it stops too. */
  readonly stoppedSince: Set<number>;
}

/** With a question that waits, the words as heard must not become a 指令 when the small model fails. */
type Reading = Dispatch | { kind: "unread" };

/** How a 指令 ended. `text`: the result, the reason that it failed, or how far it was when the teacher stopped it. Only the 大腦 decides this, not the words of the 前台. */
export interface CommandEnd { ok: boolean; text: string; stopped?: true }

/** A 指令 that did not end yet. `goal`: what the teacher wants from it. */
export interface OpenCommand { goal: string; running: boolean }

export interface CommandEvents<Source> {
  onStart(command: CallCommand<Source>): void;
  /** The 指令 must wait. `ahead`: how many 指令 are before it. */
  onQueued(command: CallCommand<Source>, ahead: number): void;
  onNarration(command: CallCommand<Source>, text: string): void;
  onEnd(command: CallCommand<Source>, end: CommandEnd): void;
  /** Nobody has to hear more about this 派工. */
  onNothing(command: CallCommand<Source>): void;
  /** It is not a 指令 but the answer to `command.question`. */
  onAnswer(command: CallCommand<Source>): void;
  /** It can be an answer or a 指令, and nobody could read it. It does not become a 指令. */
  onUnread(command: CallCommand<Source>): void;
  /** Claude Code stops or ended its turn, so it does not wait for an answer of the teacher any more. */
  onTurnOver(): void;
}

/** The longest wait for the small model. After it, the words as heard are the 指令. */
export const READ_LIMIT_MS = 8000;
/** The teacher can give a 補充 to this many 指令 that ended. */
const RECENT = 3;

export class CallCommands<Source> {
  private readonly records = new CommandHistory();
  private waiting: CallCommand<Source>[] = [];
  private running: CallCommand<Source> | null = null;
  /** The last 指令 that ended, oldest first. */
  private recent: { known: KnownCommand; record: CommandRecord }[] = [];
  private nextId = 1;
  /** A 補充 that became a part of a 指令: from its first id to the id of the 指令. A later 補充 can still name the first one. */
  private readonly partOf = new Map<number, number>();
  /** Claude Code stops the running 指令, for its 補充 or for 「停」. `dropped`: how many waiting ones stopped with it. */
  private stopping: "addition" | { dropped: number } | null = null;
  private ready = false;
  /** Claude Code opens a new session now. */
  private renewing: Promise<void> | null = null;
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

  /** The 指令 that can ask the teacher now. One that stops cannot. */
  get asking(): CallCommand<Source> | null {
    return this.stopping ? null : this.running;
  }
  /** The small model still reads words that can be an answer. */
  get readsAnswer(): boolean {
    return this.waiting.some((command) => command.question !== undefined && command.text === null);
  }

  /** The words of the 指令 that wait for the running one, in their order. */
  get queue(): string[] {
    return this.running ? this.waiting.map((command) => command.said.words) : [];
  }

  /** The running 指令, then the waiting ones in their order. A 補充 belongs to its 指令. */
  get open(): OpenCommand[] {
    const open = new Map<number, OpenCommand>();
    for (const command of [...(this.running ? [this.running] : []), ...this.waiting])
      open.set(command.id, { goal: command.goal, running: command.id === this.running?.id });
    return [...open.values()];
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

  add(source: Source, said: DispatchWords, language: BuddyLanguage, dialogue: DialogueLine[], question?: string): CallCommand<Source> {
    const command: CallCommand<Source> = {
      source, language, said, dialogue, question, id: this.nextId++, addition: false, goal: said.words, dispatch: null, text: null, from: Infinity, stoppedSince: new Set(),
      record: this.records.begin(said.words, this.ports.clock.now()),
    };
    if (this.problem !== null) this.end(command, { ok: false, text: this.problem });
    else {
      this.waiting.push(command);
      void this.read(command);
    }
    return command;
  }

  /** More words of the same sentence came. Returns false when the small model already read the words. */
  moreWords(command: CallCommand<Source>, words: string): boolean {
    if (command.dispatch || command.record.finishedAt !== undefined) return false;
    command.said = { ...command.said, words };
    command.goal = words;
    command.record.text = words;
    return true;
  }

  /** 「停」: stop the 指令 that runs, or the next one when none runs. The others go on. Returns false when there is none. */
  stop(): boolean {
    const first = this.running ?? this.waiting.shift();
    if (!first) return false;
    // A 補充 that waits belongs to the 指令, so it stops too.
    this.drop((command) => command.id === first.id);
    for (const command of this.waiting) if (command.text === null) command.stoppedSince.add(first.id);
    this.stopFirst(first, 0);
    this.settle();
    return true;
  }

  /** 「全部停」: the same, and nothing that waits starts any more. */
  stopAll(): boolean {
    const first = this.running ?? this.waiting.shift();
    if (!first) return false;
    this.drop((command) => command.id === first.id);
    this.stopFirst(first, this.drop(() => true));
    return true;
  }

  /** Forget the waiting ones that `which` finds. Returns how many. */
  private drop(which: (command: CallCommand<Source>) => boolean): number {
    const dropped = this.waiting.filter(which);
    this.waiting = this.waiting.filter((command) => !dropped.includes(command));
    for (const command of dropped) {
      if (command.record.finishedAt === undefined && command.id !== this.running?.id) this.finish(command, { ok: false, text: "", stopped: true });
      this.events.onNothing(command);
    }
    return dropped.length;
  }

  private stopFirst(first: CallCommand<Source>, dropped: number) {
    if (first !== this.running) return this.end(first, this.stopped(first, dropped));
    const { stopping } = this;
    this.stopping = { dropped: dropped + (stopping && stopping !== "addition" ? stopping.dropped : 0) };
    if (!stopping) this.cancel();
  }

  private cancel() {
    this.events.onTurnOver();
    this.ports.agent.cancel();
  }

  /** How far the 指令 was. It does not use the last words of Claude Code: they can be half a sentence. */
  private stopped(command: CallCommand<Source>, dropped: number): CommandEnd {
    const entries = command.record.entries.slice(command.from);
    const narration = entries.flatMap((e) => (e.kind === "narration" ? [e.text] : [])).at(-1);
    const steps = entries.filter((e) => e.kind === "step").length;
    const far = narration ? TEXT.stoppedAt(narration) : steps ? TEXT.stoppedAfterSteps(steps) : command.addition ? TEXT.stoppedBeforeAddition : TEXT.stoppedBeforeStart;
    // One that the small model still reads can be a 補充 to this 指令. Then it does not come next.
    const next = this.waiting.find((c) => !c.stoppedSince.has(command.id) || c.text !== null);
    const rest = dropped ? TEXT.stoppedQueue(dropped) : next ? TEXT.nextCommand(next.said.words) : "";
    return { ok: false, text: `${TEXT.stopped}${far}${rest}`, stopped: true };
  }

  /**
   * 開新對話, after stopAll(): forget the 指令 until now, and let Claude Code open a new session. The next 指令 wait for it.
   * The old one can need some time to stop. Nobody hears of its end. Rejects when Claude Code could not do it: then it goes on with the old session.
   */
  async renew(): Promise<void> {
    if (this.running) this.finish(this.running, { ok: false, text: "", stopped: true });
    this.running = null;
    this.stopping = null;
    this.recent = [];
    this.partOf.clear();
    if (this.renewing) return this.renewing;
    if (!this.ready) return; // No 指令 ran yet, so the first session is still new.
    this.ready = false;
    this.renewing = this.ports.agent.newConversation().finally(() => {
      this.renewing = null;
      this.begin();
    });
    return this.renewing;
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
    let dispatch: Reading;
    do {
      said = command.said;
      dispatch = await this.ask(command);
    } while (said !== command.said);
    command.dispatch = dispatch;
    this.settle();
  }

  /** Use the answers of the small model in the order of the 派工: a 補充 can belong to the one just before it. */
  private settle() {
    for (const command of [...this.waiting]) {
      if (command.text !== null) continue;
      if (!command.dispatch) break;
      this.use(command, command.dispatch);
    }
    this.next();
  }

  private use(command: CallCommand<Source>, dispatch: Reading) {
    if (dispatch.kind === "answer" || dispatch.kind === "unread") {
      this.records.remove(command.record);
      this.waiting = this.waiting.filter((c) => c !== command);
      return dispatch.kind === "answer" ? this.events.onAnswer(command) : this.events.onUnread(command);
    }
    if (dispatch.kind === "addition" && this.addTo(command, dispatch)) return;
    command.text = command.goal = dispatch.text;
    this.tellQueued(command);
  }

  private tellQueued(command: CallCommand<Source>) {
    const ahead = this.waiting.indexOf(command) + (this.running ? 1 : 0);
    if (ahead > 0 && this.ready) this.events.onQueued(command, ahead);
  }

  /** Make `command` a 補充 to the 指令 `to`. Returns false when nobody knows that 指令. */
  private addTo(command: CallCommand<Source>, { to: named, text }: Extract<Dispatch, { kind: "addition" }>): boolean {
    const to = this.partOf.get(named) ?? named;
    const waiting = this.waiting.find((c) => c.id === to && c.text !== null);
    const running = this.running?.id === to ? this.running : undefined;
    const target = waiting ?? running;
    const ended = this.recent.find(({ known }) => known.id === to);
    const record = target?.record ?? ended?.record;
    const goal = target?.goal ?? ended?.known.text;
    if (!record || goal === undefined) return false;
    this.records.remove(command.record);
    (record.additions ??= []).push({ text: command.said.words, at: this.ports.clock.now() });
    this.waiting = this.waiting.filter((c) => c !== command);
    this.partOf.set(command.id, to);
    if (command.stoppedSince.has(to)) {
      this.events.onNothing(command);
      return true;
    }
    const prompt = TEXT.addition(goal, text);
    if (waiting) {
      // It did not start yet, so Claude Code gets both together.
      waiting.text += `\n${prompt}`;
      waiting.goal = `${goal}；${text}`;
      this.events.onNothing(command);
      return true;
    }
    Object.assign(command, { id: to, addition: true, record, goal: `${goal}；${text}`, text: prompt });
    if (running) {
      this.waiting.unshift(command);
      if (!this.stopping) {
        this.stopping = "addition";
        this.cancel();
      }
    } else {
      const place = this.waiting.findIndex((c) => !c.addition);
      this.waiting.splice(place < 0 ? this.waiting.length : place, 0, command);
      this.tellQueued(command);
    }
    return true;
  }

  /** The 指令 that a 補充 in `command` can belong to. */
  private known(command: CallCommand<Source>): KnownCommand[] {
    const known = new Map(this.recent.map(({ known }) => [known.id, known]));
    const before = this.waiting.slice(0, this.waiting.indexOf(command));
    if (this.running) known.set(this.running.id, { id: this.running.id, state: "working", text: this.running.goal });
    for (const { id, goal } of before) if (!known.has(id)) known.set(id, { id, state: "waiting", text: goal });
    return [...known.values()];
  }

  private async ask(command: CallCommand<Source>): Promise<Reading> {
    const { said, question } = command;
    const asHeard: Reading = question === undefined ? { kind: "command", text: said.words } : { kind: "unread" };
    const commands = this.known(command);
    const { clock, dispatchReader, log } = this.ports;
    let timer: unknown;
    try {
      const limit = new Promise<never>((_, reject) => (timer = clock.setTimeout(() => reject(new Error(TEXT.routerTimeout(READ_LIMIT_MS / 1000))), READ_LIMIT_MS)));
      const dispatch = await Promise.race([dispatchReader.read({ ...said, ...(commands.length && { commands }), ...(question !== undefined && { question }) }, command.dialogue), limit]);
      if (dispatch.kind === "answer") return question === undefined ? asHeard : dispatch;
      return dispatch.text.trim() ? dispatch : asHeard;
    } catch (err) {
      log?.(`dispatch: ${question === undefined ? "the words as heard" : "ask the teacher again"}, because ${reasonOf(err)}`);
      return asHeard;
    } finally {
      clock.clearTimeout(timer);
    }
  }

  private next() {
    const command = this.waiting[0];
    if (!this.ready || this.running || !command || command.text === null) return;
    // The small model still reads a later one. It can be a 補充 to a 指令 that just ended, and that goes first.
    if (!command.addition && this.recent.length && this.waiting.some((c) => c.text === null)) return;
    this.waiting.shift();
    void this.run(command, command.text);
  }

  private async run(command: CallCommand<Source>, text: string) {
    const { agent, clock, permissions } = this.ports;
    const { entries } = command.record;
    this.running = command;
    command.from = entries.length;
    delete command.record.finishedAt;
    delete command.record.result;
    delete command.record.error;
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
          if (!this.stopping && this.running === command) this.events.onNarration(command, narration);
        },
      }, command.language)).trim();
      // Without a word of Claude Code after a step that did not work, nobody can say that it is done.
      end = reply || !stepFailed ? { ok: true, text: reply || TEXT.emptyResult } : { ok: false, text: TEXT.stepNotDone };
    } catch (err) {
      end = { ok: false, text: TEXT.claudeCodeError(reasonOf(err)) };
    }
    if (this.running !== command) return; // 開新對話 came.
    this.events.onTurnOver();
    this.running = null;
    const { stopping } = this;
    this.stopping = null;
    // A stopped prompt ends like a complete one, or with an error.
    if (stopping === "addition") this.events.onNothing(command);
    else this.end(command, stopping ? this.stopped(command, stopping.dropped) : end);
    this.next();
  }

  private end(command: CallCommand<Source>, end: CommandEnd) {
    this.finish(command, end);
    const state = end.ok ? "done" : end.stopped ? "stopped" : "failed";
    const known: KnownCommand = { id: command.id, state, text: command.goal, ...(!end.stopped && { result: end.text }) };
    this.recent = [...this.recent.filter((c) => c.known.id !== command.id), { known, record: command.record }].slice(-RECENT);
    this.events.onEnd(command, end);
  }

  private finish({ record }: CallCommand<Source>, end: CommandEnd) {
    record.finishedAt = this.ports.clock.now();
    delete record.result;
    delete record.error;
    if (end.ok) record.result = end.text;
    else record.error = end.stopped ? TEXT.cancelled : end.text;
  }
}

export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
