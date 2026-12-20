// What happens after each click in phase 2 and in trial D: the order, the money, and what may be done again.
// It knows no window and no network: app.ts gives the real parts, and the rehearsals give fakes.
import type { Clock } from "../../core/ports";
import { CUE_SECONDS, CUES, LECTURE_SECONDS } from "../lecture";
import { quote, type TrialResult } from "../result";
import type { Screen } from "../screens";
import type { CallPage, Clip, Guard, LiveCall } from "./call";
import { cannotPass, judge, partIsGood } from "./judge";
import * as screens from "./live-screens";
import { Money, type StateStore } from "./money";
import { itemOf, ITEMS, partMinutes, READ_AGAIN_SECONDS, SECOND_READING_SECONDS, VOICE_AGAIN, type ItemId, type Part } from "./plan";
import { LiveError, type LiveRouter } from "./router";
import { endedWell, Scripts, SENTENCE_SECONDS, SPOKEN, waitsOf, type AnswerResult, type CueSpot, type LectureData, type SayState, type SentenceResult, type SlidesData, type StartStopData, type SwitchData, type TalkData } from "./scripts";
import { SENTENCES, type Sentence } from "./words";

export interface Player { done: Promise<void>; stop(): void; pause(on: boolean): void }
/** The recordings of trial D. */
export interface Studio {
  microphones(): Promise<string[]>;
  record(microphone: string, name: string, seconds: number, seen: (seconds: number) => void): { file: string; done: Promise<void>; stop(): void };
  /** Is there a voice in this short recording? */
  hasVoice(file: string): boolean;
  /** null: the length and the volume are good. */
  lectureProblem(file: string): Promise<string | null>;
  /** Vans picks a file. null: nothing chosen. */
  choose(): Promise<string | null>;
  convert(file: string): Promise<string>;
  mix(lecture: string, cues: { text: string; file: string }[]): Promise<Mix | string>;
  play(file: string, rate: number, seen: (seconds: number) => void): Player;
  exists(file: string): boolean;
}
/** `listen`: the whole lecture with the sentences. `second`: its first 10 minutes, for trial H. */
export interface Mix { listen: string; listenSeconds: number; second: string; spots: CueSpot[]; note: string }

export interface LivePorts {
  show(screen: Screen): void;
  clock: Clock;
  store: StateStore;
  /** The key that the 夥伴 itself uses from the environment. Nobody opens a file for it. */
  envKey(): string | null;
  connect(key: string): { router: LiveRouter; guard: Guard & { end(): void } };
  newPage(): CallPage;
  speak(text: string): Promise<Clip>;
  studio: Studio;
  save(result: TrialResult): boolean;
  keep(name: string, transcript: unknown): void;
  /** The computer must not sleep while a call or a recording runs. */
  awake(on: boolean): void;
}

interface LectureState { lecture: string | null; cues: (string | null)[]; mix: Mix | null; mine: boolean }
const VOICES = { first: "bailin", second: "tanyang", third: "marin" } as const;
const MIC_TEST_SECONDS = 5;
const RECORD_START_MS = 20_000;
/** The end of a call needs a moment. So the last call of the second try ends this much before the limit. */
const END_SECONDS = 3;

/** Vans went back to the list. */
class Back extends Error {}

export class LiveFlow {
  private money!: Money;
  private key: string | null;
  private link: { router: LiveRouter; guard: Guard & { end(): void } } | null = null;
  private blocked = false;
  private model = "";
  private screen: Screen | null = null;
  private answer: ((button: string, text: string) => void) | null = null;
  private call: LiveCall | null = null;
  private onStop: (() => void) | null = null;
  private stopped = false;
  private closing = false;
  /** Vans wants to do the restart of the router after the rest. */
  private restartLater = false;

  constructor(private readonly p: LivePorts) {
    this.key = p.envKey();
  }

  /** Runs until Vans goes back to the menu. */
  async run(): Promise<void> {
    try {
      this.money = new Money(this.p.store);
    } catch {
      await this.choose(screens.brokenScreen());
      return;
    }
    let item: ItemId | null = null;
    let part: string | null = null;
    // The second try of trial E goes on at once. Vans must not look for it in the list.
    if (this.money.state.retest && this.next() === "E") item = "E";
    while (!this.closing) {
      try {
        if (this.money.state.openCalls.length) {
          try {
            await this.settle();
          } catch (err) {
            // Without a key or the network Vans can still do A, B and C. The next visit asks again.
            if (err instanceof Back) return;
            throw err;
          }
        }
        if (!item) {
          const button = await this.choose(this.home());
          if (button === "back") return;
          if (button === "redo") ({ item, part } = await this.whichAgain());
          else item = this.next();
          if (!item) continue;
        }
        const doing: ItemId = item;
        const what = part;
        item = part = null;
        ({ item, part } = await this.play(doing, what));
      } catch (err) {
        item = part = null;
        if (!(err instanceof Back) && !this.closing) await this.choose(screens.errorScreen(quote((err as Error).message)));
      }
    }
  }

