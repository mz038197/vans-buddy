// The question of the 組長 that waits for the teacher (ADR 0012). The 組長 reads the answer itself: nothing here judges words.
import { permissionQuestion, type PermissionAsk } from "./permissions";
import type { Clock } from "./ports";
import { TEXT } from "./text";

/** No answer in this time means 不同意 (ADR 0012). */
const ANSWER_LIMIT_MS = 10 * 60_000;

/** `Talk`: one 通話. */
interface OpenQuestion<Talk> {
  readonly talk: Talk;
  readonly text: string;
  /** The number of the message that it belongs to. */
  readonly about: number;
  /** The 組員 that needs the answer, when the 組長 told it. */
  readonly member?: string;
  /** When the 前台 got it, in `talk`. */
  readonly askedMs: number;
  /** The same moment, in the time of the clock. */
  readonly at: number;
  /** The 組長 got words that the teacher said after that. */
  replied: boolean;
  readonly timer: unknown;
}

/** A 組員 waits, because a 權限開關 is off. */
interface PermissionWait<Talk> {
  readonly member: string;
  readonly tool?: string;
  /** The newest question for this 組員, or for nobody that the 組長 named, while this one waits. */
  question: OpenQuestion<Talk> | null;
  /** Start its time again. */
  restart(): void;
  end(agree: boolean): void;
}

export class TeamQuestions<Talk> {
  /** By their numbers. */
  private readonly permissions = new Map<number, PermissionWait<Talk>>();
  private permissionCount = 0;
  /** One at a time. */
  private open: OpenQuestion<Talk> | null = null;

  /** `tell` gives the 組長 a text to read. `noAnswer`: the question that got no answer in time. */
  constructor(private readonly clock: Clock, private readonly tell: (text: string, noAnswer?: { member?: string }) => void) {}

  /** Why the 組長 must not ask about message `about` now, or null. A 通話 that is over holds back no question of the next one. */
  refuse(talk: Talk, about: number, member?: string): string | null {
    const { open } = this;
    if (open?.talk !== talk || (open.about === about && open.replied && isFor(open, member))) return null;
    return TEXT.questionWaits(open.text, open.about);
  }

  /** The 前台 got this question. Returns the one that it replaces before the teacher said something, or null. */
  asked(talk: Talk, about: number, text: string, askedMs: number, member?: string): { text: string; about: number } | null {
    const before = this.open?.talk === talk && !this.open.replied ? this.open : null;
    this.end();
    const timer = this.clock.setTimeout(() => {
      this.end();
      this.tell(TEXT.questionTimeout(text, about), { member });
    }, ANSWER_LIMIT_MS);
    this.open = { talk, about, text, member, askedMs, at: this.clock.now(), replied: false, timer };
    for (const permission of this.permissions.values()) {
      if (isFor(this.open, permission.member)) permission.question = this.open;
      permission.restart();
    }
    return before;
  }

  /** When the 前台 got the question that is open in `talk`, or null. */
  askedMs(talk: Talk): number | null {
    return this.open?.talk === talk ? this.open.askedMs : null;
  }

  /** The 組長 gets words that the teacher started to say at `startMs`. */
  told(talk: Talk, startMs: number): void {
    if (this.open?.talk === talk && startMs >= this.open.askedMs) this.open.replied = true;
  }

  /** The teacher said something after the open question, and the 組長 did not say which 組員 it is for. */
  get answeredForNobody(): boolean {
    return this.open?.replied === true && this.open.member === undefined;
  }

  /**
   * The 組長 goes on with the work. After words of the teacher, this means that it read the answer.
   * `member`: only for this 組員. Returns the question that is over now.
   */
  goesOn({ member }: { member?: string } = {}): { member?: string } | null {
    const { open } = this;
    if (!open?.replied || !isFor(open, member)) return null;
    this.end();
    return open;
  }

