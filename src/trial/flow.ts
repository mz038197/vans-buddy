// What happens after each click in the trial window. It knows no window, no PowerPoint, no Chrome and no earphone:
// src/trial/app.ts gives the real ones, and the tests and the screenshots give fakes.
import type { Clock } from "../core/ports";
import { findChromeProblem, judgeChromeRounds, ROUNDS, runChromeRounds, TestSite, type ChromeProblem, type SessionsPort } from "./chrome-sessions";
import { judgePresses, PressTrial, type Press } from "./earphone-presses";
import { judgePageTurns, OTHER_PLAN, PAGE_PLAN, TURN_SECONDS, type PageTurnEvent, type Stage } from "./page-turns";
import { quote, type TrialResult } from "./result";
import * as screens from "./screens";
import { ITEMS, type Item, type Screen, type Status } from "./screens";

/** What the computer looks like now. Read only. */
export interface Desk {
  powerPointOpen: boolean;
  chromeOpen: boolean;
  /** Programs that play sound and take the earphone key. null: Windows did not say. */
  playing: string[] | null;
  /** The name of the default sound output. */
  output: string;
  /** Programs that use the microphone now. null: Windows did not say. */
  microphone: string[] | null;
}

export interface FlowPorts {
  show(screen: Screen): void;
  clock: Clock;
  desk(): Promise<Desk>;
  /** The 耳機鍵 setting of the 夥伴. Read only. */
  buddyEarphoneKey(): boolean;
  /**
   * Start the slide show. `go`: the trial window is ready for the next stage. `done` resolves when PowerPoint is closed
   * again. `kill` is for a helper that hangs in a call to PowerPoint: it closes nothing.
   */
  startPages(seen: (e: PageTurnEvent) => void): { done: Promise<PageTurnEvent[]>; go(): void; stop(): void; kill(): void };
  /** Bring the trial window to the front. `at`: a point of the slide show, in screen pixels. The window moves to that display. */
  takeForeground(at: { x: number; y: number }): void;
  /** What arrived in the typing box in this stage. It empties the box. */
  takeTyped(stage: Stage): Promise<string>;
  newSessions(): SessionsPort & { start(): Promise<void>; close(): void };
  startEarphone(handlers: { pressed(p: Press): void; lost(): void }): EarphoneSource;
  /** What each item gave the last time, also before this start of the program. */
  last(): Partial<Record<Item, Status>>;
  /** Phase 2 and trial D (live/live-flow.ts). It shows its own screens until Vans goes back to the menu. */
  live: { run(): Promise<void>; press(screenId: string, button: string, text?: string): void };
  /** false: the result could not be saved. */
  save(result: TrialResult): boolean;
}

/** The source of the presses. `ready` resolves to null, or to the reason why no press can arrive. */
export interface EarphoneSource { ready: Promise<string | null>; stop(): void; /** What the result must say about it. */ notes(): string[] }

/**
 * Trial A ends within 2 minutes. The helper stops at 80 seconds (-LimitSeconds) and then needs up to 15 seconds to close
 * PowerPoint. This limit is later, so it is only for a helper that hangs.
 */
const PAGES_LIMIT_MS = 110_000;
const EARPHONE_START_MS = 20_000;
const COUNTDOWN_SECONDS = 5;
/** How long 「收到了」 stays before the next press. */
const RECEIVED_MS = 900;

/** Vans went back to the menu or stopped before the item began. There is no result to save. */
class LeftEarly extends Error {}

export class TrialFlow {
  private readonly status: Record<Item, Status> = { A: "todo", B: "todo", C: "todo" };
  private screen: Screen | null = null;
  private answer: ((button: string) => void) | null = null;
  private onStop: (() => void) | null = null;
  private stopped = false;
  private buddyKeyWasOn = false;

  /** Phase 2 has the window now. */
  private live = false;

  constructor(private readonly ports: FlowPorts) {
    Object.assign(this.status, ports.last());
  }

  /** Runs until Vans closes the window from the menu. */
  async run(): Promise<void> {
    let item: Item | null = null;
    for (;;) {
      if (!item) {
        const chosen = await this.choose(screens.menuScreen(this.status));
        if (chosen === "quit") return;
        if (chosen === "T") {
          this.live = true;
          await this.ports.live.run();
          this.live = false;
          continue;
        }
        item = chosen as Item;
      }
      item = await this.play(item);
    }
  }

  /** A click or a key in the window. A click on a screen that is gone does nothing. */
  press(screenId: string, button: string, text?: string): void {
    if (this.live) return this.ports.live.press(screenId, button, text);
    if (screenId !== this.screen?.id || !this.screen.buttons.some((b) => b.id === button)) return;
    if (button === "stop") this.stop();
    const answer = this.answer;
    this.answer = null;
    answer?.(button);
  }

