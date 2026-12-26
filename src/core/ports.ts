import type { PasteEnd } from "./heard";
import type { BuddyLanguage } from "./language";
import type { ConfirmedStep, Verdict } from "./teacher-question";

/**
 * `starting` (準備中): Claude Code is not ready yet. `idle`: the 夥伴 rests.
 * `listening` (聽取中): the one look of every listening. `processing` (處理中): a 指令 runs.
 * `confirming` (確認中): a 確認點 or 反問 waits for the teacher's answer. `error`: something failed; the bubble tells what.
 * `listening-failed`: a short, silent look after a failed listening from rest.
 * Only in the 新版: `connecting` (正在接通): the 通話 starts, and nobody hears the teacher yet. `in-call` (通話中): the 前台 hears the teacher.
 */
export type BuddyState = "starting" | "idle" | "listening" | "processing" | "confirming" | "error" | "listening-failed" | "connecting" | "in-call";
/** `result` and `question`: one of them waits for the teacher, and no 通話 is on. Only in the 新版. */
export type Cue = "start" | "stop" | "result" | "question";
export interface OpenWindow { process: string; title: string }
export interface TranscribeRequest {
  audio: Uint8Array;
  mime: string;
  prompt: string;
  /** The 夥伴語言 when the listening started. */
  language: BuddyLanguage;
  /**
   * The audio of a listening from rest (指令 or 聽寫). Its words must not go into buddy.log, so the 轉錄器
   * logs nothing for it. When it fails, the 夥伴核心 writes one line with the reason only.
   */
  fromRest?: true;
}
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
/** One step that Claude Code took for a 指令, for example a tool call. */
export interface AgentStep { title: string }
/** What Claude Code reports while it works on a 指令: steps and 旁白, in the order they come. */
export interface AgentProgress {
  onStep(step: AgentStep): void;
  onNarration(text: string): void;
  /** A step that onStep reported did not work. Only the 新版 listens to it. */
  onStepFailed?(step: AgentStep): void;
}
/** The connection to Claude Code (the agent connection). One 對話 lives inside it. */
export interface AgentPort {
  /** Start Claude Code and open a new 對話. Rejects with a reason the teacher can read. */
  start(): Promise<void>;
  /**
   * Send one 指令 in the current 對話. Steps and 旁白 go to `progress` in the order they come.
   * Resolves with the result when the turn ends: only what the model said after its last tool call, or "" when it said nothing.
   * `language`: the 夥伴語言 of the 指令, from its start. Claude Code replies, narrates and asks in it.
   */
  prompt(text: string, progress: AgentProgress, language: BuddyLanguage): Promise<string>;
  /** Stop the running prompt. The open prompt() then resolves with the reply so far. */
  cancel(): void;
  /** Open a new 對話 (開新對話) and close the old one. */
  newConversation(): Promise<void>;
}
/**
 * One sentence for the computer voice, in its own language: the 夥伴's own text is 繁體中文,
 * and what Claude Code says in a 指令 is in the 夥伴語言 of that 指令.
 */
export interface Sentence { text: string; language: BuddyLanguage }
/**
 * Computer voice. It speaks one sentence at a time, with a voice for the language of the sentence.
 * The voice queue (core/voice.ts) decides what it speaks and when. A new sentence replaces the one that sounds now.
 */
export interface SpeechPort {
  /** Speak one sentence. Resolves when it ends: by itself, by stop(), or when a new sentence replaces it. */
  speak(sentence: Sentence): Promise<void>;
  /** Stop the voice at once. Does nothing when the voice is silent. */
  stop(): void;
}
/**
 * What the recorder tells the 夥伴 after start(). The microphone takes some time to open, longer for a
 * Bluetooth earphone. ready(): the recorder records now. failed(): the microphone did not open.
 */