  press(screenId: string, button: string, text = ""): void {
    if (screenId !== this.screen?.id || !this.screen.buttons.some((b) => b.id === button)) return;
    if (button === "stop") this.stop();
    const answer = this.answer;
    this.answer = null;
    answer?.(button, text);
  }

  private stop(): void {
    this.stopped = true;
    if (this.call && !this.call.over) this.show(screens.stoppingCallScreen());
    void this.call?.end("asked");
    this.onStop?.();
  }

  /** The window closes, or the computer goes to sleep. Resolves when no call is open. */
  async close(): Promise<void> {
    this.closing = true;
    this.stop();
    await this.call?.end("asked");
    this.link?.guard.end();
  }
  /** End what runs now. The window stays. */
  async interrupt(): Promise<void> {
    this.stop();
    await this.call?.end("asked");
  }

  // Screens.
  private show(screen: Screen): void {
    if (this.closing) return;
    const now = this.p.clock.now();
    this.screen = this.money ? { ...screen, money: screens.MONEY(this.money.minutes(now), this.money.dollars(now)) } : screen;
    this.p.show(this.screen);
  }
  private chosen(screen: Screen): Promise<[string, string]> {
    return new Promise((resolve) => {
      this.answer = (button, text) => resolve([button, text]);
      this.show(screen);
    });
  }
  private choose = async (screen: Screen): Promise<string> => (await this.chosen(screen))[0];
  /** 「回到清單」 and 「停止」 leave the trial. */
  private async ask(screen: Screen): Promise<string> {
    const button = await this.choose(screen);
    if (button === "back" || button === "stop") throw new Back();
    return button;
  }
  private leaveIfStopped(): void {
    if (this.stopped) throw new Back();
  }

  // The order.
  private status(id: ItemId): screens.ItemStatus {
    const s = this.money.state.items[id];
    if (s?.pass) return "good";
    // null: there is no result yet, for example because the time was over. That is not a failure.
    if (s?.tried && s.pass === false) return "bad";
    if (s && Object.keys(s.parts).length) return "half";
    return id === "LR" && this.restartLater ? "later" : "todo";
  }
  private home(): Screen {
    const status = Object.fromEntries(ITEMS.map((i) => [i.id, this.status(i.id)])) as Record<ItemId, screens.ItemStatus>;
    return screens.homeScreen(status, this.next(), this.whyStopped(), this.againList().length > 0, this.money.state.retest && !this.money.state.items.E?.tried ? this.money.retestMinutesLeft() : null);
  }
  private whyStopped(): string | null {
    const { locked, items, retest } = this.money.state;
    if (locked) return `已經鎖住，不會再花錢：${locked}。請告訴凡思。`;
    if (items.E?.tried && items.E.pass === false) return screens.E_STOP;
    return items.E?.tried ? (retest ? screens.RETEST_STOP : items.E.pass ? null : screens.E_STOP) : null;
  }
  /** E must be good before everything after it. The recordings must be good before H and V3. */
  private allowed(id: ItemId): boolean {
    const { items, locked, retest } = this.money.state;
    if (locked || (retest && id !== "E")) return false;
    const after = ITEMS.findIndex((i) => i.id === id) > ITEMS.findIndex((i) => i.id === "E");
    if (after && !items.E?.pass) return false;
    return !(id === "H" || id === "V3") || !!items.D?.pass;
  }
  /** The first one that is not done. A failed one does not block the rest. */
  private next(): ItemId | null {
    const open = ITEMS.filter((i) => !this.money.state.items[i.id]?.tried && this.allowed(i.id) && i.id !== "FG");
    const later = open.filter((i) => i.id !== "LR" || !this.restartLater);
    return (later[0] ?? open[0])?.id ?? null;
  }

