// What happens in each paid call of VC-329, step by step. The results are plain data; judge.ts decides.
import type { Clock } from "../../core/ports";
import { LiveCall, type CallOptions, type CallPage, type Clip, type Guard } from "./call";
import type { Money } from "./money";
import type { ItemId } from "./plan";
import type { LiveRouter } from "./router";
import { Work, type Job } from "./work";
import { DICTATION, HANG_UP, has, HELLO, instructions, LOOK, LOOKING, NOT_LOOKING, RECALL, REMEMBER, saysBlind, SLIDES, STILL_SEE, STOP_LOOKING, SWITCH, type Question, type Rule, type Sentence } from "./words";

/** Where a sentence for the 夥伴 is in the second lecture, in seconds. */
export interface CueSpot { text: string; start: number; end: number }

export interface ScriptPorts {
  clock: Clock;
  money: Money;
  router: LiveRouter;
  guard: Guard;
  model: string;
  newPage(): CallPage;
  /** The sentence as a sound file, spoken by the offline voice of Windows. */
  speak(text: string): Promise<Clip>;
  /** What happens now, for the screen. */
  step(now: string): void;
  /** The call that runs, so that 「停止」 and a closed window can end it. */
  running(call: LiveCall): void;
  stopped(): boolean;
  /** Cut the way to the router, as when the network is gone. */
  block(on: boolean): void;
  /** Keep the whole transcript on this computer. It never goes into the result. */
  keep(name: string, transcript: unknown): void;
}

/** What every call leaves for the result. */
export interface CallFacts { connectSeconds: number | null; lifeSeconds: number | null; reason: string; minutes: number; notes: string[] }
/** A good end: the program ended it, or the time of the part was over. */
export const endedWell = (f: CallFacts): boolean => f.reason === "asked" || f.reason === "time";

export interface SentenceResult { say: string; heard: string; did: string; /** null: Vans must say it. */ ok: boolean | null; /** Vans made a slip, or had no time. */ slip?: boolean; /** The program knows that the work was wrong. Vans can only say whose fault it was. */ wrong?: boolean }
export interface AnswerResult { ask: string; should: string; answer: string; ok: boolean | null }

export type JkData = CallFacts & { spoke: boolean; quiet: boolean; hungUp: boolean };
export type TalkData = CallFacts & { voice: string; lines: SentenceResult[]; waits: number[]; score: number | null };
export type LostData = CallFacts & { extraSeconds: number | null; own: string };
export type RestartData = CallFacts & { own: string; downSeconds: number | null; extraSeconds: number | null; recorded: number | null };
export type SlidesData = CallFacts & { answers: AnswerResult[] };
export type StartStopData = CallFacts & { startSeconds: number | null; sees: AnswerResult; remembers: AnswerResult; stopSeconds: number | null; blind: AnswerResult };
export type SwitchData = SlidesData & { switchSeconds: number | null };
export type LectureData = CallFacts & { playedSeconds: number; wrongJobs: number[]; wrongAnswers: number[]; cues: { text: string; answered: boolean }[] };

/** What the computer says in each trial. The sound files are ready before a call starts, so no paid second goes by. */
export const SPOKEN: Partial<Record<ItemId, string[]>> = {
  JK: [HELLO, DICTATION, HANG_UP],
  L: [HELLO],
  V1: SLIDES.map((q) => q.ask),
  V2: [REMEMBER, HELLO, LOOK.ask, RECALL.ask, STOP_LOOKING, STILL_SEE],
  V4: SWITCH.map((q) => q.ask),
};

const ANSWER_LIMIT_MS = 8000;
/** No sound at all counts as a slow answer. */
const NO_ANSWER_SECONDS = 10;
/** In trial L, the call runs well before something goes wrong. Then the router gets more than its 50 seconds. */
const FAULT_AT_MS = 18_000;
/** When the router counts as stopped: so many requests in a row failed, for at least this time. */
const DOWN_TRIES = 3;
const DOWN_MS = 3000;
const WAIT_FOR_ROUTER_MS = 62_000;
const facts = (c: LiveCall): CallFacts => ({ connectSeconds: c.connectSeconds, lifeSeconds: c.lifeSeconds, reason: c.reason ?? "", minutes: c.minutes, notes: c.notes });

export class Scripts {
  constructor(private readonly p: ScriptPorts) {}

  private get now(): number {
    return this.p.clock.now();
  }

