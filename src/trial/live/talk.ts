// What both sides said in one call, and when. It only keeps and answers; it decides nothing.
// The sounds come from the audio itself (renderer/live-call.js). The words come from the events of OpenAI.

export interface Heard { text: string; startMs: number; endMs: number; at: number }
/** A time with sound. `end` is null while it goes on. */
export interface Sound { start: number; end: number | null }
/** What the 前台 gave to the program. The event has no words: the program takes them from the transcript. */
export interface Delegation { id: string; at: number }

/** Sounds with a shorter break are one answer. */
const SAME_ANSWER_MS = 1500;
/** Words with a longer break are another sentence. The times are from the event, so a slow network does not matter. */
const NEW_SENTENCE_MS = 700;

export class Talk {
  readonly teacher: Heard[] = [];
  readonly front: Heard[] = [];
  readonly sounds: { teacher: Sound[]; front: Sound[] } = { teacher: [], front: [] };
  readonly delegations: Delegation[] = [];

  /** Take one event of the data channel. */
  data(event: { type?: string; delta?: string; start_ms?: number; end_ms?: number; delegation?: { id?: string; target?: string } }, at: number): void {
    if (event.type === "session.input_transcript.delta" || event.type === "session.output_transcript.delta") {
      const list = event.type === "session.input_transcript.delta" ? this.teacher : this.front;
      list.push({ text: event.delta ?? "", startMs: event.start_ms ?? 0, endMs: event.end_ms ?? 0, at });
    } else if (event.type === "session.delegation.created" && event.delegation?.id) this.delegations.push({ id: event.delegation.id, at });
  }

  sound(who: "teacher" | "front", on: boolean, at: number): void {
    const list = this.sounds[who];
    const last = list.at(-1);
    if (on) {
      if (last && last.end === null) return;
      list.push({ start: at, end: null });
    } else if (last && last.end === null) last.end = at;
  }

  wordsSince(who: "teacher" | "front", at: number): string {
    return this[who].filter((h) => h.at >= at).map((h) => h.text).join("").trim();
  }

  /** The last sentence of the teacher that arrived at `since` or later. */
  lastSentence(since: number): string {
    const list = this.teacher.filter((h) => h.at >= since);
    let from = list.length - 1;
    while (from > 0 && list[from].startMs - list[from - 1].endMs <= NEW_SENTENCE_MS) from--;
    return list.slice(Math.max(0, from)).map((h) => h.text).join("").trim();
  }

  /** The answers of the 前台: its sounds, with short breaks closed. */
  answers(): Sound[] {
    const out: Sound[] = [];
    for (const s of this.sounds.front) {
      const last = out.at(-1);
      if (last && last.end !== null && s.start - last.end < SAME_ANSWER_MS) last.end = s.end;
      else out.push({ ...s });
    }
    return out;
  }

  firstSound(who: "teacher" | "front", since: number): Sound | null {
    return this.sounds[who].find((s) => s.start >= since) ?? null;
  }

  /** Nobody of this side spoke for `ms`. */
  quiet(who: "teacher" | "front", now: number, ms: number): boolean {
    const last = this.sounds[who].at(-1);
    return !last || (last.end !== null && now - last.end >= ms);
  }

  lastWordsAt(who: "teacher" | "front"): number {
    return this[who].at(-1)?.at ?? 0;
  }
}