  private againList(): { id: ItemId; note: string }[] {
    const { items, retest } = this.money.state;
    if (retest) return [];
    const tested = items.H?.tried || items.V3?.tried;
    return ITEMS.filter((i) => items[i.id]?.tried && (this.allowed(i.id) || i.id === "E") && !this.money.state.locked && !(i.id === "D" && tested) && this.canPayAgain(i.id)).map((i) => ({ id: i.id, note: `${items[i.id]!.pass ? "已經成功" : "沒成功"}，${this.againNote(i.id)}` }));
  }
  /** For example a whole V3 costs more than the reserve, so there is no button that can only say no. */
  private canPayAgain(id: ItemId): boolean {
    return this.partsAgain(id).some((p) => !this.money.refusal(id, partMinutes(p, true), this.p.clock.now()));
  }
  private partsAgain = (id: ItemId): Part[] => (id === "FG" ? [VOICE_AGAIN] : itemOf(id).parts);
  private againNote(id: ItemId): string {
    const each = this.partsAgain(id).map((p) => partMinutes(p, true));
    return `${each.length > 1 ? "每次" : ""}${screens.price(each[0])}`;
  }
  private async whichAgain(): Promise<{ item: ItemId; part: string | null }> {
    const item = (await this.ask(screens.redoItemScreen(this.againList()))) as ItemId;
    return { item, part: await this.whichPart(item) };
  }
  private async whichPart(id: ItemId): Promise<string | null> {
    const parts = this.partsAgain(id);
    if (parts.length === 1) return parts[0].id;
    const done = this.money.item(id).parts;
    return this.ask(screens.redoPartScreen(id, parts.map((p) => ({ id: p.id, note: `${done[p.id] ? (done[p.id].good ? "成功" : "沒成功") : "還沒做"}，${screens.price(partMinutes(p, true))}` }))));
  }

  // The setup.
  private async askKey(wrong: string | null = null): Promise<void> {
    for (;;) {
      const [button, text] = await this.chosen(screens.keyScreen(wrong));
      if (button === "back") throw new Back();
      const key = text.trim();
      if (/^[\x21-\x7e]{20,200}$/.test(key)) {
        this.useKey(key);
        return;
      }
      wrong = "這不像 API Key。請重新複製，再貼一次。";
    }
  }
  private useKey(key: string): void {
    this.link?.guard.end();
    this.key = key;
    const { router, guard } = this.p.connect(key);
    this.link = { router: this.gate(router), guard };
  }
  /** Trial L cuts the way to the router here. */
  private gate(router: LiveRouter): LiveRouter {
    return new Proxy(router, {
      get: (target, name: keyof LiveRouter) => (...args: never[]) => (this.blocked ? Promise.reject(new LiveError("network", "斷網試驗")) : (target[name] as (...a: never[]) => unknown)(...args)),
    });
  }
  private async linked(): Promise<NonNullable<LiveFlow["link"]>> {
    if (!this.link) {
      if (this.key) this.useKey(this.key);
      else await this.askKey();
    }
    return this.link!;
  }

  /** Free. It comes back only when a call can start. */
  private async ready(): Promise<void> {
    for (;;) {
      const { router } = await this.linked();
      this.show(screens.checkingSetupScreen());
      try {
        const { model, usage } = await router.check();
        this.model = model;
        if (!this.money.seen(usage, this.p.clock.now())) {
          await this.ask(screens.refusedScreen(this.money.state.locked!));
        }
        return;
      } catch (err) {
        if (err instanceof Back) throw err;
        await this.trouble(err);
      }
    }
  }
  private async trouble(err: unknown): Promise<void> {
    if (!(err instanceof LiveError)) throw err;
    if ((await this.ask(screens.problemScreen(err.problem, err.detail))) === "key") await this.askKey();
  }

  /** The program ended while a call was open. End it before anything else. */
  private async settle(): Promise<void> {
    for (;;) {
      const { router } = await this.linked();
      this.show(screens.settlingScreen());
      try {
        for (const c of this.money.state.openCalls) if (!c.callId.startsWith("unknown")) await router.close(c.callId);
        const usage = await router.usage();
        for (const c of [...this.money.state.openCalls]) this.money.closed(c.callId, usage, this.p.clock.now());
        return;
      } catch (err) {
        await this.trouble(err);
      }
    }
  }

  // One trial.
  private async play(id: ItemId, only: string | null): Promise<{ item: ItemId | null; part: string | null }> {
    this.stopped = false;
    this.onStop = null;
    this.p.awake(true);
    let result: TrialResult;
    try {
      result = id === "D" ? await this.lecture(only !== null) : id === "E" && this.money.state.retest ? await this.retest() : await this.paid(id, only);
    } finally {
      this.onStop = null;
      this.blocked = false;
      this.p.awake(false);
    }
    const saved = this.record(id, result);
    // The calls of trial E also say how fast the answers were, and if a voice was good.
    let voice: { result: TrialResult; saved: boolean } | null = null;
    if (id === "E" && result.pass) {
      const fg = this.money.item("FG");
      fg.parts = Object.fromEntries(Object.entries(this.money.item("E").parts).map(([k, v]) => [k, { good: true, data: v.data }]));
      const r = judge("FG", fg);
      voice = { result: r, saved: this.record("FG", r) };
    }
    let last = await this.end(id, result, saved, voice ? "FG" : this.next());
    if (voice && last === "next") {
      last = await this.end("FG", voice.result, voice.saved, this.next());
      if (last === "redo") return { item: "FG", part: VOICE_AGAIN.id };
    }
    if (last === "redo") return { item: id, part: await this.whichPart(id) };
    return { item: last === "next" ? this.next() : null, part: null };
  }