export interface MicrophoneEvents {
  ready(): void;
  failed(): void;
}
export interface BuddyPorts {
  clock: Clock;
  recorder: { start(mic: MicrophoneEvents): void; stop(): void };
  transcriber: { transcribe(req: TranscribeRequest): Promise<string> };
  /**
   * Translates the text of a 聽寫 into `language` (a 夥伴語言). Resolves with the translation only.
   * Rejects when it fails or takes too long. The 夥伴核心 decides when to translate.
   */
  translator: { translate(text: string, language: BuddyLanguage): Promise<string> };
  /**
   * Reads the teacher's answer to a 確認點 of the 夥伴's own (a permission request, 換指令). In the 新版 also to one of the 大腦.
   * Resolves with 同意, 不同意 or unclear. Rejects when it fails or takes too long: the 舊版 then uses its word list, and the 新版 asks again.
   */
  answerJudge: { judge(question: string, answer: string): Promise<Verdict> };
  windows: { list(): Promise<OpenWindow[]> };
  agent: AgentPort;
  /** agent-desktop (操作畫面, #5). Prepared before Claude Code starts. Optional: without it the 夥伴 skips this step. */
  desktop?: { prepare(): Promise<void> };
  /** Claude Code permission settings (權限開關, #9). The 夥伴 applies the rules before each 指令. */
  permissions?: { apply(askRules: string[]): void };
  speech: SpeechPort;
  /**
   * 聽寫: put the text where the cursor is, in the window that has the focus now, then press `end` if it is given
   * (結尾口令). With "" as the text, it only presses `end`. Rejects when it fails; a failed paste presses no key.
   */
  paste: { paste(text: string, end?: PasteEnd): Promise<void> };
  /** One line in buddy.log. Never the teacher's words. Optional: without it the 夥伴 logs nothing. */
  log?(line: string): void;
  view: {
    setState(state: BuddyState): void;
    showBubble(text: string): void;
    hideBubble(): void;
    playCue(cue: Cue): void;
  };
}

/**
 * What happens in a 通話. The events come in any order: words can come late, come after their 派工, or not come at all.
 * `startMs`, `endMs` and `atMs` count from the start of the 通話, not from the arrival of the event.
 */
export type CallEvent =
  /** Both sides can talk now. Comes at most one time. `expiresAt`: when OpenAI ends this 通話 by itself, as a time of `Clock.now()`. */
  | { type: "connected"; expiresAt?: number }
  /** A piece of the 逐字稿, exactly as it came. It can be a part of a word, or only spaces. */
  | { type: "words"; who: Speaker; text: string; startMs: number; endMs: number }
  /** A sound starts or stops. A sound of the teacher can be noise or the speaker, also before `connected`. Without `atMs`, the 通話 has no start yet. */
  | { type: "sound"; who: Speaker; on: boolean; atMs?: number }
  /** The 前台 gives a 派工. It has no words: they are in the 逐字稿. */
  | { type: "delegation"; id: string; atMs: number }
  /** The 通話 is over, or it could not start. `problem`: the reason in plain words for the teacher, when there is one. */
  | { type: "ended"; problem?: string };
export type Speaker = "teacher" | "front";

/** The router answered, and the answer is a clear no. The message is the reason in plain words for the teacher. */
export class CallRefused extends Error {}

/** One 通話. The 夥伴核心 decides when to use each method; the 通話 only does it. */
export interface Call {
  /**
   * Let the 前台 say `text` in its own words. `delegation`: the 派工 that it answers.
   * With "" as the text, the 前台 says nothing more about that 派工.
   * Without a 派工, it can break into what the 前台 says now. The 通話 cuts a text after 400 characters, because OpenAI limits it.
   * Nothing promises that the 前台 says it: only its `words` tell.
   */
  say(text: string, delegation?: string): void;
  /** false: the 前台 does not hear the teacher (聽寫). The 通話 goes on. */
  setHearing(on: boolean): void;
  /**
   * Tell the router that this 通話 is still in use. Does not tell it while the connection to the 前台 is interrupted. Rejects with CallRefused when the router said no: the 通話 is over.
   * Any other error means that nobody knows, for example because the network is gone.
   * It always settles, also without a network: the 夥伴核心 waits for it before the next report.
   */
  report(): Promise<void>;
  /**
   * End the 通話 everywhere, also when it is not connected yet or already over on the other side.
   * The 夥伴核心 calls it exactly one time for each 通話. Resolves when nothing can cost money any more; it never rejects.
   */
  end(): Promise<void>;
}
/** The connection to the 前台. WebRTC, the router and the event format of OpenAI are behind it. */
export interface CallPort {
  /** Start a 通話 and return it at once. No event comes before this returns. Events can still come after end(). */
  start(onEvent: (event: CallEvent) => void, setup: CallSetup): Call;
}
/** What the 前台 gets when a 通話 starts. Nothing can replace it during the 通話. */
export interface CallSetup {
  /** How the 前台 behaves, and the language that it speaks. */
  instructions: string;
  /** The 對話 until now, oldest first. It is within the limits of the router and OpenAI. Missing or empty when there is none. */
  history?: DialogueLine[];
  /**
   * The 待回報: the 前台 says them first, before the teacher speaks. It is within the same limits, together with `history`.
   * Nothing promises that the 前台 does it: only its `words` tell. Missing when nothing waits.
   */
  opening?: string;
}
/** One thing that the teacher or the 前台 said. */
export interface DialogueLine { who: Speaker; text: string }

