// The slide show of PowerPoint: a long-lived PowerShell helper (helpers/slides.ps1) gives the running PowerPoint its own
// commands (COM), so the foreground window does not change. It never starts and never closes PowerPoint.
//
// Line protocol (one line each, ASCII):
//   to the helper:   "next" | "previous"
//   from the helper: "READY"          it reads commands now
//                    then one answer for each command, in order:
//                    "DONE"           PowerPoint did the step
//                    "NO-SHOW"        no slide show runs, so nothing happened
//                    "ERROR <code>"   PowerPoint gave an error
//
// The helper exits when its stdin closes.
import type { Clock, PageTurn, Slides } from "../core/ports";
import { Helper, type HelperProcess } from "./helper-process";

/** PowerPoint can wait for the teacher, for example in a dialog. */
const ANSWER_LIMIT_MS = 5000;

interface Waiting { to: PageTurn; timer: unknown; done(turned: boolean): void; failed(reason: Error): void }

export class PowerPointSlides implements Slides {
  private readonly helper: Helper;
  private ready = false;
  /** The steps without an answer, oldest first. */
  private waiting: Waiting[] = [];

  constructor(launch: () => HelperProcess, private readonly clock: Clock) {
    this.helper = new Helper(launch, {
      line: (line) => this.onLine(line),
      exited: (code, error) => this.fail(`the slides helper ended (${error?.message ?? code})`),
    });
  }

  /** Start the helper before the first step, because its start takes about a second. */
  start(): void {
    this.helper.start();
  }
  stop(): void {
    this.helper.stop();
    this.fail("the slides helper stopped");
  }

  turn(to: PageTurn): Promise<boolean> {
    return new Promise((done, failed) => {
      const timer = this.clock.setTimeout(() => this.tooSlow(), ANSWER_LIMIT_MS);
      this.waiting.push({ to, timer, done, failed });
      this.helper.start(); // It can be gone after an error.
      if (this.ready) this.helper.send(to);
    });
  }

  /** End the helper, so that it cannot turn the slide later, when nobody expects it. */
  private tooSlow() {
    this.helper.stop();
    this.fail(`no answer from PowerPoint in ${ANSWER_LIMIT_MS / 1000} seconds`);
  }

  private fail(reason: string) {
    this.ready = false;
    const { waiting } = this;
    this.waiting = [];
    for (const { timer, failed } of waiting) {
      this.clock.clearTimeout(timer);
      failed(new Error(reason));
    }
  }

  private onLine(line: string) {
    if (line === "READY") {
      this.ready = true;
      for (const { to } of this.waiting) this.helper.send(to);
      return;
    }
    const error = /^ERROR (.*)$/.exec(line)?.[1];
    if (line !== "DONE" && line !== "NO-SHOW" && error === undefined) return;
    const one = this.waiting.shift();
    if (!one) return;
    this.clock.clearTimeout(one.timer);
    if (error !== undefined) one.failed(new Error(`PowerPoint error ${error}`));
    else one.done(line === "DONE");
  }
}