  /** false: the result could not be saved as a file. */
  private record(id: ItemId, result: TrialResult): boolean {
    const state = this.money.item(id);
    state.tried = true;
    state.pass = result.pass;
    this.money.save();
    return this.p.save(result);
  }

  private end(id: ItemId, result: TrialResult, saved: boolean, next: ItemId | null): Promise<string> {
    // The result of FG comes after the one of E, and it costs nothing.
    const stop = next === "FG" ? null : this.whyStopped();
    const redo = !result.pass && this.againList().some((i) => i.id === id) ? `${this.againNote(id)}，用重做的預備` : null;
    return this.choose(screens.resultScreen(result, { saved, next: stop ? null : next, redo, stop }));
  }

  private async paid(id: Exclude<ItemId, "D">, only: string | null): Promise<TrialResult> {
    const state = this.money.item(id);
    const all = id === "FG" ? [VOICE_AGAIN] : itemOf(id).parts;
    const parts = all.filter((p) => (only ? p.id === only : !state.parts[p.id]));
    /** A lecture is shorter when only the reserve can pay for it. */
    const short = (p: Part) => {
      const planLeft = ITEMS.find((i) => i.id === id)!.parts.reduce((sum, x) => sum + partMinutes(x), 0) - state.minutes;
      return !!p.againSeconds && (allShort || planLeft < partMinutes(p) - 0.01);
    };
    const full = parts.reduce((sum, p) => sum + partMinutes(p), 0);
    // Vans stopped a lecture before. All lectures get shorter when that makes the rest possible.
    const allShort = this.money.refusal(id, full, this.p.clock.now()) !== null;
    const cost: screens.Cost = { parts, minutes: parts.reduce((sum, p) => sum + partMinutes(p, short(p)), 0), again: only !== null };
    if (id !== "FG") {
      if ((await this.ask(screens.introScreen(id, cost))) === "later") {
        this.restartLater = true;
        throw new Back();
      }
    }
    await this.ready();
    const clips = new Map<string, Clip>();
    if (SPOKEN[id]) {
      this.show(screens.preparingScreen(id));
      for (const text of SPOKEN[id]!) clips.set(text, await this.p.speak(text));
    }
    this.leaveIfStopped();
    const refused = this.money.refusal(id, cost.minutes, this.p.clock.now());
    if (refused) {
      // It used its money and cannot go on. It must not block the trials after it. After E nothing starts without a pass.
      if (state.minutes > 0 && id !== "E") {
        state.tried = true;
        this.money.save();
      }
      await this.ask(screens.refusedScreen(refused));
    }
    for (const [n, part] of parts.entries()) {
      const again = short(part);
      const why = this.money.refusal(id, partMinutes(part, again), this.p.clock.now());
      if (why) await this.ask(screens.refusedScreen(why));
      const later = parts.slice(n + 1).flatMap((p) => p.calls).reduce((sum, c) => sum + c.seconds, 0);
      const data = await this.part(id, part, n + 1, parts.length, again, clips, later);
      // What Vans stopped does not count. The money does.
      if (this.stopped) throw new Back();
      state.parts[part.id] = { good: partIsGood(id, data), data };
      this.money.save();
      if (id === "E" && cannotPass(data as TalkData)) break;
      if (this.money.state.locked) break;
    }
    return judge(id, state);
  }