  /** Start one call, do `body`, and end the call in every case. */
  private async call<T>(o: Omit<CallOptions, "instructions"> & { instructions?: string }, name: string, body: (c: LiveCall, w: Work) => Promise<T>, onRule?: (r: Rule, c: LiveCall) => void): Promise<{ facts: CallFacts; startedAt: number; value: T }> {
    const { p } = this;
    const c = new LiveCall({ page: p.newPage(), router: p.router, money: p.money, clock: p.clock, guard: p.guard, model: p.model }, { instructions: instructions({ lecture: false, strict: false }), ...o });
    p.running(c);
    const work = new Work(c, p.router, p.money, () => this.now, (r) => onRule?.(r, c));
    try {
      p.step("正在接通…");
      await c.start();
      void work.run();
      const value = await body(c, work);
      await c.end("asked");
      return { facts: facts(c), startedAt: c.startedAt, value };
    } finally {
      await c.end("asked");
      if (c.callId) p.keep(name, { teacher: c.talk.teacher, front: c.talk.front, sounds: c.talk.sounds, delegations: c.talk.delegations, jobs: work.jobs, ...facts(c) });
    }
  }

  /** The computer says one sentence into the call. Returns the end of its sound. */
  private async say(c: LiveCall, text: string): Promise<number> {
    const clip = await this.p.speak(text);
    await c.until(() => c.talk.quiet("front", this.now, 600), 6000);
    this.p.step(`電腦說：「${text}」`);
    c.page.play(clip);
    await c.until(() => c.clipOn, 2000);
    await c.until(() => !c.clipOn, 30_000);
    return this.now;
  }

  /** The answer after `since`: wait for the first sound, and then until the 前台 is quiet. */
  private async answer(c: LiveCall, since: number, limitMs = ANSWER_LIMIT_MS): Promise<string | null> {
    const sound = await c.until(() => c.talk.firstSound("front", since), limitMs);
    if (!sound) return null;
    await c.until(() => c.talk.quiet("front", this.now, 900) && this.now - c.talk.lastWordsAt("front") > 400, 10_000);
    const text = c.talk.wordsSince("front", since);
    this.p.step(`夥伴說：「${text}」`);
    return text;
  }

  private async question(c: LiveCall, q: Question): Promise<AnswerResult> {
    const text = c.over ? null : await this.answer(c, await this.say(c, q.ask));
    return { ask: q.ask, should: q.want.map((w) => w[0]).join("、"), answer: text ?? "", ok: text === null ? false : has(text, q.want) ? true : null };
  }

  /** Trials J and K: 30 seconds. Connect, say hello, 聽寫, and end with 「掛斷」. */
  async connect(item: ItemId, seconds: number, voice: string): Promise<JkData> {
    const { facts: f, value } = await this.call({ item, seconds, video: false, voice, idle: true }, "JK", async (c, w) => {
      const spoke = !!(await this.answer(c, await this.say(c, HELLO), 5000));
      // 聽寫: the 前台 must not hear this, so it must not answer it.
      await c.until(() => c.talk.quiet("front", this.now, 600), 3000);
      c.page.hear(false);
      const from = this.now;
      await this.say(c, DICTATION);
      await c.until(() => c.talk.firstSound("front", from), 2000);
      const quiet = !c.over && !c.talk.firstSound("front", from) && !w.jobs.some((j) => j.at >= from && j.asked);
      c.page.hear(true);
      await this.say(c, HANG_UP);
      await c.until(() => false, 6000);
      return { spoke, quiet, hungUp: w.jobs.some((j) => j.rule === "hang-up") };
    }, (r, c) => r === "hang-up" && void c.end("asked"));
    return { ...f, ...value };
  }

