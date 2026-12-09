import type { AgentProgress, BuddyPorts, BuddyState, Clock, MicrophoneEvents, OpenWindow, Sentence, TranscribeRequest } from "../core/ports";
import type { PasteEnd } from "../core/heard";
import type { BuddyLanguage } from "../core/language";
import { classifyAnswer, type Verdict } from "../core/teacher-question";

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
export function makeFakes(opts: { transcript?: string; windows?: OpenWindow[]; failTranscribe?: string; agent?: FakeAgent; slowMicrophone?: boolean; failPaste?: string; translation?: string; failTranslate?: string; verdict?: Verdict; failJudge?: string; judgeGate?: Promise<void> } = {}) {
  const clock = new FakeClock();
  const log: string[] = [];
  const view = { state: "idle" as BuddyState, bubble: null as string | null };
  const transcribeCalls: TranscribeRequest[] = [];
  // Default agent: an echo that replies at once, so tests about listening and transcription stay simple.
  const agent = opts.agent ?? new FakeAgent((text) => text);
  const speech = new FakeSpeech();
  const permissionRules: string[][] = [];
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
  /** Each answer that the 夥伴 gave the model to judge, with its question. */
  const judgeCalls: { question: string; answer: string }[] = [];
  const ports: BuddyPorts = {
    // Without `verdict`, the fake model reads the answer as the word list does, so older tests keep their meaning.
    answerJudge: {
      judge: async (question, answer) => {
        judgeCalls.push({ question, answer });
        await opts.judgeGate; // a test holds the model here
        if (opts.failJudge) throw new Error(opts.failJudge);
        return opts.verdict ?? classifyAnswer(answer);
      },
    },
    paste: {
      paste: async (text, end) => {
        if (opts.failPaste) throw new Error(opts.failPaste);
        pasted.push(text);
        pasteEnds.push(end ?? null);
      },
    },
    log: (line) => void logLines.push(line),
    permissions: { apply: (rules) => void permissionRules.push([...rules]) },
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
    agent,
    speech,
    view: {
      setState: (s) => { view.state = s; },
      showBubble: (text) => { view.bubble = text; },
      hideBubble: () => { view.bubble = null; },
      playCue: (cue) => log.push(`cue:${cue}`),
    },
  };
  /** What the teacher says in the next listening. */
  const say = (text: string) => void (opts.transcript = text);
  return { ports, clock, log, view, transcribeCalls, agent, get spoken() { return speech.spoken; }, speech, permissionRules, microphone, pasted, pasteEnds, logLines, translateCalls, judgeCalls, say };
}

/**
 * The page voice. One sentence sounds at a time. `now` is what the teacher hears now.
 * `log` keeps "speak:<text>" and "stop" in order. end() lets the current sentence end by itself.
 * `said` keeps each sentence with its language; `spoken` is only their text.
 */
export class FakeSpeech {
  said: Sentence[] = [];
  log: string[] = [];
  now: string | null = null;
  private ended: (() => void) | null = null;

  speak(sentence: Sentence): Promise<void> {
    const { text } = sentence;
    this.silence();
    this.said.push(sentence);
    this.log.push(`speak:${text}`);
    this.now = text;
    return new Promise((resolve) => (this.ended = resolve));
  }
  get spoken(): string[] {
    return this.said.map((s) => s.text);
  }
  stop(): void {
    this.log.push("stop");
    this.silence();
  }
  /** The current sentence ends by itself. */
  end(): void {
    this.silence();
  }

  private silence() {
    this.now = null;
    const ended = this.ended;
    this.ended = null;
    ended?.();
  }
}

/**
 * A scripted Claude Code. With `autoReply`, every prompt gets its reply at once.
 * Without it, start() and prompt() stay open until the test settles them.
 */
export class FakeAgent {
  prompts: string[] = [];
  /** The 夥伴語言 of each prompt. */
  promptLanguages: BuddyLanguage[] = [];
  startCalls = 0;
  cancelCalls = 0;
  newConversationCalls = 0;
  /** The reply so far: a cancelled prompt resolves with it, like ACP (stopReason "cancelled"). */
  partial = "";
  private startWaiter: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private promptWaiter: { resolve: (text: string) => void; reject: (e: Error) => void; progress: AgentProgress } | null = null;

  constructor(private readonly autoReply?: (text: string) => string) {}

  start(): Promise<void> {
    this.startCalls++;
    if (this.autoReply) return Promise.resolve();
    return new Promise((resolve, reject) => (this.startWaiter = { resolve, reject }));
  }
  prompt(text: string, progress: AgentProgress, language: BuddyLanguage): Promise<string> {
    this.prompts.push(text);
    this.promptLanguages.push(language);
    if (this.autoReply) return Promise.resolve(this.autoReply(text));
    return new Promise((resolve, reject) => (this.promptWaiter = { resolve, reject, progress }));
  }

  cancel(): void {
    this.cancelCalls++;
    this.promptWaiter?.resolve(this.partial);
    this.promptWaiter = null;
  }
  newConversation(): Promise<void> {
    this.newConversationCalls++;
    return Promise.resolve();
  }

  /** Settle start(), then let the 夥伴 react. */
  async ready() { this.startWaiter?.resolve(); await flush(); }
  async failStart(message: string) { this.startWaiter?.reject(new Error(message)); await flush(); }
  step(title: string) { this.promptWaiter?.progress.onStep({ title }); }
  /** A 旁白: text the model wrote before a tool call. */
  narrate(text: string) { this.promptWaiter?.progress.onNarration(text); }
  async reply(text: string) { this.promptWaiter?.resolve(text); this.promptWaiter = null; await flush(); }
  async fail(message: string) { this.promptWaiter?.reject(new Error(message)); this.promptWaiter = null; await flush(); }
}

/** Let pending promise callbacks run. */
export const flush = () => new Promise<void>((r) => setImmediate(r));

export const audio = (bytes = 8000) => ({ data: new Uint8Array(bytes), mime: "audio/webm" });