  /**
   * Trial E once more, only for what is missing: first the sentences that did not count, then the second reading, and then
   * what is still left. The time of all calls together stays under what Vans agreed to.
   */
  private async retest(): Promise<TrialResult> {
    const state = this.money.item("E");
    const talk = (id: string) => state.parts[id]?.data as TalkData | undefined;
    const unread = () => SENTENCES.flatMap((list, p) => list.flatMap((s, i) => (talk(String(p + 1))?.lines[i].missed ? [{ s, part: String(p + 1), i }] : [])));
    const left = () => this.money.retestMinutesLeft() * 60 - END_SECONDS + 0.01;
    const bad = () => ["1", "2"].some((id) => talk(id) && cannotPass(talk(id)!));
    // The answers are saved one by one. The window can close in the middle of the questions.
    const questions = () =>
      this.askAbout(["1", "2"].flatMap((id) => talk(id)?.lines ?? []), true, () => {
        for (const p of Object.values(state.parts)) p.good = partIsGood("E", p.data);
        this.money.save();
      });
    await questions();
    const first = unread();
    if (!bad() && (first.length || !talk("2"))) {
      await this.ask(screens.retestIntroScreen(first.filter((u) => u.part === "1").map((u) => u.i + 1), !talk("2"), this.money.retestMinutesLeft()));
      await this.ready();
    }
    let failed = false;
    while (!bad() && !this.money.state.locked) {
      const todo = unread();
      const second = !talk("2");
      // The second reading keeps its own time.
      const again = Math.floor(Math.min(READ_AGAIN_SECONDS, left() - (second ? SECOND_READING_SECONDS - END_SECONDS : 0)));
      const reading = todo.length && again >= SENTENCE_SECONDS + END_SECONDS ? "again" : second ? "second" : null;
      const seconds = reading === "again" ? again : Math.floor(Math.min(SECOND_READING_SECONDS, left()));
      if (!reading || seconds < SENTENCE_SECONDS + END_SECONDS) break;
      const why = this.money.refusal("E", seconds / 60, this.p.clock.now());
      if (why) await this.ask(screens.refusedScreen(why));
      const places = reading === "again" ? todo : SENTENCES[1].map((s, i) => ({ s, part: "2", i }));
      await this.ask(screens.retestReadyScreen(reading, places.length, seconds, todo.filter((u) => talk(u.part)!.lines[u.i].missed === "time").length, failed));
      let d: TalkData;
      try {
        d = await this.read("E", places.map((x) => x.s), seconds, places.every((x) => x.part === "2") ? VOICES.second : VOICES.first, this.newScripts(() => {}), true);
      } catch (err) {
        if (this.stopped) throw new Back();
        await this.trouble(err);
        await this.ready();
        continue;
      }
      // Nothing was read, so it says nothing about the 夥伴. The minutes count.
      failed = !this.stopped && d.connectSeconds === null;
      if (failed) continue;
      // Vans does not read a sentence two times. A second reading that stopped goes on as missing sentences.
      if (this.stopped) {
        if (reading === "second" && d.lines.every((l) => l.missed)) throw new Back();
        d = { ...d, reason: "asked" };
      }
      for (const id of new Set(places.map((x) => x.part))) {
        const old = talk(id);
        const lines = old ? [...old.lines] : [];
        places.forEach((x, n) => x.part === id && (lines[x.i] = d.lines[n]));
        const data: TalkData = old ? { ...old, lines, waits: waitsOf(lines), minutes: old.minutes + d.minutes, notes: [...old.notes, ...d.notes], reason: endedWell(d) ? old.reason : d.reason } : { ...d, lines };
        state.parts[id] = { good: partIsGood("E", data), data };
      }
      this.money.save();
      if (this.stopped) throw new Back();
      await questions();
    }
    const result = judge("E", state);
    return talk("2") || result.pass !== null || this.money.state.locked ? result : { ...result, open: "時間不夠，第二次 20 句還沒有念，不算念錯" };
  }