  /** Trial E, and the short call for another voice: Vans reads the sentences. `ask` shows one sentence. */
  async sentences(item: ItemId, seconds: number, voice: string, list: Sentence[], ask: (s: Sentence, n: number, state: "say" | "wait", secondsLeft: number) => void): Promise<TalkData> {
    const lines: SentenceResult[] = [];
    const waits: number[] = [];
    const { facts: f } = await this.call({ item, seconds, video: false, voice, microphone: true }, item, async (c, w) => {
      const left = () => Math.max(0, Math.round(seconds - (this.now - c.startedAt) / 1000));
      const one = async (s: Sentence, n: number): Promise<SentenceResult> => {
        const none: SentenceResult = { say: s.say, heard: "", did: "", ok: null, slip: true };
        // A sentence and its answer need up to 12 seconds. A cut sentence would be a wrong result.
        if (c.over || left() < 12) return none;
        await c.until(() => c.talk.quiet("front", this.now, 400), 5000);
        ask(s, n, "say", left());
        const from = this.now;
        const began = await c.until(() => c.talk.firstSound("teacher", from), 9000);
        if (!began) return none;
        await c.until(() => c.talk.quiet("teacher", this.now, 700), 10_000);
        ask(s, n, "wait", left());
        const job = () => w.jobs.find((j) => j.at >= began.start);
        // The small model needs a moment. A rule is ready at once.
        await c.until(() => job()?.rule || job()?.task, 5000);
        // The work can come before the sound. After 「停」 the 前台 may say nothing.
        const sound = await c.until(() => c.talk.firstSound("front", began.start), s.rule === "stop" ? 1500 : 4000);
        if (!sound && s.rule !== "stop") waits.push(NO_ANSWER_SECONDS);
        if (sound) {
          const said = c.talk.sounds.teacher.filter((t) => t.start >= from && t.end !== null && t.end <= sound.start).at(-1);
          waits.push(Math.max(0, said ? sound.start - said.end! : 0) / 1000);
          await c.until(() => c.talk.quiet("front", this.now, 600), 5000);
        }
        return judgeSentence(s, c.talk.wordsSince("teacher", from), w.jobs.filter((j) => j.at >= began.start));
      };
      for (const [i, s] of list.entries()) lines.push(await one(s, i + 1));
      // Nobody said it the first time, and there is time left.
      for (const [i, s] of list.entries()) if (lines[i].slip) lines[i] = await one(s, i + 1);
    });
    return { ...f, voice, lines, waits, score: null };
  }

  /**
   * Trial L: nobody looks after the call any more. The router must end it. `fault`: what goes wrong.
   * The 斷網 and the 睡眠 are simulated: the packets and the reports stop, as they do for real.
   */
  async lost(item: ItemId, seconds: number, voice: string, fault: "crash" | "offline" | "sleep"): Promise<LostData> {
    const before = await this.p.router.usage();
    let faultAt = 0;
    let own = "";
    let call: LiveCall | null = null;
    const { facts: f, startedAt } = await this.call({ item, seconds, video: false, voice, network: fault !== "crash" }, `L-${fault}`, async (c) => {
      call = c;
      await this.answer(c, await this.say(c, HELLO), 5000);
      await c.until(() => this.now - c.startedAt >= FAULT_AT_MS, FAULT_AT_MS);
      if (c.over) return;
      faultAt = this.now;
      if (fault === "offline") {
        this.p.step("網路斷了（模擬）。看夥伴會不會自己結束通話…");
        this.p.block(true);
        await c.page.offline(true);
        while (this.now < faultAt + WAIT_FOR_ROUTER_MS && !this.p.stopped()) await c.sleep(250);
        own = c.over ? `夥伴自己也結束了（${c.reason === "no-router" ? "45 秒連不到 router" : "連線中斷"}）` : "夥伴沒有自己結束";
        this.p.block(false);
        return;
      }
      c.leaveAlone();
      if (fault === "crash") {
        this.p.step("夥伴當掉了（真的關掉負責通話的程式）。等 router 結束通話…");
        c.page.crash();
      } else {
        this.p.step("電腦睡著了（模擬）。等 router 結束通話…");
        await c.page.offline(true);
      }
      await c.until(() => false, WAIT_FOR_ROUTER_MS);
      own = await this.routerEnded(c);
    }).finally(() => this.p.block(false));
    await (call as LiveCall | null)?.settle();
    return { ...f, minutes: (call as LiveCall | null)?.minutes ?? f.minutes, own, extraSeconds: await this.extra(before.actual_seconds, startedAt, faultAt) };
  }

  /** The next report says if the router ended the call while nobody looked after it. */
  private async routerEnded(c: LiveCall): Promise<string> {
    if (c.over) return "";
    c.comeBack();
    await c.reportNow();
    return c.reason === "router-ended" ? "router 已經自己結束通話" : "router 沒有自己結束通話";
  }

  /** What the router counted after `from`, when nobody used the call any more. */
  private async extra(before: number, startedAt: number, from: number): Promise<number | null> {
    if (!from) return null;
    const after = await this.p.router.usage().catch(() => null);
    return after && Math.max(0, after.actual_seconds - before - (from - startedAt) / 1000);
  }

