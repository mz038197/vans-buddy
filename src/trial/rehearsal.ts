// The whole trial with a fake PowerPoint, Chrome, earphone and Vans. The tests and the screenshots use it.
// It opens no window and touches no desktop. The data is made up.
import type { PromptResult } from "./acp-pair";
import { TrialFlow, type Desk, type FlowPorts } from "./flow";
import { WAIT_MS } from "./earphone-presses";
import { METHODS, OTHER_PLAN, PAGE_PLAN, STAGE_TEXT, type Method, type PageTurnEvent, type SkipReason, type Stage } from "./page-turns";
import type { TrialResult } from "./result";
import type { Screen } from "./screens";

export interface Rehearsal {
  /** What Vans clicks on a screen. undefined: the blue button. */
  click?: (screen: Screen, times: number) => string | undefined;
  /** The checks, one after the other. The last one repeats. */
  desks?: (Partial<Desk> | Error)[];
  buddyKey?: boolean[];
  pages?: (seen: (e: PageTurnEvent) => void) => void;
  /** What arrives in the box instead of the right text. */
  typed?: Partial<Record<Stage, string>>;
  /** What the Chrome check gives, one after the other. The last one repeats. */
  probes?: (Partial<PromptResult> | Error)[];
  /** false: the two sessions do nothing in a round. */
  chromeWorks?: boolean;
  /** false: the result cannot be saved. */
  saved?: boolean;
  /** What the earphone reports for a request. */
  press?: (want: "single" | "double", request: number) => ("single" | "double")[];
}

const READY: Desk = { powerPointOpen: false, chromeOpen: true, playing: [], output: "耳機 (AirPods Pro)", microphone: [] };
/** Short waits end at once. Only the wait for a press that never comes takes real time. */
const clock: FlowPorts["clock"] = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    if (ms >= WAIT_MS) return { late: setTimeout(fn, 40) };
    return { soon: setImmediate(fn) };
  },
  clearTimeout: (h) => {
    const { late, soon } = h as { late?: NodeJS.Timeout; soon?: NodeJS.Immediate };
    clearTimeout(late);
    if (soon) clearImmediate(soon);
  },
};

/** A slide show on two displays. Only the ways in `works` turn a page. */
export function pagesWith(works: Method[], seen: (e: PageTurnEvent) => void, skip?: SkipReason): void {
  seen({ event: "show-open" });
  seen({ event: "stage", name: "compare" });
  for (const method of Object.keys(METHODS) as Method[]) {
    const to = works.includes(method) ? 3 : 2;
    seen({ event: "try", method, key: "N", from: 2, to, target: "made-up", error: "", stolen: "" });
    seen({ event: "try", method, key: "P", from: to, to: 2, target: "made-up", error: "", stolen: "" });
  }
  seen({ event: "stage-end", name: "compare" });
  seen({ event: "chosen", method: works[0] ?? "" });
  if (!works.length) return seen({ event: "stopped", reason: "no-method" });
  const play = (stage: "full" | "other", plan: string) => {
    seen({ event: "stage", name: stage });
    let page = 2;
    [...plan].forEach((key, i) => seen({ event: "turn", stage, n: i + 1, key, from: page, to: (page += key === "N" ? 1 : -1) }));
    seen({ event: "stage-end", name: stage });
  };
  play("full", PAGE_PLAN);
  if (skip) seen({ event: "other-skipped", reason: skip });
  else {
    seen({ event: "show-open" });
    play("other", OTHER_PLAN);
  }
  seen({ event: "done" });
}
/** A good slide show: all pages turn. */
export const goodPages = (seen: (e: PageTurnEvent) => void) => pagesWith(["com"], seen);