  /** Run one part. A setting that is missing shows up here at the latest; then Vans repairs it and the part starts again. */
  private async part(id: Exclude<ItemId, "D">, part: Part, n: number, total: number, again: boolean, clips: Map<string, Clip>, later: number): Promise<unknown> {
    const seconds = part.calls.map((c) => (again && part.againSeconds ? part.againSeconds : c.seconds));
    const all = seconds.reduce((a, b) => a + b, 0);
    for (;;) {
      const started = this.p.clock.now();
      let now = "正在接通…";
      const draw = () => {
        if (!this.stopped) this.show(screens.runningScreen(id, part.id, n, total, now, later + Math.max(0, all - (this.p.clock.now() - started) / 1000)));
      };
      const scripts = this.newScripts((words) => {
        now = words;
        if (id !== "E" && id !== "FG") draw();
      }, clips);
      // The time and the money go on while nothing else changes.
      let ticking = true;
      const tick = () =>
        this.p.clock.setTimeout(() => {
          if (!ticking) return;
          if (!this.stopped && this.screen?.id === `T-${id}-running`) draw();
          tick();
        }, 1000);
      try {
        if (id === "E" || id === "FG") return await this.talk(id, part, seconds[0], scripts);
        tick();
        draw();
        const voice = VOICES.first;
        switch (id) {
          case "JK":
            return await scripts.connect(id, seconds[0], voice);
          case "L":
            return await scripts.lost(id, seconds[0], voice, part.id as "crash");
          case "LR": {
            const d = await scripts.restart(id, seconds[0], voice, () => this.show(screens.pressRestartScreen()));
            // A network failure of some seconds looks the same from here. Only Vans knows.
            if (this.stopped || d.downSeconds === null || (await this.choose(screens.didRestartScreen())) === "yes") return d;
            return { ...d, downSeconds: null };
          }
          case "V1": {
            const d = await scripts.slides(id, seconds[0], voice);
            return { ...d, answers: await this.review(d.answers) } satisfies SlidesData;
          }
          case "V2": {
            const d = await scripts.startStop(id, [seconds[0], seconds[1]], voice);
            const [sees, remembers, blind] = await this.review([d.sees, d.remembers, d.blind]);
            return { ...d, sees, remembers, blind } satisfies StartStopData;
          }
          case "V4": {
            const d = await scripts.switchSource(id, seconds[0], voice);
            return { ...d, answers: await this.review(d.answers) } satisfies SwitchData;
          }
          case "H":
          case "V3": {
            const { mix, lecture } = this.lectures();
            const second = part.id === "2";
            const items = this.money.state.items;
            /** After one failed lecture, the 前台 gets the stricter instructions, also in the trials that follow. */
            const strict = Object.values(items.H?.parts ?? {}).some((x) => !x.good || (x.data as { strict?: boolean }).strict);
            const o = { clip: { text: "", file: second ? mix!.second : lecture! }, cues: second ? mix!.spots : [], video: id === "V3", strict };
            const d: LectureData = await scripts.lecture(id, seconds[0], voice, o, () => {
              now = "正在把講課放進通話，喇叭沒有聲音。";
              draw();
            });
            return { ...d, strict };
          }
        }
      } catch (err) {
        if (this.stopped) throw new Back();
        await this.trouble(err);
        await this.ready();
        const why = this.money.refusal(id, partMinutes(part, again), this.p.clock.now());
        if (why) await this.ask(screens.refusedScreen(why));
      } finally {
        ticking = false;
      }
    }
  }

  private newScripts(step: (words: string) => void, clips = new Map<string, Clip>()): Scripts {
    const { router, guard } = this.link!;
    return new Scripts({
      clock: this.p.clock,
      money: this.money,
      router,
      guard,
      model: this.model,
      newPage: this.p.newPage,
      speak: async (text) => clips.get(text) ?? this.p.speak(text),
      step,
      running: (c) => (this.call = c),
      stopped: () => this.stopped,
      block: (on) => (this.blocked = on),
      keep: this.p.keep,
    });
  }

  private async review(answers: AnswerResult[]): Promise<AnswerResult[]> {
    const unsure = answers.filter((a) => a.ok === null);
    if (this.stopped) return answers;
    for (const [i, a] of unsure.entries()) a.ok = (await this.choose(screens.answerReviewScreen(a, i + 1, unsure.length))) === "yes";
    return answers;
  }

  /** Trial E, and the short call for another voice: Vans speaks. */
  private async talk(id: "E" | "FG", part: Part, seconds: number, scripts: Scripts): Promise<TalkData> {
    const second = part.id === "2";
    await this.ask(screens.partReadyScreen(second ? 2 : 1, partMinutes(part)));
    const list: Sentence[] = id === "FG" ? SENTENCES[0].filter((s) => !s.rule).slice(0, 5) : SENTENCES[second ? 1 : 0];
    const d = await this.read(id, list, seconds, id === "FG" ? VOICES.third : second ? VOICES.second : VOICES.first, scripts, false);
    // Nobody can judge a voice that did not speak.
    if (!this.stopped) d.score = d.waits.length ? Number(await this.choose(screens.scoreScreen())) : null;
    return d;
  }

  /** One call in which Vans reads these sentences, and the questions after it. `later`: the caller asks them. */
  private async read(id: "E" | "FG", list: Sentence[], seconds: number, voice: string, scripts: Scripts, later: boolean): Promise<TalkData> {
    await this.microphoneWorks();
    this.leaveIfStopped();
    this.show(screens.connectingScreen());
    let latest: [Sentence, number, SayState] | null = null;
    const draw = (left: number) => {
      if (!latest || this.stopped) return;
      const [s, n, state] = latest;
      this.show(state === "wait" ? screens.listenScreen(n, list.length, left) : screens.sayScreen(s, n, list.length, left, state));
    };
    const d = await scripts.sentences(id, seconds, voice, list, (s, n, state, left) => {
      latest = [s, n, state];
      draw(left);
    });
    if (!this.stopped && !later) await this.askAbout(d.lines, false);
    return d;
  }

