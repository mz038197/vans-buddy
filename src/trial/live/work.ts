// The 派工 of a call. The event of OpenAI has no words, so the program takes them from the transcript: first the fixed
// rules, then the small model of the router. Nothing is really done on the computer: the 大腦 is not in this trial.
import type { LiveCall } from "./call";
import type { Money } from "./money";
import type { LiveRouter } from "./router";
import { lastSentenceOf } from "./talk";
import { ruleOf, taskOf, TIDY, type Rule } from "./words";

export interface Job {
  at: number;
  /** What the transcript said. */
  heard: string;
  rule: Rule | null;
  /** The task in the words of the small model. null: there was a rule, or the small model did not help. */
  task: string | null;
  /** The 前台 asked for it. false: a fixed rule found it in the transcript first. */
  asked: boolean;
  /** The sentence of trial E that it belongs to. -1 in the other trials. */
  turn: number;
  /** When the program told the 前台 that it is done. */
  answeredAt: number | null;
}

/** The transcript can come after the event. Wait until no new words come. */
const SETTLE_MS = 500;
const SETTLE_LIMIT_MS = 2000;
/** A fixed rule must act within 1 second, so it waits less. The rules take only a whole sentence. */
const RULE_SETTLE_MS = 250;
/** The rule was first, and then the event of the same sentence came. */
const SAME_JOB_MS = 4000;

export class Work {
  readonly jobs: Job[] = [];
  /** Each time that the program gave the 前台 words to say. Its next sound is not an answer to the teacher. */
  readonly told: number[] = [];
  private seen = 0;
  private takenUntil = 0;
  private takenTurn = -1;
  private lastTry = 0;

  /** `rules`: what to do for a rule, besides the answer. */
  constructor(private readonly call: LiveCall, private readonly router: LiveRouter, private readonly money: Money, private readonly now: () => number, private readonly onRule: (rule: Rule) => void = () => {}) {}

  /** Runs until the call ends. */
  async run(): Promise<void> {
    while (!this.call.over) {
      const { talk } = this.call;
      const event = talk.delegations[this.seen];
      if (event) {
        this.seen++;
        await this.take(event.id, event.at);
      } else if (talk.lastWordsAt("teacher") > this.lastTry && this.now() - talk.lastWordsAt("teacher") >= RULE_SETTLE_MS) {
        this.lastTry = talk.lastWordsAt("teacher");
        this.rule();
      }
      await this.call.sleep(50);
    }
  }

  /** 「掛斷」, 「停」 and 「不要看了」 do not wait for a model. A change of the page does, because teachers say it in lectures. */
  private rule(): void {
    const { words, turn } = this.call.talk.wordsOfWork(this.now(), this.takenUntil, this.takenTurn);
    const heard = lastSentenceOf(words);
    const rule = ruleOf(heard);
    if (!rule || rule === "next-page" || rule === "last-page") return;
    this.add({ at: this.now(), heard, rule, task: null, asked: false, turn, answeredAt: this.now() });
  }

  private add(job: Job): void {
    this.jobs.push(job);
    this.takenUntil = this.now();
    this.takenTurn = Math.max(this.takenTurn, job.turn);
    if (job.rule) this.onRule(job.rule);
  }

  private async take(id: string, at: number): Promise<void> {
    const { call } = this;
    const limit = this.now() + SETTLE_LIMIT_MS;
    while (!call.over && this.now() < limit && this.now() - call.talk.lastWordsAt("teacher") < SETTLE_MS) await call.sleep(50);
    this.lastTry = call.talk.lastWordsAt("teacher");
    const { words, turn } = call.talk.wordsOfWork(at, this.takenUntil, this.takenTurn);
    const heard = words.map((h) => h.text).join("").trim();
    const last = this.jobs.at(-1);
    // A 派工 without words for a sentence that has its work already. It is not more work, and not the next sentence.
    if (!heard && last && ((turn >= 0 && last.turn === turn) || (!last.asked && at - last.at < SAME_JOB_MS))) {
      // The 前台 has the result already. A second one would sound like the result of the next sentence.
      if (last.asked) return this.quiet(id);
      last.asked = true;
      return this.answer(id, last);
    }
    const rule = ruleOf(lastSentenceOf(words));
    const job: Job = { at, heard, rule, task: null, asked: true, turn, answeredAt: null };
    this.add(job);
    if (!rule && heard) job.task = await this.tidy(heard);
    this.answer(id, job);
  }

  private async tidy(heard: string): Promise<string | null> {
    if (!this.money.smallCall()) {
      this.note("小模型的 100 次用完了，所以派工沒有整理");
      return null;
    }
    try {
      return taskOf(await this.router.ask(TIDY, heard));
    } catch {
      this.note("小模型沒有回答，所以有的派工沒有整理");
      return null;
    }
  }
  private note(words: string): void {
    if (!this.call.notes.includes(words)) this.call.notes.push(words);
  }

  private answer(id: string, job: Job): void {
    const say = job.rule === "stop" || job.rule === "hang-up" || job.rule === "stop-video" ? "" : job.rule ? "換好了。" : `做好了：${(job.task || job.heard || "這件事").slice(0, 80)}`;
    job.answeredAt = this.now();
    // After 「停」 the 前台 must be quiet.
    if (!say) return this.quiet(id);
    this.told.push(this.now());
    this.call.send({ type: "session.commentary.append", event_id: `job-${this.jobs.length}-${this.now()}`, delegation_id: id, content: say });
  }
  /** An empty thought cancels the automatic 「好」 of OpenAI. */
  private quiet(id: string): void {
    this.call.send({ type: "session.thinking.append", event_id: `job-${this.jobs.length}-${this.now()}`, delegation_id: id, content: "" });
  }
}