export async function rehearse(r: Rehearsal): Promise<{ screens: Screen[]; results: TrialResult[]; calls: string[] }> {
  const shown: Screen[] = [];
  const results: TrialResult[] = [];
  const calls: string[] = [];
  const times = new Map<string, number>();
  const next = <T>(list: T[]) => (list.length > 1 ? list.shift()! : list[0]);
  const desks = [...(r.desks ?? [{}])];
  const buddyKey = [...(r.buddyKey ?? [false])];
  const probes = [...(r.probes ?? [{ chromeAnswers: 1 }])];
  let pressed: ((p: "single" | "double") => void) | null = null;
  let requests = 0;

  const ports: FlowPorts = {
    clock,
    show: (screen) => {
      shown.push(screen);
      const n = (times.get(screen.id) ?? 0) + 1;
      times.set(screen.id, n);
      const want = /^C-press-(single|double)$/.exec(screen.id)?.[1] as "single" | "double" | undefined;
      setImmediate(() => {
        const button = r.click?.(screen, n) ?? screen.buttons.find((b) => b.enter)?.id;
        if (button) flow.press(screen.id, button);
        if (want) for (const p of r.press?.(want, ++requests) ?? [want]) pressed?.(p);
      });
    },
    desk: async () => {
      const desk = next(desks);
      if (desk instanceof Error) throw desk;
      return { ...READY, ...desk };
    },
    buddyEarphoneKey: () => next(buddyKey),
    startPages: (seen) => {
      const events: PageTurnEvent[] = [];
      let end = (_: PageTurnEvent[]) => {};
      const done = new Promise<PageTurnEvent[]>((resolve) => (end = resolve));
      const take = (e: PageTurnEvent) => {
        events.push(e);
        seen(e);
        if (e.event === "done" || e.event === "stopped") end(events);
      };
      setImmediate(() => (r.pages ?? goodPages)(take));
      return { done, go: () => {}, stop: () => take({ event: "stopped", reason: "teacher" }) };
    },
    takeForeground: () => calls.push("foreground"),
    takeTyped: async (stage) => ({ text: r.typed?.[stage] ?? STAGE_TEXT[stage], compositions: [] }),
    newSessions: () => {
      calls.push("sessions open");
      let ids = 0;
      return {
        start: async () => {},
        newSession: async () => `s${++ids}`,
        cancel: () => {},
        close: () => void calls.push("sessions closed"),
        prompt: async (id, text) => {
          const answer: PromptResult = { reply: "OK", disconnects: [], toolErrors: [], chromeAnswers: 1 };
          const url = /http:\S+/.exec(text)?.[0];
          if (!url) {
            const probe = next(probes);
            if (probe instanceof Error) throw probe;
            return { ...answer, ...probe };
          }
          if (r.chromeWorks === false) return answer;
          const post = (action: string, data: Record<string, string>) =>
            fetch(`${url}/${action}`, { method: "POST", body: new URLSearchParams({ tab: id, ...data }) }).then((x) => x.text());
          await post("open", {});
          return { ...answer, reply: await post("submit", { word: /輸入 (\S+) /.exec(text)![1] }) };
        },
      };
    },
    startEarphone: (h) => {
      pressed = h.pressed;
      calls.push("earphone on");
      return { stop: () => void calls.push("earphone off") };
    },
    save: (result) => (results.push(result), r.saved ?? true),
  };
  const flow = new TrialFlow(ports);
  await flow.run();
  return { screens: shown, results, calls };
}

/** Do one item, then close the window. `click` can change single answers. */
export const only = (item: "A" | "B" | "C", r: Rehearsal = {}): Rehearsal => ({
  ...r,
  click: (s, n) => r.click?.(s, n) ?? (s.id === "menu" ? (n === 1 ? item : "quit") : /^[ABC]-(good|bad)$/.test(s.id) ? "back" : undefined),
});

/** Runs that together show every screen at least once. */
export const EVERY_SCREEN: Rehearsal[] = [
  // All three items, one after the other, all good.
  { click: (s) => (s.id === "menu" && s.buttons.at(-1)!.enter ? "quit" : undefined) },
  only("A", { desks: [{ powerPointOpen: true }, {}], pages: (seen) => (seen({ event: "show-open" }), seen({ event: "focus-needed" }), seen({ event: "stopped", reason: "no-focus" })) }),
  only("A", { pages: (seen) => (seen({ event: "show-open" }), seen({ event: "stage", name: "full" })), click: (s) => (s.id === "A-running" ? "stop" : undefined) }),
  only("B", {
    desks: [{ chromeOpen: false }, {}],
    probes: [{ chromeAnswers: 0 }, { disconnects: ["none has been selected for this session"] }, new Error("Authentication required"), new Error("too slow"), {}],
    chromeWorks: false,
  }),
  only("A", { typed: { full: "第0行" } }),
  only("A", { pages: (seen) => pagesWith([], seen) }),
  only("A", { pages: (seen) => pagesWith(["com"], seen, "time") }),
  only("A", { saved: false }),
  only("B", { saved: false, chromeWorks: false }),
  only("A", { desks: [new Error("made-up failure")] }),
  only("B", { click: (s) => (s.id === "B-running" ? "stop" : undefined) }),
  only("C", {
    buddyKey: [true, false],
    desks: [{}, { playing: ["Chrome（例如 YouTube）"] }, { microphone: ["Teams"] }, { output: "喇叭 (範例音效卡)" }, {}],
    press: (want, n) => (n % 5 === 0 ? (n % 2 ? [] : ["single", "single"]) : [want]),
  }),
];