  /**
   * The 組長 says something about a thing of message `about`. This ends the open question only when it is about the same thing.
   * One message can have several things. `member`: the 組員 that has it, or undefined for a thing without one. `since`: when that one started.
   */
  toldAbout(about: number, member?: string, since = -Infinity): void {
    const { open } = this;
    if (!open?.replied || open.about !== about) return;
    // A question for no 組員 came before the start of the one that does the thing.
    if (open.member === member || (open.member === undefined && since >= open.at)) this.end();
  }

  /** The open question is for this 組員. */
  isOpenFor(member: string): boolean {
    return this.open?.member === member;
  }

  /** This 組員 waits for the answer to a permission request. */
  waits(member: string): boolean {
    return [...this.permissions.values()].some((permission) => permission.member === member);
  }

  /** The next question for this 組員 asks for its permission request: one waits, and nobody asked for it yet. */
  asksPermission(member: string): boolean {
    const own = [...this.permissions.values()].filter((permission) => permission.member === member);
    return own.length > 0 && own.every(({ question }) => question === null);
  }

  /**
   * The 組長 must ask the teacher. Without an answer in ANSWER_LIMIT_MS, also when nobody asked, this is 不同意. Resolves with the optionId.
   * `note`: more for the 組長, now that this 組員 waits.
   */
  permission(ask: PermissionAsk, member: string, note: () => string = () => ""): Promise<string | null> {
    return new Promise((resolve) => {
      const n = ++this.permissionCount;
      let timer: unknown;
      const permission: PermissionWait<Talk> = {
        member,
        tool: ask.tool,
        question: null,
        restart: () => {
          this.clock.clearTimeout(timer);
          timer = this.clock.setTimeout(() => permission.end(false), ANSWER_LIMIT_MS);
        },
        end: (agree) => {
          this.clock.clearTimeout(timer);
          this.permissions.delete(n);
          resolve(ask.options.find((o) => o.kind === (agree ? "allow_once" : "reject_once"))?.optionId ?? null);
        },
      };
      this.permissions.set(n, permission);
      permission.restart();
      ask.signal?.addEventListener("abort", () => permission.end(false), { once: true });
      this.tell(TEXT.permissionNeeded(n, member, ask.title ?? ask.tool ?? TEXT.unknownTool, permissionQuestion(ask), note()));
    });
  }

  /**
   * The 組長 can allow it only after words of the teacher: it must not answer for the teacher.
   * `later`: the teacher agreed, but the step must come again. The 組員 does not wait any more when it is called.
   */
  answerPermission(n: number, agree: boolean, later: (member: string, tool?: string) => boolean = () => false): string {
    const permission = this.permissions.get(n);
    if (!permission) return TEXT.permissionGone(n);
    if (agree && !permission.question?.replied) return TEXT.permissionNotAsked;
    this.permissions.delete(n);
    const again = agree && later(permission.member, permission.tool);
    permission.end(agree && !again);
    this.goesOn({ member: permission.member });
    return again ? TEXT.permissionLater(permission.member) : TEXT.permissionAnswered(agree);
  }

  /** This 組員 was stopped: nobody needs an answer for it any more. */
  stopped(member: string): void {
    for (const permission of [...this.permissions.values()]) {
      if (permission.member !== member) continue;
      permission.end(false);
      const others = [...this.permissions.values()].some(({ question }) => question === this.open);
      if (this.open && permission.question === this.open && this.open.member === undefined && !others) this.end();
    }
    if (this.open?.member === member) this.end();
  }

  /** The teacher stopped what the open question is about. Returns it, or null. */
  drop(): { member?: string } | null {
    const { open } = this;
    this.end();
    return open;
  }

  private end() {
    this.clock.clearTimeout(this.open?.timer);
    this.open = null;
  }
}

/** Is this question for `member`? Yes also when one of them is not known. */
const isFor = (question: { member?: string }, member?: string) => question.member === undefined || member === undefined || question.member === member;
