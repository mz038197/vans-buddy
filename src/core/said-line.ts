// The words of the teacher on their way to a 組員 (ADR 0014). One text at a time, in the order in which the teacher said them:
// with things in the 登記表, Jev chooses which one a sentence is about. Nothing here judges words.
import { decide, jevAnswers, jevRequest, type Decision, type JevPort } from "./jev";
import type { Clock } from "./ports";
import type { Thing, Things } from "./things";

/** One sentence, or some that the teacher said in one breath. `startMs`: when the teacher began, in its 通話. */
export interface Sentence { readonly words: string; readonly startMs: number; readonly delegation?: string }

/** What to do, with the things of the moment when Jev got the 登記表. `null`: Jev did not answer. */
export type Choice<S> =
  | { act: "not" }
  | { act: "ask" }
  | { act: "give"; things: Thing<S>[]; isNew: boolean }
  | { act: "stop"; things: Thing<S>[]; all: boolean; isNew: boolean }
  | null;

/** `again`: the same sentence came before without its 派工, and what a sentence without one may do is done. */
export interface SaidLineEvents<S> {
  /** The sentence that Jev gets for this one: maybe with words before it that still wait. */
  joined(sentence: S): S;
  /** The choice for this sentence without Jev, or undefined. */
  known(sentence: S): Choice<S> | undefined;
  onChoice(sentence: S, choice: Choice<S>, again: boolean): void;
  /** No sentence waits any more. */
  onIdle(): void;
}

const ANSWERS_KEPT = 10;

export class SaidLine<S extends Sentence> {
  private line: { sentence: S; dropped: boolean }[] = [];
  private running = false;
  /** The last answers. A sentence can come again with its 派工. */
  private answers: { words: string; startMs: number; choice: Choice<S> }[] = [];

  constructor(private readonly clock: Clock, private readonly jev: JevPort, private readonly things: Things<S>, private readonly events: SaidLineEvents<S>, private readonly log?: (line: string) => void) {}

  /** A sentence waits for its answer. `which`: only these count. */
  waits(which: (sentence: S) => boolean = () => true): boolean {
    return this.line.some(({ sentence, dropped }) => !dropped && which(sentence));
  }

  add(sentence: S): void {
    this.line.push({ sentence, dropped: false });
    if (!this.running) void this.run();
  }

  /** The teacher does not want these any more. Returns those that had a 派工. */
  drop(which: (sentence: S) => boolean): S[] {
    const gone = this.line.filter((one) => !one.dropped && which(one.sentence));
    for (const one of gone) one.dropped = true;
    return gone.map(({ sentence }) => sentence).filter(({ delegation }) => delegation !== undefined);
  }

  private async run() {
    this.running = true;
    for (let one = this.line[0]; one; one = this.line[0]) {
      // It can still get its 派工.
      if (one.sentence.delegation === undefined && !this.things.live.length) {
        this.line.shift();
        continue;
      }
      const sentence = this.events.joined(one.sentence);
      const before = this.answers.find(({ words, startMs }) => words === sentence.words && startMs === sentence.startMs);
      const choice = this.events.known(sentence) ?? (before ? before.choice : await this.choose(sentence.words));
      if (!before) this.answers = [...this.answers.slice(1 - ANSWERS_KEPT), { words: sentence.words, startMs: sentence.startMs, choice }];
      this.line.shift();
      if (one.dropped) continue;
      this.events.onChoice(sentence, choice, before !== undefined);
    }
    this.running = false;
    this.events.onIdle();
  }

  private async choose(words: string): Promise<Choice<S>> {
    if (!this.things.all.length) return { act: "give", things: [], isNew: true };
    const { all } = this.things;
    const now = [...all];
    const rows = this.things.rows();
    const startedAt = this.clock.now();
    try {
      const choice = decide(rows, jevAnswers(await this.jev.ask(jevRequest(rows, words)), rows.length));
      this.log?.(`jev: ${choice.act} after ${this.clock.now() - startedAt}ms`);
      return this.named(choice, now);
    } catch (err) {
      this.log?.(`jev: no answer after ${this.clock.now() - startedAt}ms (${err instanceof Error ? err.message : "error"})`);
      return null;
    }
  }

  private named(choice: Decision, now: Thing<S>[]): Choice<S> {
    return "rows" in choice ? { ...choice, things: choice.rows.map((i) => now[i]!) } : choice;
  }
}
