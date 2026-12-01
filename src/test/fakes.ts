import type { BuddyPorts, BuddyState, Clock, OpenWindow, TranscribeRequest } from "../core/ports";

/** A clock that only moves when the test calls advance(). */
export class FakeClock implements Clock {
  private time = 0;
  private timers: { id: number; at: number; fn: () => void }[] = [];
  private nextId = 1;
  now() { return this.time; }
  setTimeout(fn: () => void, ms: number) {
    const id = this.nextId++;
    this.timers.push({ id, at: this.time + ms, fn });
    return id;
  }
  clearTimeout(id: unknown) { this.timers = this.timers.filter((t) => t.id !== id); }
  advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.time = due.at;
      due.fn();
    }
    this.time = end;
  }
}

/** Records everything the 夥伴 shows, plays and asks the outside world to do. */
export function makeFakes(opts: { transcript?: string; windows?: OpenWindow[]; failTranscribe?: string } = {}) {
  const clock = new FakeClock();
  const log: string[] = [];
  const view = { state: "idle" as BuddyState, bubble: null as string | null };
  const transcribeCalls: TranscribeRequest[] = [];
  const ports: BuddyPorts = {
    clock,
    recorder: {
      start: () => log.push("recorder:start"),
      stop: () => log.push("recorder:stop"),
    },
    transcriber: {
      transcribe: async (req) => {
        transcribeCalls.push(req);
        if (opts.failTranscribe) throw new Error(opts.failTranscribe);
        return opts.transcript ?? "";
      },
    },
    windows: { list: async () => opts.windows ?? [] },
    view: {
      setState: (s) => { view.state = s; },
      showBubble: (text) => { view.bubble = text; },
      hideBubble: () => { view.bubble = null; },
      playCue: (cue) => log.push(`cue:${cue}`),
    },
  };
  return { ports, clock, log, view, transcribeCalls };
}

export const audio = (bytes = 8000) => ({ data: new Uint8Array(bytes), mime: "audio/webm" });