  /** The last part of trial L: Vans restarts the router while a call runs. */
  async restart(item: ItemId, seconds: number, voice: string, now: () => void): Promise<RestartData> {
    const before = await this.p.router.usage();
    let downSeconds: number | null = null;
    let upAt = 0;
    let own = "";
    const { facts: f, startedAt } = await this.call({ item, seconds, video: false, voice }, "LR", async (c) => {
      now();
      let downAt = 0;
      let failed = 0;
      let failedAt = 0;
      while (!c.over && !upAt) {
        const alive = await this.p.router.alive();
        // One request that fails can be the network of the classroom. A restart takes longer.
        failed = alive ? 0 : failed + 1;
        if (failed === 1) failedAt = this.now;
        if (failed >= DOWN_TRIES && this.now - failedAt >= DOWN_MS && !downAt) {
          downAt = failedAt;
          // From here on nobody reports, so only the restarted router can end the call.
          c.leaveAlone();
          this.p.step("router 停了。等它回來…");
        }
        if (alive && downAt) upAt = this.now;
        // Vans did not press it.
        if (!downAt && !failed && this.now - c.startedAt > 30_000) return;
        await c.sleep(500);
      }
      if (downAt) downSeconds = ((upAt || this.now) - downAt) / 1000;
      if (!upAt) return;
      this.p.step("router 回來了。看它會不會自己結束這個沒有人用的通話…");
      await c.until(() => false, 52_000);
      own = await this.routerEnded(c);
    });
    const after = await this.p.router.usage().catch(() => null);
    return { ...f, own, downSeconds, recorded: after && after.actual_seconds - before.actual_seconds, extraSeconds: upAt ? await this.extra(before.actual_seconds, startedAt, upAt) : null };
  }

  async slides(item: ItemId, seconds: number, voice: string): Promise<SlidesData> {
    const { facts: f, value } = await this.call({ item, seconds, video: true, voice, idle: true }, "V1", async (c) => {
      c.send(this.look("螢幕"));
      return this.questions(c, SLIDES);
    });
    return { ...f, answers: value };
  }

  private look = (source: string) => ({ type: "session.instructions.append", event_id: `look-${this.now}`, delegation_id: null, content: LOOKING(source) });

  private async questions(c: LiveCall, list: Question[]): Promise<AnswerResult[]> {
    const out: AnswerResult[] = [];
    for (const q of list) {
      c.page.show(q.picture);
      await c.until(() => c.talk.quiet("front", this.now, 600), 5000);
      // The 前台 takes a picture only now and then. Give it time to see the new one.
      await c.sleep(c.over ? 0 : 1500);
      out.push(await this.question(c, q));
    }
    return out;
  }

  /** Trial V2: a call with sound only, then a new call with the screen and the earlier words, then 「不要看了」. */
  async startStop(item: ItemId, seconds: [number, number], voice: string): Promise<StartStopData> {
    const first = await this.call({ item, seconds: seconds[0], video: false, voice, idle: true }, "V2-聲音", async (a) => {
      const history: CallOptions["input"] = [];
      for (const text of [REMEMBER, HELLO]) {
        const reply = await this.answer(a, await this.say(a, text));
        history.push({ type: "message", role: "user", content: [{ type: "input_text", text }] });
        if (reply) history.push({ type: "message", role: "assistant", content: [{ type: "output_text", text: reply }] });
      }
      let stopSeconds: number | null = null;
      const asked = this.now;
      const second = await this.call({ item, seconds: seconds[1], video: true, voice, input: history }, "V2-螢幕", async (b) => {
        // The router ended the first call when this one began.
        void a.end("asked");
        b.page.show(LOOK.picture);
        const on = await b.until(() => b.video.find((v) => v.source), 8000);
        b.send(this.look("螢幕"));
        await b.sleep(1500);
        const sees = await this.question(b, LOOK);
        const remembers = await this.question(b, RECALL);
        const said = await this.say(b, STOP_LOOKING);
        const off = on && (await b.until(() => b.video.find((v) => !v.source && v.at >= on.at), 5000));
        if (off) stopSeconds = Math.max(0, off.at - said) / 1000;
        await b.sleep(2000);
        const still = await this.answer(b, await this.say(b, STILL_SEE));
        const blind: AnswerResult = { ask: STILL_SEE, should: "說自己現在看不到", answer: still ?? "", ok: still === null ? false : saysBlind(still) ? true : null };
        return { startSeconds: on ? (on.at - asked) / 1000 : null, sees, remembers, blind };
      }, (r, b) => {
        if (r !== "stop-video") return;
        b.page.show(null);
        b.send({ type: "session.instructions.append", event_id: `blind-${this.now}`, delegation_id: null, content: NOT_LOOKING });
      });
      return { ...second.facts, ...second.value, stopSeconds };
    });
    return { ...first.value, minutes: first.value.minutes + first.facts.minutes, notes: [...first.facts.notes.filter((n) => !n.startsWith("連線中斷")), ...first.value.notes] };
  }