  /** Stop the running item, for example when the window closes. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.onStop?.();
  }

  /** Play one item. Returns the item that Vans wants next, or null for the menu. */
  private async play(item: Item): Promise<Item | null> {
    this.stopped = false;
    this.onStop = null;
    if ((await this.choose(screens.introScreen(item))) === "back") return null;
    let result: TrialResult;
    try {
      result = await { A: () => this.pages(), B: () => this.chrome(), C: () => this.earphone() }[item]();
    } catch (err) {
      if (err instanceof LeftEarly) return null;
      result = { item, title: "程式出錯", pass: null, open: "程式出錯了，不是你的錯", lines: [quote((err as Error).message)] };
    } finally {
      this.onStop = null;
    }
    if (this.stopped) result = { ...result, pass: null, open: "你按了停止", why: undefined };
    const saved = this.ports.save(result);
    this.status[item] = result.pass ? "good" : "bad";
    const next = ITEMS.find((i) => i !== item && this.status[i] !== "good") ?? null;
    switch (await this.choose(screens.endScreen(item, result, next, { saved, buddyKeyWasOn: item === "C" && this.buddyKeyWasOn }))) {
      case "redo":
        return item;
      case "next":
        return next;
      default:
        return null;
    }
  }

  private show(screen: Screen): void {
    this.screen = screen;
    this.ports.show(screen);
  }

