// Trial C: 20 single presses and 20 double presses of the 耳機鍵. It uses the 耳機鍵來源 of the 夥伴
// (src/main/earphone-key.ts) in its own process. Only one program can get the presses, so the teacher
// turns the 耳機鍵 off in the 夥伴 first.
import type { Clock } from "../core/ports";
import type { TrialResult } from "./result";

export type Press = "single" | "double";
/** One try: what the teacher was asked to press, and what Windows reported. `voided`: the teacher pressed wrong. */
export interface PressTry { want: Press; got: Press[]; voided: boolean }

export const PRESSES_EACH = 20;
export const PASS_AT_LEAST = 19;
/** A try with no press ends after this time. */
export const WAIT_MS = 8000;
/** After the first report, wait for more. A double press can arrive as two single presses. */
export const SETTLE_MS = 1500;

const NAMES: Record<Press, string> = { single: "按一下", double: "按兩下" };
const correct = (t: PressTry) => t.got.length === 1 && t.got[0] === t.want;

export interface PressPorts {
  clock: Clock;
  show(text: string): void;
  /** After a wrong try: true when the teacher pressed wrong, so the try does not count. */
  teacherSlipped(): Promise<boolean>;
}

export class PressTrial {
  private got: Press[] = [];
  private onPress: (() => void) | null = null;
  private endTry: (() => void) | null = null;
  private stopped = false;
  readonly tries: PressTry[] = [];

  constructor(private readonly ports: PressPorts) {}

  /** The 耳機鍵來源 reports a press. A press between two tries is not for any try. */
  pressed(press: Press): void {
    if (!this.onPress) return;
    this.got.push(press);
    this.onPress();
  }

  /** Stop in the middle. run() then resolves with the finished tries. */
  stop(): void {
    this.stopped = true;
    this.endTry?.();
  }

  async run(): Promise<PressTry[]> {
    for (const want of ["single", "double"] as const) {
      for (let n = 1; n <= PRESSES_EACH; ) {
        if (this.stopped) return this.tries;
        this.ports.show(`第 ${n}/${PRESSES_EACH} 次：請${NAMES[want]}`);
        const t: PressTry = { want, got: await this.collect(), voided: false };
        if (this.stopped) return this.tries;
        this.tries.push(t);
        if (correct(t)) this.ports.show("  收到，正確");
        else {
          this.ports.show(`  不對：收到 ${describe(t.got)}`);
          t.voided = await this.ports.teacherSlipped();
        }
        if (!t.voided) n++;
      }
    }
    return this.tries;
  }

  private collect(): Promise<Press[]> {
    this.got = [];
    const { clock } = this.ports;
    return new Promise((resolve) => {
      const end = () => {
        clock.clearTimeout(timer);
        this.onPress = null;
        this.endTry = null;
        resolve(this.got);
      };
      let timer = clock.setTimeout(end, WAIT_MS);
      this.endTry = end;
      this.onPress = () => {
        clock.clearTimeout(timer);
        timer = clock.setTimeout(end, SETTLE_MS);
      };
    });
  }
}

const describe = (got: Press[]) => (got.length ? got.map((g) => NAMES[g]).join("、") : "沒有收到");

export function judgePresses(tries: PressTry[]): TrialResult {
  const counted = tries.filter((t) => !t.voided);
  const of = (want: Press) => counted.filter((t) => t.want === want);
  const right = (want: Press) => of(want).filter(correct).length;
  const finished = of("single").length === PRESSES_EACH && of("double").length === PRESSES_EACH;
  const voided = tries.length - counted.length;
  return {
    item: "C",
    title: "AirPods 按一下和按兩下各 20 次",
    pass: finished ? right("single") >= PASS_AT_LEAST && right("double") >= PASS_AT_LEAST : null,
    ...(finished ? {} : { open: "沒有做完" }),
    lines: [
      ...(["single", "double"] as const).flatMap((want) => [
        `${NAMES[want]}：${right(want)}/${of(want).length} 次正確`,
        ...of(want).flatMap((t, i) => (correct(t) ? [] : [`${NAMES[want]}第 ${i + 1} 次錯：${describe(t.got)}`])),
      ]),
      `Vans 說自己按錯、不計算的：${voided} 次`,
    ],
  };
}
