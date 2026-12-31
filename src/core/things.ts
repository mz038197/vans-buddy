// The 登記表 (ADR 0014): what the 大腦 has now, in the order in which the teacher gave it. The 夥伴 keeps it; no model writes in it.
import type { CommandRecord } from "./history";
import type { JevRow } from "./jev";
import { switchForTool } from "./permissions";
import { TEXT } from "./text";

/** The three 組員. They are always there. */
export const MEMBER_IDS = ["m1", "m2", "m3"] as const;
export type MemberId = (typeof MEMBER_IDS)[number];

/** One 指令. `Source`: where the words of the teacher came from. */
export interface Thing<Source> {
  /** The 組員 gives the name. Until then, the words of the teacher. */
  name: string;
  /** What the teacher said when the thing started. */
  words: string;
  /** null: it waits for a free 組員. */
  member: MemberId | null;
  /** The newest words of the teacher for it. What the 前台 says about the thing belongs to them. */
  source: Source;
  /** The words that started it. */
  readonly first: Source;
  readonly record: CommandRecord;
  /** The kind of the last step, in plain words. */
  step: string;
  steps: number;
  /** Its 組員 said that it starts. */
  started: boolean;
  /** Its 組員 said something about it. */
  spoke: boolean;
  /** Its 組員 asked the teacher, and the answer is not used yet. */
  asks: boolean;
  /** Its 組員 asked the teacher something, so the teacher must hear that it is over. */
  asked: boolean;
  /** It stays until its 組員 takes the next thing, so that the teacher can say 「剛剛那張」. */
  done: boolean;
}

/** `asked`: the 前台 has the question of this thing now. */
export interface ThingsNow<Source> {
  screen(): string | null;
  asked(thing: Thing<Source>): string | null;
  /** The teacher said something to its question, and its 組員 works on that now. */
  answered(thing: Thing<Source>): boolean;
  /** A step of it runs now. */
  running(thing: Thing<Source>): boolean;
}

export class Things<Source> {
  private list: Thing<Source>[] = [];

  constructor(private readonly now: ThingsNow<Source>) {}

  get all(): readonly Thing<Source>[] {
    return this.list;
  }
  /** Not done: at work, in the queue, or it waits for the teacher. */
  get live(): Thing<Source>[] {
    return this.list.filter((one) => !one.done);
  }
  get queued(): Thing<Source>[] {
    return this.live.filter((one) => one.member === null);
  }
  /** A 組員 works on these. */
  get working(): Thing<Source>[] {
    return this.live.filter((one) => one.member !== null && !this.waits(one));
  }

  /** It waits for the teacher. */
  waits(thing: Thing<Source>): boolean {
    return thing.asks && !this.now.answered(thing);
  }

  add(thing: Thing<Source>): void {
    this.list.push(thing);
  }
  remove(thing: Thing<Source>): void {
    this.list = this.list.filter((one) => one !== thing);
  }
  clear(): void {
    this.list = [];
  }

  /** What this 組員 has. Its last thing also counts when that is done. */
  of(member: MemberId): Thing<Source> | undefined {
    return this.list.find((one) => one.member === member);
  }

  /**
   * The teacher wants a stop and did not say of what: the one with the 畫面, because the teacher sees it. Else the last one at work, else the
   * last one that waits for the teacher, else the last one in the queue.
   */
  toStop(): Thing<Source> | undefined {
    const { working, live } = this;
    const screen = this.now.screen();
    return working.find((one) => one.member === screen) ?? working.at(-1) ?? live.filter((one) => this.waits(one)).at(-1) ?? live.at(-1);
  }

  /** How far it is, in plain words. */
  stepOf(thing: Thing<Source>): string {
    if (thing.done) return TEXT.stepDone;
    if (this.now.asked(thing) !== null) return TEXT.stepAsks;
    if (this.waits(thing)) return TEXT.stepWillAsk;
    return thing.member === null ? TEXT.stepQueued : thing.step;
  }

  /** How far it was at a stop. A step that runs counts, because a long command can have done much already. */
  howFar(thing: Thing<Source>): string {
    if (this.now.running(thing)) return `${TEXT.halfStep(thing.steps)}。`;
    return thing.steps ? TEXT.stoppedAfterSteps(thing.steps) : TEXT.stoppedBeforeStart;
  }

  /** For Jev. */
  rows(): JevRow[] {
    const screen = this.now.screen();
    return this.list.map((thing) => {
      const question = this.now.asked(thing);
      return { name: thing.name, words: thing.words, step: this.stepOf(thing), waiting: question !== null, ...(question !== null && { question }), screen: thing.member !== null && thing.member === screen, done: thing.done };
    });
  }

  /** For the 前台, so that it can answer 「做到哪了」 itself. 隱私模式 leaves the names out. */
  status(privacyMode: boolean): string {
    const far = (thing: Thing<Source>) => {
      if (thing.done || this.waits(thing) || thing.member === null) return "";
      if (this.now.running(thing)) return TEXT.halfStep(thing.steps);
      return thing.steps ? TEXT.stepsDone(thing.steps) : "";
    };
    return this.list.map((thing, i) => TEXT.statusLine(i + 1, privacyMode ? null : thing.name, this.stepOf(thing), far(thing))).join("\n");
  }
}

/** The kind of a step, for the teacher and for Jev. It never has names or words from the step itself. */
export function stepName(tool: string): string {
  if (tool === "mcp__vans__open_file") return "正在打開檔案";
  if (tool === "mcp__vans__find_files") return "正在找檔案";
  if (tool === "Read" || tool === "Glob" || tool === "Grep") return "正在讀檔案";
  const kind = switchForTool(tool);
  return kind === null ? TEXT.stepStarts : { commands: "正在執行指令", files: "正在改檔案", desktop: "正在操作畫面", browser: "正在操作網頁", web: "正在上網查" }[kind];
}