  private choose(screen: Screen): Promise<string> {
    return new Promise((resolve) => {
      this.answer = resolve;
      this.show(screen);
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.ports.clock.setTimeout(resolve, ms));
  }

  /** Show what Vans must do, and come back when it is done. 「回到選單」 leaves the item. */
  private async ask(screen: Screen): Promise<string> {
    const button = await this.choose(screen);
    if (button === "back") throw new LeftEarly();
    return button;
  }

  private leaveIfStopped(): void {
    if (this.stopped) throw new LeftEarly();
  }

  private async countdown(what: Item | "C-double"): Promise<void> {
    for (let s = COUNTDOWN_SECONDS; s > 0 && !this.stopped; s--) {
      this.show(screens.countdownScreen(what, s));
      await this.sleep(1000);
    }
  }

  private async pages(): Promise<TrialResult> {
    for (;;) {
      this.show(screens.checkingScreen("A"));
      const { powerPointOpen } = await this.ports.desk();
      this.leaveIfStopped();
      if (!powerPointOpen) break;
      await this.ask(screens.powerPointOpenScreen());
    }
    const limit = this.ports.clock.now() + PAGES_LIMIT_MS;
    await this.countdown("A");
    this.leaveIfStopped();
    this.show(screens.openingSlidesScreen());
    const turning = (n: number) => this.show(screens.turningScreen(n, PAGE_PLAN.length, Math.ceil((PAGE_PLAN.length - n) * TURN_SECONDS) + 12));
    const onOther = (n: number) => this.show(screens.otherDisplayScreen(n, OTHER_PLAN.length));
    const typed: Partial<Record<Stage, string>> = {};
    const reads: Promise<void>[] = [];
    const read = (stage: Stage) =>
      reads.push(
        this.ports.takeTyped(stage).then(
          (text) => void (typed[stage] = text),
          () => {}, // The window is closed.
        ),
      );
    /** The stage that runs now. Its text must be in the result also when the trial stops. */
    let running: Stage | null = null;
    const run = this.ports.startPages((e) => {
      if ((e.event === "stopped" || e.event === "other-skipped") && running) {
        read(running);
        running = null;
      }
      if (this.stopped) return;
      if (e.event === "show-open") this.ports.takeForeground({ x: e.x, y: e.y });
      if (e.event === "focus-needed") this.show(screens.clickHereScreen());
      if (e.event === "stage") {
        (e.name === "full" ? turning : onOther)(0);
        running = e.name;
        run.go();
      }
      if (e.event === "turn") (e.stage === "full" ? turning : onOther)(e.n);
      if (e.event === "stage-end") {
        running = null;
        read(e.name);
        void reads.at(-1)!.then(() => run.go());
      }
      if (e.event === "stage-end" && e.name === "full") this.show(screens.changingDisplayScreen());
      if (e.event === "other-skipped" || (e.event === "stage-end" && e.name === "other")) this.show(screens.closingSlidesScreen());
    });
    this.onStop = () => {
      this.show(screens.stoppingScreen("A"));
      run.stop();
    };
    let hangs = false;
    const guard = this.ports.clock.setTimeout(() => {
      hangs = true;
      run.kill();
    }, limit - this.ports.clock.now());
    const events = await run.done;
    this.ports.clock.clearTimeout(guard);
    if (hangs) events.push({ event: "stopped", reason: "stuck", detail: "" });
    await Promise.all(reads);
    return judgePageTurns(events, typed);
  }

  private async chrome(): Promise<TrialResult> {
    const sessions = await this.readyChrome();
    const site = new TestSite();
    try {
      await this.countdown("B");
      this.leaveIfStopped();
      await site.start();
      this.onStop = () => {
        this.show(screens.stoppingScreen("B"));
        sessions.close();
      };
      const runs = await runChromeRounds(sessions, site, (round) => this.show(screens.roundScreen(round, ROUNDS)), () => this.stopped);
      return judgeChromeRounds(runs, site.events);
    } finally {
      sessions.close();
      site.close();
    }
  }

  /** Check Chrome and the extension until they work. Each check uses a new Claude Code, so a repair counts. */
  private async readyChrome() {
    for (;;) {
      this.show(screens.checkingScreen("B"));
      let problem: ChromeProblem | null = "chrome-closed";
      if ((await this.ports.desk()).chromeOpen) {
        this.leaveIfStopped();
        const sessions = this.ports.newSessions();
        this.onStop = () => sessions.close();
        problem = await findChromeProblem(sessions);
        this.onStop = null;
        if (!problem && !this.stopped) return sessions;
        sessions.close();
      }
      this.leaveIfStopped();
      await this.ask(screens.chromeProblemScreen(problem!));
    }
  }

  private async earphone(): Promise<TrialResult> {
    const unknown = await this.readyEarphone();
    this.show(screens.startingEarphoneScreen());
    let lost = false;
    const trial = new PressTrial({
      clock: this.ports.clock,
      ask: async (want, n, first) => {
        if (first) await this.countdown(want === "single" ? "C" : "C-double");
        if (!this.stopped) this.show(screens.pressScreen(want, n));
      },
      heard: (want, n) => this.show(screens.pressHeardScreen(want, n)),
      received: async (want, n) => {
        this.show(screens.pressGoodScreen(want, n));
        await this.sleep(RECEIVED_MS);
      },
      teacherSlipped: async (want, got) => (await this.choose(screens.pressWrongScreen(want, got))) === "slipped",
    });
    const source = this.ports.startEarphone({
      pressed: (p) => trial.pressed(p),
      lost: () => {
        lost = true;
        trial.stop();
      },
    });
    let late: unknown;
    try {
      // A press before the source is ready is lost. Then the result would blame the earphone.
      const problem = await Promise.race([
        source.ready,
        new Promise<string>((resolve) => (late = this.ports.clock.setTimeout(() => resolve("接收耳機按鍵的程式一直沒有準備好"), EARPHONE_START_MS))),
        new Promise<string>((resolve) => (this.onStop = () => resolve("你按了停止"))),
      ]);
      const notes = () => [...unknown, ...source.notes()];
      if (problem) return { ...judgePresses([]), open: problem, lines: [problem, ...notes()] };
      this.onStop = () => trial.stop();
      const result = judgePresses(await trial.run());
      const all = { ...result, lines: [...result.lines, ...notes()] };
      return lost && result.pass === null ? { ...all, open: "接收耳機按鍵的程式停了，不是你的錯" } : all;
    } finally {
      this.ports.clock.clearTimeout(late);
      source.stop();
    }
  }

  /** Returns what the checks could not find out, for the result. */
  private async readyEarphone(): Promise<string[]> {
    let confirmedOutput = "";
    /** Checks that Vans overruled: a check can be wrong, and then there must be a way on. */
    const skipped = new Set<string>();
    const ask = async (screen: Screen) => {
      const button = await this.ask(screen);
      if (button === "skip") skipped.add(screen.id);
      return button;
    };
    const open = (screen: Screen) => !skipped.has(screen.id);
    let desk: Desk;
    for (;;) {
      this.show(screens.checkingScreen("C"));
      desk = await this.ports.desk();
      this.leaveIfStopped();
      const todo = [
        ...(this.ports.buddyEarphoneKey() ? [screens.buddyKeyScreen()] : []),
        ...(desk.playing === null || desk.playing.length ? [screens.playingScreen(desk.playing)] : []),
        ...(desk.microphone === null || desk.microphone.length ? [screens.microphoneScreen(desk.microphone)] : []),
      ].find(open);
      if (todo) {
        if ((await ask(todo)) === "again" && todo.id === "C-buddy-key") this.buddyKeyWasOn = true;
      } else if (!/airpods/i.test(desk.output) && (!desk.output || desk.output !== confirmedOutput)) {
        if ((await ask(screens.outputScreen(desk.output))) === "mine") {
          if (!desk.output) break;
          confirmedOutput = desk.output;
        }
      } else break;
    }
    await this.ask(screens.wearScreen());
    return [
      ...(desk.playing ? [] : ["開始前查不到有沒有別的聲音在播"]),
      ...(desk.microphone ? [] : ["開始前查不到有沒有程式在用麥克風"]),
      ...(desk.output ? [] : ["開始前查不到聲音從哪裡出來"]),
    ];
  }
}