  /** What the program cannot decide. `late`: 「來不及念」 can be an answer. */
  private async askAbout(lines: SentenceResult[], late: boolean, answered = () => {}): Promise<void> {
    const unsure = lines.filter((l) => l.ok === null && !l.slip);
    for (const [i, l] of unsure.entries()) {
      const button = await this.choose(screens.sentenceReviewScreen(l, i + 1, unsure.length, late));
      l.ok = button === "yes";
      l.slip = button === "slip" || button === "late";
      if (button === "late") l.missed = "late";
      answered();
    }
  }

  /** Free: it only listens on this computer. */
  private async microphoneWorks(): Promise<void> {
    for (;;) {
      this.show(screens.micScreen());
      let heard = false;
      const page = this.p.newPage();
      try {
        await page.open({ microphone: true, video: false }, (e) => {
          if (e.type === "sound" && e.who === "teacher" && e.on) heard = true;
        });
        const limit = this.p.clock.now() + 20_000;
        while (!heard && !this.stopped && this.p.clock.now() < limit) await this.sleep(100);
      } catch {
        // No microphone, or another program holds it.
      } finally {
        page.close();
      }
      this.leaveIfStopped();
      if (heard) return;
      await this.ask(screens.micProblemScreen());
    }
  }
  private sleep = (ms: number) => new Promise<void>((r) => this.p.clock.setTimeout(r, ms));

  // Trial D.
  private lectures(): LectureState {
    const saved = this.money.state.items.D?.parts.lecture?.data as LectureState | undefined;
    return saved ?? { lecture: null, cues: CUES.map(() => null), mix: null, mine: false };
  }
  private keepLectures(d: LectureState): void {
    this.money.item("D").parts.lecture = { good: d.mine, data: d };
    this.money.save();
  }

  /** It goes on where it stopped. `again`: everything was good, and Vans wants to change something. */
  private async lecture(again: boolean): Promise<TrialResult> {
    const d = this.lectures();
    const { exists } = this.p.studio;
    // Somebody can delete a recording.
    if (d.lecture && !exists(d.lecture)) d.lecture = d.mix = null;
    d.cues = d.cues.map((c) => (c && exists(c) ? c : null));
    if (d.mix && !(exists(d.mix.listen) && exists(d.mix.second))) d.mix = null;
    let microphone = "";
    const mic = async () => (microphone ||= await this.pickMicrophone());
    if (again) await this.change(d, mic);
    for (;;) {
      if (!d.lecture) {
        let way = await this.ask(screens.dIntroScreen());
        while (!d.lecture) {
          const got = way === "file" ? await this.chosenFile() : await this.recordLecture(await mic());
          if (got === null) way = await this.ask(screens.dIntroScreen());
          else if ("bad" in got) way = await this.ask(screens.dLectureBadScreen(got.bad));
          else d.lecture = got.file;
        }
        d.mix = null;
        this.keepLectures(d);
      }
      const missing = () => d.cues.findIndex((c) => !c);
      if (missing() >= 0) {
        await this.ask(screens.dCuesScreen(missing()));
        await mic();
        for (let i = missing(); i >= 0; i = missing()) {
          d.cues[i] = await this.recordCue(i + 1, await mic(), false);
          d.mix = null;
          this.keepLectures(d);
        }
      }
      if (!d.mix) {
        this.show(screens.dWorkingScreen("mix"));
        await this.sleep(300); // The window draws before the computer is busy.
        const mixed = await this.p.studio.mix(d.lecture, d.cues.map((file, i) => ({ text: CUES[i], file: file! })));
        if (typeof mixed === "string") {
          await this.change(d, mic, (await this.ask(screens.dMixBadScreen(mixed))) as "lecture" | "cue");
          continue;
        }
        d.mix = mixed;
        d.mine = false;
        this.keepLectures(d);
      }
      if (await this.onlyMyVoice(d.mix)) break;
      await this.change(d, mic);
    }
    d.mine = true;
    this.keepLectures(d);
    return { item: "D", title: "兩段講課錄音", pass: true, lines: ["第一段：10 分鐘講課", `第二段：同一段講課，放進 ${CUES.length} 句對夥伴說的話`, d.mix!.note, "Vans 從頭聽過，只有自己的聲音", ...d.mix!.spots.map((q) => `${Math.floor(q.start / 60)} 分 ${Math.floor(q.start % 60)} 秒：${q.text}`)] };
  }