/** What the teacher said for one 派工. */
export interface DispatchWords {
  /** The sentence of the 派工, as heard. */
  words: string;
  /** The sentences just before it, oldest first. They can be its start, or a lecture. */
  before: string[];
  /** The 指令 that a 補充 can belong to, oldest first: those that just ended, the running one and the waiting ones. Missing when there are none. */
  commands?: KnownCommand[];
  /** The question that waited for the teacher at the 派工. Missing when there was none. */
  question?: string;
}
/** A 指令 that the small model can find for a 補充. */
export interface KnownCommand {
  id: number;
  state: "working" | "waiting" | "done" | "failed" | "stopped";
  text: string;
  /** The result, or the reason that it failed. */
  result?: string;
}
/** What the small model makes of one 派工. */
export type Dispatch =
  /** A new 指令. `text`: what the teacher wants, in clear words. */
  | { kind: "command"; text: string }
  /** A 補充 to the 指令 with the id `to` in DispatchWords.commands. `text`: what changes, in clear words. */
  | { kind: "addition"; to: number; text: string }
  /** An answer to DispatchWords.question. It has no text: whoever asked gets the words as heard. */
  | { kind: "answer" };
/** The small text model of the router. It reads the words of a 派工. */
export interface DispatchReader {
  /**
   * Rejects when it fails. The 夥伴核心 has its own time limit.
   * `dialogue`: the last things that the teacher and the 前台 said before `said`, oldest first, also in earlier 通話.
   */
  read(said: DispatchWords, dialogue?: DialogueLine[]): Promise<Dispatch>;
}
export type PageTurn = "next" | "previous";
/** The slide show of PowerPoint. It gets its own commands, so a step never takes the 畫面. */
export interface Slides {
  /**
   * One step, as with a presenter remote: the next or previous animation of the slide, or else the next or previous slide.
   * The steps happen in the order of the calls. Resolves with false when no slide show runs: then nothing happened.
   * Rejects when PowerPoint gave an error or no answer: nobody knows if the slide changed. It always settles.
   */
  turn(to: PageTurn): Promise<boolean>;
}
/** What the 工具關卡 knows of one step, for the small model. */
export interface StepFacts {
  tool: string;
  input: Record<string, unknown>;
  /** What the step points at, from an earlier result. null: it points at something, and nobody knows its name. */
  element?: string | null;
  /** The window or the page of the element, when it is known. */
  window?: string;
  /** The window that this agent read or chose last. Only when nobody knows the window of the step. */
  lastWindow?: string;
  /** Only for covered(): the 工具關卡 stopped exactly this step, and then the agent asked the teacher. */
  stoppedBefore?: true;
  /** Only for covered(): what the agent did after the teacher agreed, oldest first. Steps that only read are not in it. */
  sinceConsent?: DoneStep[];
  /** The file is there already, and this step replaces all of it. */
  replacesFile?: true;
}
/** A step that ran. Its long texts are cut. */
export type DoneStep = Pick<StepFacts, "tool" | "input" | "element" | "window" | "lastWindow">;
/** Does a step pay, send, delete, or close unsaved content? */
export type StepVerdict = "safe" | "dangerous" | "unclear";
/** What the teacher agreed to in one 確認點. */
export interface AgreedStep extends ConfirmedStep {
  question: string;
}
/** The small text model of the router. It reads the steps that the 工具關卡 cannot judge itself. Both reject when it fails. */
export interface StepJudge {
  judge(step: StepFacts): Promise<StepVerdict>;
  /** The numbers (from 0) of the targets in `agreed` that this step acts on. Empty: it does something else too, or it is not sure. */
  covered(agreed: AgreedStep, step: StepFacts): Promise<number[]>;
}
/** The ports of the 新版: the 通話 on top of the ports that both cores use. */
export interface CallBuddyPorts extends BuddyPorts { call: CallPort; dispatchReader: DispatchReader; slides: Slides; stepJudge: StepJudge }
