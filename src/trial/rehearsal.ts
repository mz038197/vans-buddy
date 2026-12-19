// The whole trial with a fake PowerPoint, Chrome, earphone and Vans. The tests and the screenshots use it.
// It opens no window and touches no desktop. The data is made up.
import type { PromptResult } from "./acp-pair";
import { TrialFlow, type Desk, type FlowPorts } from "./flow";
import { WAIT_MS } from "./earphone-presses";
import { PAGE_PLAN, TYPING_TEXT, type PageTurnEvent } from "./page-turns";
import type { TrialResult } from "./result";
import type { Screen } from "./screens";

export interface Rehearsal {
  /** What Vans clicks on a screen. undefined: the blue button. */
  click?: (screen: Screen, times: number) => string | undefined;
  /** The checks, one after the other. The last one repeats. */
  desks?: (Partial<Desk> | Error)[];
  buddyKey?: boolean[];
  pages?: (seen: (e: PageTurnEvent) => void) => void;
  typed?: string;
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

/** A good slide show: all pages turn. */
export function goodPages(seen: (e: PageTurnEvent) => void): void {
  seen({ event: "show-open" });
  seen({ event: "ready" });
  let page = 2;
  [...PAGE_PLAN].forEach((key, i) => seen({ event: "turn", n: i + 1, key, from: page, to: (page += key === "N" ? 1 : -1) }));
  seen({ event: "typing-done" });
  seen({ event: "done" });
}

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
      return { done, stop: () => take({ event: "stopped", reason: "teacher" }) };
    },
    takeForeground: () => calls.push("foreground"),
    typed: async () => r.typed ?? TYPING_TEXT,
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
  only("A", { pages: (seen) => (seen({ event: "show-open" }), seen({ event: "ready" })), click: (s) => (s.id === "A-running" ? "stop" : undefined) }),
  only("B", {
    desks: [{ chromeOpen: false }, {}],
    probes: [{ chromeAnswers: 0 }, { disconnects: ["none has been selected for this session"] }, new Error("Authentication required"), new Error("too slow"), {}],
    chromeWorks: false,
  }),
  only("A", { typed: "第0行" }),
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
