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
  /** The 組長 got words that the teacher said after that. */
  replied: boolean;
  readonly timer: unknown;
}

/** A 組員 waits, because a 權限開關 is off. */
interface PermissionWait<Talk> {
  readonly member: string;
  /** The newest question that the 組長 asked while this one waits. */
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

  /** `tell` gives the 組長 a text to read. */
  constructor(private readonly clock: Clock, private readonly tell: (text: string) => void) {}

  /** Why the 組長 must not ask about message `about` now, or null. A 通話 that is over holds back no question of the next one. */
  refuse(talk: Talk, about: number): string | null {
    const { open } = this;
    if (open?.talk !== talk || (open.about === about && open.replied)) return null;
    return TEXT.questionWaits(open.text, open.about);
  }

  /** The 前台 got this question. */
  asked(talk: Talk, about: number, text: string, askedMs: number, member?: string): void {
    this.end();
    const timer = this.clock.setTimeout(() => {
      this.end();
      this.tell(TEXT.questionTimeout(text, about));
    }, ANSWER_LIMIT_MS);
    this.open = { talk, about, text, member, askedMs, replied: false, timer };
    for (const permission of this.permissions.values()) {
      permission.question = this.open;
      permission.restart();
    }
  }

  /** When the 前台 got the question that is open in `talk`, or null. */
  askedMs(talk: Talk): number | null {
    return this.open?.talk === talk ? this.open.askedMs : null;
  }

  /** The 組長 gets words that the teacher started to say at `startMs`. */
  told(talk: Talk, startMs: number): void {
    if (this.open?.talk === talk && startMs >= this.open.askedMs) this.open.replied = true;
  }

  /** The 組長 goes on with the work. After words of the teacher, this means that it read the answer. `about`: only for this message. */
  goesOn(about = this.open?.about): void {
    if (this.open?.replied && this.open.about === about) this.end();
  }

  /** The 組長 must ask the teacher. Without an answer in ANSWER_LIMIT_MS, also when nobody asked, this is 不同意. Resolves with the optionId. */
  permission(ask: PermissionAsk, member: string): Promise<string | null> {
    return new Promise((resolve) => {
      const n = ++this.permissionCount;
      let timer: unknown;
      const permission: PermissionWait<Talk> = {
        member,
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
      this.tell(TEXT.permissionNeeded(n, member, ask.title ?? ask.tool ?? TEXT.unknownTool, permissionQuestion(ask)));
    });
  }

  /** The 組長 can allow it only after words of the teacher: it must not answer for the teacher. */
  answerPermission(n: number, agree: boolean): string {
    const permission = this.permissions.get(n);
    if (!permission) return TEXT.permissionGone(n);
    if (agree && !permission.question?.replied) return TEXT.permissionNotAsked;
    permission.end(agree);
    this.goesOn();
    return TEXT.permissionAnswered(agree);
  }

  /** This 組員 was stopped: nobody needs an answer for it any more. */
  stopped(member: string): void {
    for (const permission of [...this.permissions.values()]) {
      if (permission.member !== member) continue;
      permission.end(false);
      if (this.open && permission.question === this.open && this.open.member === undefined) this.end();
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
