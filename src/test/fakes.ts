import type { JevPort } from "../core/jev";
import type { MemberId } from "../core/things";
import type { TeamAgentPort, BuddyPorts, BuddyState, Clock, MicrophoneEvents, OpenWindow, TranscribeRequest } from "../core/ports";
import type { PasteEnd } from "../core/heard";
import type { BuddyLanguage } from "../core/language";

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

/**
 * Records everything the 夥伴 shows, plays and asks the outside world to do.
 * By default the microphone opens at once: recorder.start() calls ready() before it returns.
 * With `slowMicrophone`, the test calls f.microphone.ready() or f.microphone.failed() itself.
 */
export function makeFakes(opts: { transcript?: string; windows?: OpenWindow[]; failTranscribe?: string; agent?: FakeAgent; slowMicrophone?: boolean; failPaste?: string; translation?: string; failTranslate?: string } = {}) {
  const clock = new FakeClock();
  const log: string[] = [];
  const view = { state: "idle" as BuddyState, bubble: null as string | null };
  const transcribeCalls: TranscribeRequest[] = [];
  // Default agent: each turn is over at once, so tests about listening and transcription stay simple.
  const agent = opts.agent ?? new FakeAgent(() => {});
  const jev = new FakeJev();
  const microphone: MicrophoneEvents = { ready: () => current?.ready(), failed: () => current?.failed() };
  let current: MicrophoneEvents | null = null;
  /** The text that the 夥伴 pasted where the cursor is (聽寫). */
  const pasted: string[] = [];
  /** The key that the 夥伴 pressed after each paste (結尾口令), or null for none. One item for each item of `pasted`. */
  const pasteEnds: (PasteEnd | null)[] = [];
  /** The lines that the 夥伴 wrote in buddy.log. */
  const logLines: string[] = [];
  /** Each text that the 夥伴 sent for translation, with the 夥伴語言 to translate it into. */
  const translateCalls: { text: string; language: BuddyLanguage }[] = [];
  const ports: BuddyPorts = {
    paste: {
      paste: async (text, end) => {
        if (opts.failPaste) throw new Error(opts.failPaste);
        pasted.push(text);
        pasteEnds.push(end ?? null);
      },
    },
    log: (line) => void logLines.push(line),
    clock,
    recorder: {
      start: (mic) => {
        log.push("recorder:start");
        current = mic;
        if (!opts.slowMicrophone) mic.ready();
      },
      stop: () => log.push("recorder:stop"),
    },
    transcriber: {
      transcribe: async (req) => {
        transcribeCalls.push(req);
        if (opts.failTranscribe) throw new Error(opts.failTranscribe);
        return opts.transcript ?? "";
      },
    },
    translator: {
      translate: async (text, language) => {
        translateCalls.push({ text, language });
        if (opts.failTranslate) throw new Error(opts.failTranslate);
        return opts.translation ?? `[${language}] ${text}`;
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
  /** What the teacher says in the next listening. */
  const say = (text: string) => void (opts.transcript = text);
  return { ports, clock, log, view, transcribeCalls, agent, jev, microphone, pasted, pasteEnds, logLines, translateCalls, say };
}

/**
 * A scripted Claude Code with its three 組員. With `autoReply`, it is called for each text, and the turn is over at once.
 * Without it, start() and each turn stay open until the test ends them.
 */
export class FakeAgent implements TeamAgentPort {
  /** Each text that a 組員 got, oldest first. `steered`: into the turn that was on. */
  readonly letters: { member: MemberId; text: string; steered: boolean }[] = [];
  /** The 夥伴語言 of each text. */
  promptLanguages: BuddyLanguage[] = [];
  startCalls = 0;
  readonly cancelled: MemberId[] = [];
  newConversationCalls = 0;
  /** false: a turn goes on for some time after cancel(), until over(). */
  stopsAtOnce = true;
  private startWaiter: { resolve: () => void; reject: (e: Error) => void } | null = null;
  protected readonly turns = new Map<MemberId, { resolve: () => void; reject: (e: Error) => void; onNotSent: () => void }>();

  constructor(private readonly autoReply?: (text: string, member: MemberId) => unknown) {}

  get prompts(): string[] {
    return this.letters.map(({ text }) => text);
  }
  /** The texts of one 組員. */
  of(member: MemberId): string[] {
    return this.letters.filter((one) => one.member === member).map(({ text }) => text);
  }
  works(member: MemberId): boolean {
    return this.turns.has(member);
  }

  start(): Promise<void> {
    this.startCalls++;
    if (this.autoReply) return Promise.resolve();
    return new Promise((resolve, reject) => (this.startWaiter = { resolve, reject }));
  }
  prompt(member: MemberId, text: string, language: BuddyLanguage, onNotSent: () => void): Promise<void> {
    this.got(member, text, language, false);
    if (this.autoReply) return Promise.resolve(this.autoReply(text, member)).then(() => {});
    return new Promise((resolve, reject) => this.turns.set(member, { resolve, reject, onNotSent }));
  }
  async steer(member: MemberId, text: string, language: BuddyLanguage): Promise<boolean> {
    if (!this.turns.has(member)) return false;
    this.got(member, text, language, true);
    return true;
  }
  protected got(member: MemberId, text: string, language: BuddyLanguage, steered: boolean) {
    this.letters.push({ member, text, steered });
    this.promptLanguages.push(language);
  }
  cancel(member: MemberId): void {
    this.cancelled.push(member);
    if (this.stopsAtOnce) this.end(member);
  }
  newConversation(): Promise<void> {
    this.newConversationCalls++;
    return Promise.resolve();
  }

  /** Settle start(), then let the 夥伴 react. */
  async ready() { this.startWaiter?.resolve(); await flush(); }
  async failStart(message: string) { this.startWaiter?.reject(new Error(message)); await flush(); }
  private end(member: MemberId, error?: Error, notSent = false) {
    const turn = this.turns.get(member);
    this.turns.delete(member);
    if (notSent) turn?.onNotSent();
    if (error) turn?.reject(error);
    else turn?.resolve();
  }
  /** The turn of this 組員 is over. */
  async over(member: MemberId = "m1") { this.end(member); await flush(); }
  async breaks(message: string, member: MemberId = "m1", notSent = false) { this.end(member, new Error(message), notSent); await flush(); }
}

/** One answer of Jev. `choice`: 「新的事」, 「要停」, 「分不出來」, 「不是對夥伴說的」, or the number of a thing in the 登記表, from 1. */
export interface JevSays { choice: string | number; p?: number; mentioned?: number[]; isNew?: number; all?: number }
type JevBody = { state: { 登記表: { 名稱: string; 現在做到哪一步: string; 在等老師回答: boolean; 正在用畫面: boolean }[]; 老師剛說的話: string } };

/** Jev as the test plays it. Until the test says something else, each sentence is a new thing. */
export class FakeJev implements JevPort {
  readonly asked: JevBody["state"][] = [];
  /** What it says to a sentence. It can throw, or wait. */
  answer: (said: string, table: JevBody["state"]["登記表"]) => JevSays | Promise<JevSays> = () => ({ choice: "新的事" });

  async ask(body: object): Promise<unknown> {
    const { state } = body as JevBody;
    this.asked.push(state);
    const { choice, p = 0.9, mentioned = [], isNew = 0, all = 0 } = await this.answer(state.老師剛說的話, state.登記表);
    const name = typeof choice === "number" ? `第${choice}件：${state.登記表[choice - 1]!.名稱}` : choice;
    const things = state.登記表.map((_, i) => [`t${i + 1}`, { noul: mentioned.includes(i + 1) ? 0.9 : 0 }]);
    return { answers: { which: { choice: name, probabilities: { [name]: p } }, ...Object.fromEntries(things), new_thing: { noul: isNew }, all: { noul: all } } };
  }
}

/** Let pending promise callbacks run. */
export const flush = () => new Promise<void>((r) => setImmediate(r));

export const audio = (bytes = 8000) => ({ data: new Uint8Array(bytes), mime: "audio/webm" });