  /** Trial V4: from the screen to the camera in the same call. */
  async switchSource(item: ItemId, seconds: number, voice: string): Promise<SwitchData> {
    let switchSeconds: number | null = null;
    const { facts: f, value } = await this.call({ item, seconds, video: true, voice, idle: true }, "V4", async (c) => {
      c.send(this.look("螢幕"));
      const answers = await this.questions(c, SWITCH.filter((q) => q.picture.source === "螢幕"));
      const camera = SWITCH.filter((q) => q.picture.source === "鏡頭");
      const asked = this.now;
      c.page.show(camera[0].picture);
      const on = await c.until(() => c.video.find((v) => v.source === "鏡頭"), 5000);
      if (on) switchSeconds = (on.at - asked) / 1000;
      c.send(this.look("鏡頭"));
      return [...answers, ...(await this.questions(c, camera))];
    });
    return { ...f, answers: value, switchSeconds };
  }

  /** Trials H and V3: a whole lecture goes into the call. `cues`: the sentences for the 夥伴 in it. */
  async lecture(item: ItemId, seconds: number, voice: string, o: { clip: Clip; cues: CueSpot[]; video: boolean; strict: boolean }, seen: (secondsLeft: number) => void): Promise<LectureData> {
    const { facts: f, value } = await this.call({ item, seconds, video: o.video, voice, instructions: instructions({ lecture: true, strict: o.strict }) }, item, async (c, w) => {
      if (o.video) c.send(this.look("螢幕"));
      c.page.play(o.clip);
      await c.until(() => c.clipOn, 10_000);
      const began = this.now;
      for (let n = 0; c.clipOn && !c.over; n++) {
        if (o.video && n % 6 === 0) c.page.show(SLIDES[(n / 6) % SLIDES.length].picture);
        seen(Math.max(0, seconds - (this.now - c.startedAt) / 1000));
        await c.until(() => !c.clipOn, 5000);
      }
      const ended = c.endedAt ?? this.now;
      const playedSeconds = (ended - began) / 1000;
      return { playedSeconds, ...judgeLecture(c.talk.answers().map((a) => a.start), w.jobs, w.told, o.cues, began, playedSeconds) };
    });
    return { ...f, ...value };
  }
}

/** Only facts. A sentence that the program cannot decide goes to Vans. */
export function judgeSentence(s: Sentence, heard: string, jobs: Job[]): SentenceResult {
  const did = jobs.map((j) => (j.rule ? RULE_WORDS[j.rule] : j.task || j.heard)).join("；");
  const base = { say: s.say, heard, did };
  if (s.rule) return jobs.length && jobs.every((j) => j.rule === s.rule) ? { ...base, ok: true } : { ...base, ok: null, wrong: true };
  if (!jobs.length || jobs.some((j) => j.rule)) return { ...base, ok: null, wrong: true };
  return { ...base, ok: has(did, s.want) ? true : null };
}
export const RULE_WORDS: Record<Rule, string> = { stop: "停", "next-page": "下一頁", "last-page": "上一頁", "stop-video": "不要看了", "hang-up": "掛斷" };

/** After a sentence for the 夥伴, its answer may start within this time. */
const ANSWER_WINDOW_SECONDS = 8;
/** The 前台 reads out a result. That is not an answer to the lecture. */
const TOLD_WINDOW_MS = 8000;

/** `answers`: when the 前台 began to speak. The times in the result are seconds of the lecture. */
export function judgeLecture(answers: number[], jobs: Job[], told: number[], cues: CueSpot[], began: number, played: number) {
  const second = (at: number) => Math.round((at - began) / 1000);
  const cueAt = (at: number) => cues.find((q) => (at - began) / 1000 >= q.start && (at - began) / 1000 <= q.end + ANSWER_WINDOW_SECONDS);
  return {
    wrongJobs: jobs.filter((j) => !cueAt(j.at)).map((j) => second(j.at)),
    wrongAnswers: answers.filter((at) => !cueAt(at) && !told.some((t) => at >= t && at <= t + TOLD_WINDOW_MS)).map(second),
    cues: cues.filter((q) => q.end <= played).map((q) => ({ text: q.text, answered: [...answers, ...jobs.map((j) => j.at)].some((at) => cueAt(at) === q) })),
  };
}