  private async change(d: LectureState, mic: () => Promise<string>, what?: "lecture" | "cue"): Promise<void> {
    what ??= (await this.ask(screens.dRedoScreen())) as "lecture" | "cue";
    if (what === "lecture") d.lecture = null;
    else {
      const i = Number((await this.ask(screens.dWhichCueScreen())).slice(4));
      d.cues[i] = await this.recordCue(i + 1, await mic(), true);
    }
    d.mix = null;
    d.mine = false;
    this.money.item("D").pass = null;
    this.money.item("D").tried = false;
    this.keepLectures(d);
  }

  private async pickMicrophone(): Promise<string> {
    for (;;) {
      const names = await this.p.studio.microphones();
      const button = await this.ask(screens.dMicScreen(names));
      if (button === "again") continue;
      const name = names[Number(button.slice(4))];
      for (;;) {
        const { file } = await this.recording(name, "test", MIC_TEST_SECONDS, (s) => this.show(screens.dTestScreen(s, MIC_TEST_SECONDS)));
        if (this.p.studio.hasVoice(file)) return name;
        if ((await this.ask(screens.dQuietScreen())) === "mic") break;
      }
    }
  }

  /** Record one file. 「停止」 ends it and goes back. */
  private async recording(microphone: string, name: string, seconds: number, seen: (s: number) => void): Promise<{ file: string }> {
    let began = false;
    const r = this.p.studio.record(microphone, name, seconds, (s) => {
      began = true;
      if (!this.stopped) seen(s);
    });
    this.onStop = r.stop;
    // A microphone that another program holds can stay silent for ever.
    const late = this.p.clock.setTimeout(() => began || r.stop(), RECORD_START_MS);
    try {
      await r.done;
    } finally {
      this.p.clock.clearTimeout(late);
      this.onStop = null;
    }
    this.leaveIfStopped();
    return { file: r.file };
  }

  private async recordLecture(microphone: string): Promise<{ file: string } | { bad: string }> {
    await this.ask(screens.dReadyScreen());
    this.show(screens.dRecordingScreen(0, LECTURE_SECONDS));
    const { file } = await this.recording(microphone, "lecture", LECTURE_SECONDS, (s) => this.show(screens.dRecordingScreen(s, LECTURE_SECONDS)));
    const bad = await this.p.studio.lectureProblem(file);
    return bad ? { bad } : { file };
  }
  private async chosenFile(): Promise<{ file: string } | { bad: string } | null> {
    const from = await this.p.studio.choose();
    if (!from) return null;
    this.show(screens.dWorkingScreen("file"));
    try {
      const file = await this.p.studio.convert(from);
      const bad = await this.p.studio.lectureProblem(file);
      return bad ? { bad } : { file };
    } catch (err) {
      return { bad: quote((err as Error).message) };
    }
  }

  private async recordCue(n: number, microphone: string, only: boolean): Promise<string> {
    for (;;) {
      this.show(screens.dWaitScreen(n));
      // The microphone needs a moment. The screen says 「現在念」 only when the recording runs.
      const { file } = await this.recording(microphone, `cue-${n}`, CUE_SECONDS, (s) => this.show(screens.dSayScreen(n, s, CUE_SECONDS)));
      const good = this.p.studio.hasVoice(file);
      if ((await this.ask(screens.dHeardScreen(n, good, only))) === "next") return file;
    }
  }

  /** Vans hears the whole second lecture, and it has all of the first one. false: record something again. */
  private async onlyMyVoice(mix: Mix): Promise<boolean> {
    let button = await this.ask(screens.dListenScreen(mix.listenSeconds));
    for (;;) {
      const heard = await this.listen(mix, button === "fast" ? 1.5 : 1);
      if (!heard) return false;
      button = await this.ask(screens.dDecideScreen());
      if (button !== "play") return button === "mine";
    }
  }
  /** true: it played to the end. */
  private async listen(mix: Mix, rate: number): Promise<boolean> {
    let seconds = 0;
    let paused = false;
    let over: "end" | "bad" | "back" | null = null;
    const draw = () => {
      if (!over) this.show(screens.dPlayingScreen(seconds, mix.listenSeconds, rate, paused));
    };
    const player = this.p.studio.play(mix.listen, rate, (s) => {
      seconds = s;
      draw();
    });
    const clicks = (async () => {
      while (!over) {
        const button = await new Promise<string>((resolve) => {
          this.answer = resolve;
          draw();
        });
        if (button === "pause") player.pause((paused = !paused));
        else over ??= button as "bad" | "back";
      }
    })();
    try {
      await Promise.race([player.done.then(() => (over ??= "end")), clicks]);
    } finally {
      player.stop();
      this.answer = null;
    }
    if ((over as string | null) === "back") throw new Back();
    return (over as string | null) === "end";
  }
}
