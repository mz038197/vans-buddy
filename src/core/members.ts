// The way of the words to the three 組員 (ADR 0014). Each 組員 has one Claude Code session that is always there. Words for one at work go into its
// turn, but never while one of its tools runs: that would move the tool to the background. The 工具關卡 holds its next step until then.
import type { BuddyLanguage } from "./language";
import type { Clock, TeamAgentPort } from "./ports";
import { MEMBER_IDS, type MemberId } from "./things";

/** A text for one 組員. `Source`: the words of the teacher in it; a notice of the 夥伴 has none. */
export interface Letter<Source> { readonly text: string; readonly source?: Source }

/** Claude Code gives no sign when a step ends without the end of its batch. So look again after this time. */
const LOOK_AGAIN_MS = 400;

interface Box<Source> {
  readonly id: MemberId;
  /** Claude Code works on something. */
  turn: boolean;
  /** Its texts wait for the end of a step, or for the end of a stop. */
  queue: Letter<Source>[];
  /** It got these in this turn, and it did not take a step since then. So maybe it did not read them yet. */
  unread: Letter<Source>[];
  /** All that it got in this turn. */
  given: Letter<Source>[];
  sending: boolean;
  /** The teacher stopped it, and its turn is not over yet. */
  stopped: boolean;
  /** The text of the start of this turn did not reach Claude Code. */
  unsent: boolean;
  timer: unknown;
}

export interface MembersEvents<Source> {
  /** Resolves when Claude Code can read. Rejects with the reason why not. */
  ready(): Promise<void>;
  language(): BuddyLanguage;
  /** A step of this 組員 is on its way, waits or runs. */
  busy(member: MemberId): boolean;
  /** Before the first words of a turn: what it must know, or "". */
  before(member: MemberId): string;
  /** A turn is over. `error`: Claude Code failed. `stopped`: the teacher stopped it. The next turn starts after this. */
  onTurnOver(member: MemberId, given: Letter<Source>[], end: { error?: string; stopped: boolean }): void;
}

export class Members<Source> {
  private readonly boxes = new Map(MEMBER_IDS.map((id) => [id, this.empty(id)]));

  constructor(private readonly clock: Clock, private readonly agent: TeamAgentPort, private readonly events: MembersEvents<Source>) {}

  private empty(id: MemberId): Box<Source> {
    return { id, turn: false, queue: [], unread: [], given: [], sending: false, stopped: false, unsent: false, timer: null };
  }
  private box(id: MemberId): Box<Source> {
    return this.boxes.get(id)!;
  }

  /** Claude Code works on something, or it gets something. */
  atWork(id: MemberId): boolean {
    const { turn, queue } = this.box(id);
    return turn || queue.length > 0;
  }
  /** Words of the teacher wait for it, so it must not go on before it read them. */
  hasNews(id: MemberId): boolean {
    const { turn, stopped, queue, sending } = this.box(id);
    return turn && !stopped && (queue.length > 0 || sending);
  }
  /** Its turn started with a text that Claude Code did not get. */
  isUnsent(id: MemberId): boolean {
    return this.box(id).unsent;
  }

  /** Did a 組員 maybe not read this yet? `but`: not this one. */
  isUnread(which: (source: Source) => boolean, but: MemberId): boolean {
    return [...this.boxes.values()].some(({ id, queue, unread }) => id !== but && [...queue, ...unread].some(({ source }) => source !== undefined && which(source)));
  }
  /** It asks for a step, so it read all that it got. */
  reads(id: MemberId): void {
    this.box(id).unread = [];
  }

  give(id: MemberId, letter: Letter<Source>): void {
    const box = this.box(id);
    box.queue.push(letter);
    if (!box.turn) void this.run(box);
    else if (!box.stopped) this.look(box);
  }

  /** The steps of a batch are over. Resolves when it got what waited, so call it before Claude Code goes on. */
  async batchOver(id: MemberId): Promise<void> {
    await this.send(this.box(id));
  }

  /** The teacher stopped it. What waited for it belongs to the same thing. */
  stop(id: MemberId, cancel = true): void {
    const box = this.box(id);
    box.queue = [];
    box.unread = [];
    if (!box.turn) return;
    box.stopped = true;
    if (cancel) this.agent.cancel(id);
  }

  /** Forget all: the sessions are new ones. The open turns end by themselves, and nobody hears of them. */
  clear(): void {
    for (const id of MEMBER_IDS) {
      this.clock.clearTimeout(this.box(id).timer);
      this.boxes.set(id, this.empty(id));
    }
  }

  private look(box: Box<Source>) {
    this.clock.clearTimeout(box.timer);
    if (!this.events.busy(box.id)) void this.send(box);
    box.timer = this.clock.setTimeout(() => {
      if (box.turn && !box.stopped && box.queue.length) this.look(box);
    }, LOOK_AGAIN_MS);
  }

  /** Put the waiting texts into the turn that is on. */
  private async send(box: Box<Source>) {
    if (!box.turn || box.stopped || box.sending || box.unsent || !box.queue.length) return;
    box.sending = true;
    const letters = box.queue.splice(0);
    const took = await this.agent.steer(box.id, textOf(letters), this.events.language()).catch(() => false);
    box.sending = false;
    if (box.stopped) return;
    if (took && box.turn) {
      box.given.push(...letters);
      box.unread.push(...letters);
      return;
    }
    // The turn ended just before. The next one starts with them.
    if (took) return;
    box.queue.unshift(...letters);
    if (!box.turn) void this.run(box);
  }

  private async run(box: Box<Source>) {
    box.turn = true;
    const letters = box.queue.splice(0);
    box.given = [...letters];
    box.unread = [...letters];
    let error: string | undefined;
    // Claude Code can be gone, and only this text shows it. The new one gets the text, but only one more time.
    for (let tries = 0; tries < 2; tries++) {
      box.unsent = true;
      error = undefined;
      try {
        await this.events.ready();
        if (box.stopped || this.boxes.get(box.id) !== box) break;
        const text = [this.events.before(box.id), textOf(letters)].filter(Boolean).join("\n");
        box.unsent = false;
        await this.agent.prompt(box.id, text, this.events.language(), () => void (box.unsent = true));
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        if (box.unsent && !box.stopped) continue;
      }
      break;
    }
    if (this.boxes.get(box.id) !== box) return;
    this.clock.clearTimeout(box.timer);
    const { given, stopped } = box;
    Object.assign(box, { turn: false, stopped: false, unsent: false, given: [], unread: [] });
    this.events.onTurnOver(box.id, given, { error, stopped });
    if (box.queue.length && !box.turn) void this.run(box);
  }
}

const textOf = (letters: Letter<unknown>[]) => letters.map(({ text }) => text).join("\n\n");
