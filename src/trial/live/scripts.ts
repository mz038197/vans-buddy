// What happens in each paid call of VC-329, step by step. The results are plain data; judge.ts decides.
import type { Clock } from "../../core/ports";
import { LiveCall, type CallOptions, type CallPage, type Clip, type Guard } from "./call";
import type { Money } from "./money";
import type { ItemId } from "./plan";
import type { LiveRouter } from "./router";
import { Work, type Job } from "./work";
import type { Heard, Talk } from "./talk";
import { DICTATION, HANG_UP, has, HELLO, instructions, isAbout, LOOK, LOOKING, NOT_LOOKING, RECALL, REMEMBER, saysBlind, saysResult, SLIDES, STILL_SEE, STOP_LOOKING, SWITCH, type Question, type Rule, type Sentence } from "./words";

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

/** Why a sentence does not count yet: the call had no time for it, no words came, or Vans was too late. It is not a mistake. */
export type Missed = "time" | "unheard" | "late";
export interface SentenceResult {
  say: string;
  heard: string;
  did: string;
  /** null: Vans must say it. */
  ok: boolean | null;
  /** It does not count: Vans read it wrong, or `missed`. */
  slip?: boolean;
  missed?: Missed;
  /** The program knows that the work was wrong. Vans can only say whose fault it was. */
  wrong?: boolean;
  /** Seconds from the last word of Vans to the first sound of the 前台. */
  wait?: number;
}
export const waitsOf = (lines: SentenceResult[]): number[] => lines.flatMap((l) => (l.wait === undefined ? [] : [l.wait]));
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
/** `again`: there was a sound, but no words came. */
export type SayState = "say" | "again" | "wait";
/** A sentence, its work and the result need about 11 seconds. */
export const SENTENCE_SECONDS = 14;
/** So long the sentence stays on the screen when no words come. A longer time would only cost money. */
const READ_LIMIT_MS = 12_000;
const READ_MORE_MS = 5000;
/** The words are complete when no new ones come for this time. */
const WORDS_END_MS = 1500;
/** A sound of this length was a voice. The words need about 1.5 seconds to come. */
const SPOKE_MS = 600;
const NO_WORDS_MS = 2500;
const JOB_LIMIT_MS = 4000;
const ANSWERED_LIMIT_MS = 6000;
/** From the report to the 前台 to the first words of the result. */
const RESULT_LIMIT_MS = 7000;
const NO_JOB_LIMIT_MS = 1500;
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
      if (c.callId) p.keep(name, { teacher: c.talk.teacher, front: c.talk.front, sounds: c.talk.sounds, delegations: c.talk.delegations, turns: c.talk.turns, jobs: work.jobs, ...facts(c) });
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

  /**
   * Trial E, and the short call for another voice: Vans reads the sentences. `ask` shows one sentence. The next one comes
   * only after the 前台 said the result of this one.
   */
  async sentences(item: ItemId, seconds: number, voice: string, list: Sentence[], ask: (s: Sentence, n: number, state: SayState, secondsLeft: number) => void): Promise<TalkData> {
    const turns: number[][] = list.map(() => []);
    const finished = new Set<number>();
    let lines: SentenceResult[] = [];
    const { facts: f } = await this.call({ item, seconds, video: false, voice, microphone: true }, item, async (c, w) => {
      const { talk } = c;
      const left = () => Math.max(0, Math.round(seconds - (this.now - c.startedAt) / 1000));
      const one = async (s: Sentence, n: number): Promise<void> => {
        if (c.over || left() < SENTENCE_SECONDS) return;
        const shown = this.now;
        const turn = talk.turns.push({ at: shown, say: s.say }) - 1;
        turns[n - 1].push(turn);
        const job = () => w.jobs.find((j) => j.turn === turn);
        const words = () => talk.wordsOfTurn(turn);
        ask(s, n, "say", left());
        // Only words or a 派工 say that Vans has read it. A sound alone can be the speaker or the room.
        let again = false;
        const complete = () => {
          if (job()) return true;
          if (isAbout(s.say, talk.textOfTurn(turn))) return this.now - words().at(-1)!.at >= WORDS_END_MS;
          // The voice and the noise of the room can be one long sound that began before the sentence came.
          if (!again && talk.quiet("teacher", this.now, SPOKE_MS) && talk.sounds.teacher.some((x) => x.end !== null && x.end - Math.max(x.start, shown) >= SPOKE_MS && this.now - x.end >= NO_WORDS_MS)) {
            again = true;
            ask(s, n, "again", left());
          }
          return false;
        };
        // At the limit Vans can be in the middle of the sentence, or its words are on their way.
        const begun = () => !talk.quiet("teacher", this.now, WORDS_END_MS) || isAbout(s.say, talk.textOfTurn(turn));
        const read = (await c.until(complete, READ_LIMIT_MS)) || (begun() && (await c.until(complete, READ_MORE_MS)));
        if (!read) return void (c.over || finished.add(turn));
        ask(s, n, "wait", left());
        await c.until(job, JOB_LIMIT_MS);
        const from = Math.min(job()?.at ?? Infinity, words()[0]?.at ?? Infinity);
        await c.until(() => !job() || job()!.answeredAt, ANSWERED_LIMIT_MS);
        // After 「停」 the 前台 says nothing, or only 「好」.
        if (job()?.rule === "stop") await c.until(() => talk.firstSound("front", from), 1500);
        else {
          const result = await c.until(() => talk.front.find((h, i) => h.at >= from && saysResult(talk.front.slice(0, i + 1).filter((x) => x.at >= from).map((x) => x.text).join(""))), job() ? RESULT_LIMIT_MS : NO_JOB_LIMIT_MS);
          // Its words come a little before its sound.
          if (result) await c.until(() => talk.firstSound("front", result.at - 300), 2000);
        }
        await c.until(() => talk.quiet("front", this.now, 800) && this.now - talk.lastWordsAt("front") > 400, 8000);
        if (!c.over) finished.add(turn);
      };
      try {
        for (const [i, s] of list.entries()) await one(s, i + 1);
        // No words came the first time, and there is time left.
        for (const [i, s] of list.entries()) if (!seen(s, talk, w.jobs, turns[i]).length) await one(s, i + 1);
      } finally {
        // Not before the end: a 派工 can come late, and all words together give the best clock.
        lines = list.map((s, i) => lineOf(s, talk, w.jobs, turns[i], finished));
      }
    });
    return { ...f, voice, lines, waits: waitsOf(lines), score: null };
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

/** The times that this sentence was on the screen and Vans read it. */
const seen = (s: Sentence, talk: Talk, jobs: Job[], turns: number[]): number[] => turns.filter((t) => jobs.some((j) => j.turn === t) || isAbout(s.say, talk.textOfTurn(t)));

function lineOf(s: Sentence, talk: Talk, jobs: Job[], turns: number[], finished: Set<number>): SentenceResult {
  const lines = seen(s, talk, jobs, turns).map((turn): SentenceResult => {
    const words: Heard[] = talk.wordsOfTurn(turn);
    const line = judgeSentence(s, talk.textOfTurn(turn), jobs.filter((j) => j.turn === turn));
    const wait = talk.waitAfter(words, talk.turns[turn + 1]?.at ?? Infinity) ?? (s.rule === "stop" || !words.length || !finished.has(turn) ? undefined : NO_ANSWER_SECONDS);
    // The call ended in the middle of it.
    return line.ok || finished.has(turn) ? { ...line, wait } : { ...line, wrong: undefined, slip: true, missed: "time" };
  });
  const none: SentenceResult = { say: s.say, heard: "", did: "", ok: null, slip: true, missed: turns.some((t) => finished.has(t)) ? "unheard" : "time" };
  return lines.find((l) => l.ok) ?? lines.at(-1) ?? none;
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
