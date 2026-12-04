import type { BuddyPorts, BuddyState, OpenWindow } from "./ports";
import { CommandHistory, type CommandRecord } from "./history";
import { DICTATION_PROMPT, transcriptionPrompt } from "./vocabulary";
import { DEFAULT_OUTPUT, present, type MessageKind, type OutputOptions } from "./presentation";
import {
  DEFAULT_PERMISSION_SWITCHES,
  permissionQuestion,
  permissionRules,
  type PermissionAsk,
  type PermissionSwitches,
} from "./permissions";
import { ANSWER_TIMEOUT_MS, classifyAnswer, NOT_CLEAR, type TeacherAnswer, type TeacherQuestion } from "./teacher-question";
import { classifyInterrupt, isNewConversation } from "./interrupt";
import { VoiceQueue } from "./voice";

/** The 指令 that Claude Code works on now. */
interface RunningCommand {
  record: CommandRecord;
  /** The 夥伴 sent ACP cancel for this 指令. */
  cancelled: boolean;
  /** The 指令 to run after the cancel ends (換指令). */
  next: string | null;
  /** 開新對話 cancelled it: say nothing when it ends. */
  quiet: boolean;
  /** The newest 旁白 of the 指令, or null before the first one and after an answer to a question. */
  narration: string | null;
  /** What the teacher said last for this 指令: the 指令 itself, or the last answer to a question. */
  teacherWords: string;
}

/** The question that waits for the teacher (確認中). */
interface OpenQuestion {
  question: TeacherQuestion;
  resolve(answer: TeacherAnswer): void;
  timer: unknown;
  /** The state to go back to after the answer. */
  after: BuddyState;
  onAbort(): void;
}

/** A finished recording from the microphone. */
export interface Recording { data: Uint8Array; mime: string }

/** The microphone of one listening. */
interface Listening {
  /** When the microphone opened; null until it opens. */
  micReadyAt: number | null;
  /** The microphone did not open, or it did not open before the listening limit. */
  micFailed: boolean;
}

/** The last press of the 喚醒鍵 or the 聽寫鍵. */
interface KeyPress {
  /** The key is down now: a second DOWN is auto-repeat. */
  held: boolean;
  /** When the key went down. */
  at: number;
  /** This press started the current listening, so a long hold ends it on release (按住說話). */
  startedListening: boolean;
}

/** Recordings shorter than this are an accidental click: skip them. */
export const MIN_RECORDING_MS = 500;
/**
 * A recording smaller than this holds no sound: only the webm header (about 110 bytes) and maybe a few frames.
 * Opus at about 32 kbit/s gives some 4 KB each second, so half a second of real sound is well above it.
 */
export const MIN_RECORDING_BYTES = 1000;
/** A normal bubble hides itself after this time. */
export const BUBBLE_MS = 5000;
/** An error stays on screen for this time, then the 夥伴 goes back to idle. */
export const ERROR_MS = 8000;
/** A 喚醒鍵 press held longer than this is push-to-talk: the release ends the listening. */
export const HOLD_TO_TALK_MS = 400;
/** A listening ends by itself after this time. */
export const MAX_LISTEN_MS = 15_000;
/** A 聽寫 listening ends by itself after this time: long enough for a full paragraph. */
export const MAX_DICTATION_MS = 60_000;
/** The silent failure look of a 聽寫 stays this long, then the 夥伴 goes back to idle. */
export const DICTATION_FAILED_MS = 1500;
/** What the 夥伴 says when the teacher calls it before Claude Code is ready. */
export const STILL_STARTING = "我還在準備，請稍等一下。";
/** A 旁白 stays in the bubble until the next one or the result, but not longer than this. */
export const NARRATION_MS = 60_000;
/** What the 夥伴 says when a listening gave no sound data. */
export const NO_SOUND = "沒有收到聲音，請檢查麥克風。";
/** What the 夥伴 says after 「停」 stopped a 指令. */
export const STOPPED = "已經停下來了。";
/** The 指令紀錄 error of a cancelled 指令. */
export const CANCELLED = "已取消";
/** What the 夥伴 says after 開新對話. */
export const NEW_CONVERSATION_DONE = "好，開始新的對話。";
/** What the 夥伴 says when the 喚醒鍵 hook stopped. A click on the picture still works after it. */
export const WAKE_KEY_LOST = "喚醒鍵停止運作了，請重新啟動夥伴。";
/** WAKE_KEY_LOST when a 聽寫鍵 is set: the same hook swallows both keys, so both stopped. */
export const WAKE_AND_DICTATION_KEY_LOST = "喚醒鍵和聽寫鍵停止運作了，請重新啟動夥伴。";
/** What the 夥伴 says when the 耳機鍵 helper stopped. The 喚醒鍵 and a click on the picture still work after it. */
export const EARPHONE_KEY_LOST = "耳機鍵停止運作了，請重新啟動夥伴。";
/** The 確認點 before a new 指令 replaces the running one. */
export const SWITCH_QUESTION = "要中止目前的工作，改做新的指令嗎？";

/**
 * 夥伴核心: the state machine that holds all the behaviour of the 夥伴.
 * It gets events through its methods and acts only through the injected ports.
 */
export class Buddy {
  private state: BuddyState = "idle";
  /** The last listening. The microphone events of an older listening do nothing. */
  private listening: Listening = { micReadyAt: null, micFailed: false };
  /** How long the last listening recorded: from the open microphone to the end. 0 when it never opened. */
  private listenMs = 0;
  private windowsDuringListen: Promise<OpenWindow[]> = Promise.resolve([]);
  private bubbleTimer: unknown = null;
  private listenLimitTimer: unknown = null;
  private readonly wakeKey: KeyPress = { held: false, at: 0, startedListening: false };
  private readonly dictationKey: KeyPress = { held: false, at: 0, startedListening: false };
  private readonly commands = new CommandHistory();
  private output: OutputOptions = { ...DEFAULT_OUTPUT };
  private asking: OpenQuestion | null = null;
  private waitingQuestions: { question: TeacherQuestion; resolve(answer: TeacherAnswer): void }[] = [];
  /** The current listening is the answer to a question, not a new 指令. */
  private answering = false;
  private afterAnswer: BuddyState = "idle";
  private current: RunningCommand | null = null;
  /** The current listening (and its transcription) is the teacher's word while a 指令 runs. */
  private interrupting = false;
  /** A 聽寫 runs: from the start of its listening until the paste or the failure. */
  private dictating = false;
  /** The state to go back to after the 聽寫: a running 指令 or the start of Claude Code goes on under it. */
  private dictationAfter: "idle" | "processing" | "starting" = "idle";
  /** What ended under the 聽寫 (a 指令, the start of Claude Code): it shows after the 聽寫. */
  private whenDictationEnds: (() => unknown)[] = [];
  private switches: PermissionSwitches = { ...DEFAULT_PERMISSION_SWITCHES };
  /** The 喚醒鍵 and 耳機鍵 errors that wait for the next idle, oldest first. Each one shows in turn. */
  private readonly lostKeys: string[] = [];
  private readonly voice: VoiceQueue;

  constructor(private readonly ports: BuddyPorts) {
    this.voice = new VoiceQueue(ports.speech);
  }

  /** The teacher changed 隱私模式 or the voice setting. It applies to the next output. */
  settingsChanged(patch: Partial<OutputOptions>): void {
    this.output = { ...this.output, ...patch };
  }

  /** The teacher changed a 權限開關. It applies to the next 指令; the 夥伴 does not restart. */
  permissionsChanged(patch: Partial<PermissionSwitches>): void {
    this.switches = { ...this.switches, ...patch };
  }

  /** The teacher clicked the 夥伴 picture. */
  click(): void {
    if (this.state === "starting") this.tell("notice", STILL_STARTING);
    else if (this.state === "confirming") this.startAnswer();
    else if (this.canInterrupt()) this.startInterrupt();
    else if (this.resting()) this.startListening();
    else if (this.state === "listening" || this.state === "dictating") this.stopListening();
  }

  /**
   * The teacher pressed the 耳機鍵 twice: start 聽寫.
   * While 聽寫 listens, the 喚醒鍵 and a double press do nothing. A click (or one 耳機鍵 press) ends the listening.
   */
  earphoneDoublePress(): void {
    if (this.canDictate()) this.startDictation();
  }

  /**
   * 聽寫 can start when the 夥伴 rests, while Claude Code starts, and while a 指令 runs.
   * It cannot start while the 夥伴 listens for a 指令 or an answer, or while a question waits.
   */
  private canDictate() {
    return this.resting() || this.state === "starting" || this.canInterrupt();
  }

  /** Idle, or showing an error or a failed 聽寫: a new listening can start. */
  private resting() {
    if (this.dictating) return false;
    return this.state === "idle" || this.state === "error" || this.state === "dictation-failed";
  }

  /** The teacher pressed the 喚醒鍵. */
  wakeKeyDown(): void {
    this.keyDown(this.wakeKey, () => {
      if (this.state === "confirming") this.startAnswer();
      else if (this.canInterrupt()) this.startInterrupt();
      else if (this.resting()) this.startListening();
      else {
        if (this.state === "starting") this.tell("notice", STILL_STARTING);
        else if (this.state === "listening") this.stopListening();
        return false;
      }
      return true;
    });
  }

  /** The teacher released the 喚醒鍵. */
  wakeKeyUp(): void {
    this.keyUp(this.wakeKey, "listening");
  }

  /**
   * The teacher pressed the 聽寫鍵. The same rules as the 喚醒鍵 (按住說話 or 按一下), but for 聽寫.
   * While the 夥伴 listens for a 指令 or waits at a 確認點, the 聽寫鍵 does nothing.
   */
  dictationKeyDown(): void {
    this.keyDown(this.dictationKey, () => {
      if (this.canDictate()) {
        this.startDictation();
        return true;
      }
      if (this.state === "dictating") this.stopListening();
      return false;
    });
  }

  /** The teacher released the 聽寫鍵. */
  dictationKeyUp(): void {
    this.keyUp(this.dictationKey, "dictating");
  }

  /** A key went down. `act` does what the press does and returns true when it started a listening. */
  private keyDown(key: KeyPress, act: () => boolean) {
    if (key.held) return; // auto-repeat while the key is held
    key.held = true;
    key.at = this.ports.clock.now();
    key.startedListening = act();
  }

  /** A key went up. A press that started this listening and was held long enough is 按住說話: the release ends it. */
  private keyUp(key: KeyPress, listening: "listening" | "dictating") {
    key.held = false;
    const held = this.ports.clock.now() - key.at;
    if (this.state === listening && key.startedListening && held > HOLD_TO_TALK_MS) this.stopListening();
    key.startedListening = false;
  }

  /**
   * The recorder heard the teacher speak and then stay quiet for a short time (說完自動結束;
   * the 夥伴 page measures it, see SPEECH_END_SILENCE_MS in renderer/buddy.js).
   * It ends a listening that a click started. A held 喚醒鍵 (按住說話) ends only on release.
   */
  speechEnded(): void {
    if (this.state === "dictating") {
      if (!this.dictationKey.held) this.stopListening();
      return;
    }
    if (this.state !== "listening" || this.wakeKey.held) return;
    this.stopListening();
  }

  /**
   * The 喚醒鍵 hook stopped without a reason from the 夥伴. The 夥伴 shows 出錯 and says why.
   * The same hook swallows the 聽寫鍵: when one is set, the message names it too.
   * While it works on something, the error waits until it goes back to idle.
   */
  wakeKeyLost(dictationKeySet = false): void {
    this.keyLost(dictationKeySet ? WAKE_AND_DICTATION_KEY_LOST : WAKE_KEY_LOST);
  }

  /**
   * The 耳機鍵 helper stopped without stop(). Same as wakeKeyLost(): the 夥伴 shows 出錯 and says why,
   * and while it works on something, the error waits until it goes back to idle.
   */
  earphoneKeyLost(): void {
    this.keyLost(EARPHONE_KEY_LOST);
  }

  private keyLost(message: string) {
    if (!this.lostKeys.includes(message)) this.lostKeys.push(message);
    if (this.resting()) this.setState("idle");
  }

  /** The recorder delivered the audio of the last listening. */
  async recorded(recording: Recording): Promise<void> {
    if (this.state !== "processing") return;
    if (this.dictating) return this.recordedDictation(recording);
    if (this.answering) return this.recordedAnswer(recording);
    if (this.interrupting) return this.recordedInterrupt(recording);
    if (this.nothingToTranscribe(recording)) {
      // A microphone that did not open, or a long recording with no sound data, is a microphone problem.
      // A short one, or a click before the microphone opened, is an accidental click.
      if (this.listening.micFailed || this.listenMs >= MIN_RECORDING_MS) this.tell("notice", NO_SOUND);
      this.setState("idle");
      return;
    }
    let text: string;
    try {
      text = await this.transcribe(recording);
    } catch (err) {
      this.showError(`轉錄失敗：${reason(err)}`);
      return;
    }
    if (!text) {
      this.setState("idle");
      return;
    }
    await this.runCommand(text);
  }

  /** Start Claude Code and open the 對話 for this run of the 夥伴. */
  async start(): Promise<void> {
    this.setState("starting");
    // agent-desktop first: its MCP server goes into the new session. Without it, Claude Code still starts.
    let desktopError: string | null = null;
    if (this.ports.desktop) {
      try {
        await this.ports.desktop.prepare();
      } catch (err) {
        desktopError = reason(err);
      }
    }
    let ended: () => void;
    try {
      await this.ports.agent.start();
      const error = desktopError;
      ended = error
        ? () => this.showError(`agent-desktop 無法使用，夥伴不能操作畫面：${error}`)
        : () => this.setState("idle");
    } catch (err) {
      const message = `Claude Code 連線失敗：${reason(err)}`;
      ended = () => this.showError(message);
    }
    // 聽寫 runs: the start shows its end after the paste or the failure.
    if (this.dictating) this.afterDictation(ended);
    else ended();
  }

  /**
   * Show a sentence in the bubble and speak it, as 隱私模式 and the voice setting allow.
   * A 確認點 uses kind `question`: it is always shown and spoken.
   */
  private tell(kind: MessageKind, text: string, ms = BUBBLE_MS, then?: () => void) {
    const out = present(kind, text, this.output);
    if (out.bubble !== null) this.showBubble(out.bubble, ms, then);
    else {
      this.hideBubble();
      if (then) {
        this.bubbleTimer = this.ports.clock.setTimeout(() => {
          this.bubbleTimer = null;
          then();
        }, ms);
      }
    }
    if (out.speak === null) return;
    if (kind === "narration") this.voice.narrate(out.speak);
    else this.voice.say(out.speak);
  }

  /** Send one 指令 to Claude Code, then show and speak the reply. 開新對話 never goes to Claude Code. */
  private async runCommand(text: string): Promise<void> {
    if (isNewConversation(text)) return this.newConversation();
    const clock = this.ports.clock;
    const record = this.commands.begin(text, clock.now());
    const current: RunningCommand = { record, cancelled: false, next: null, quiet: false, narration: null, teacherWords: text };
    this.current = current;
    this.setState("processing");
    this.showWork(current);
    let reply = "";
    let failure: string | null = null;
    try {
      this.ports.permissions?.apply(permissionRules(this.switches));
      reply = (
        await this.ports.agent.prompt(text, {
          onStep: (step) => this.stepDone(current, step.title),
          onNarration: (narration) => this.narrated(current, narration),
        })
      ).trim();
    } catch (err) {
      failure = reason(err);
    }
    record.finishedAt = clock.now();
    if (this.current === current) this.current = null;
    if (current.cancelled) record.error = CANCELLED;
    else if (failure !== null) record.error = failure;
    else record.result = reply;
    // 聽寫 runs: the end of the 指令 waits for the paste or the failure, so it does not cover the 聽寫.
    if (this.dictating) return this.afterDictation(() => this.commandEnded(current, reply, failure));
    return this.commandEnded(current, reply, failure);
  }

  /** Show and speak how the 指令 ended. The 指令紀錄 already has it. */
  private async commandEnded(current: RunningCommand, reply: string, failure: string | null): Promise<void> {
    if (current.cancelled) {
      if (current.next !== null) return this.runCommand(current.next);
      if (current.quiet) return;
      this.tell("notice", STOPPED);
      this.setState("idle");
      return;
    }
    // The teacher talks to the 夥伴 now (喚醒鍵 while working): do not cover it. The 指令紀錄 keeps the result.
    if (this.interrupting || this.state !== "processing") return this.commandEndedMeanwhile();
    if (failure !== null) {
      this.voice.stop();
      return this.showError(`Claude Code 出錯：${failure}`);
    }
    this.tell("result", reply);
    this.setState("idle");
  }

  /** One tool call of the 指令. The 指令紀錄 keeps it; the bubble does not show it. */
  private stepDone(current: RunningCommand, title: string) {
    current.record.entries.push({ kind: "step", title, at: this.ports.clock.now() });
  }

  /** The teacher answered a question: the bubble shows the answer, not an older 旁白, until the next 旁白. */
  private answered(current: RunningCommand, text: string) {
    current.teacherWords = text;
    current.narration = null;
  }

  /**
   * A 旁白 of the 指令. The 指令紀錄 keeps it in order with the steps. While the 夥伴 works
   * and the teacher does not talk to it, the bubble shows it and the voice queue gets it.
   */
  private narrated(current: RunningCommand, text: string) {
    current.record.entries.push({ kind: "narration", text, at: this.ports.clock.now() });
    current.narration = text;
    if (current.cancelled || this.current !== current) return;
    if (this.teacherFirst() || this.state !== "processing") return;
    this.tell("narration", text, NARRATION_MS);
  }

  /**
   * While a 指令 runs, the bubble shows its newest 旁白, or before the first 旁白 the teacher's newest words.
   * Those words stay until the first 旁白 comes; they do not hide after BUBBLE_MS.
   */
  private showWork(current: RunningCommand) {
    const before = current.narration === null;
    const shown = before
      ? present("transcript", current.teacherWords, this.output).bubble
      : present("narration", current.narration!, this.output).bubble;
    if (shown === null) this.hideBubble();
    else this.showBubble(shown, before ? null : NARRATION_MS);
  }

  /** Go to a state. Back in processing with a running 指令, the bubble shows the work again. */
  private resume(state: BuddyState) {
    this.setState(state);
    const current = this.current;
    if (state === "processing" && current && !current.cancelled) this.showWork(current);
  }

  /** The 指令 ended while the teacher spoke or answered: go to idle after that, not back to processing. */
  private commandEndedMeanwhile() {
    if (this.asking) this.asking.after = "idle";
    this.afterAnswer = "idle";
  }

  private canInterrupt() {
    return this.state === "processing" && this.current !== null && !this.answering && !this.teacherFirst();
  }

  /**
   * The teacher talks to the 夥伴 while a 指令 runs (喚醒鍵 while working), or a 聽寫 runs.
   * That comes first: the 旁白, the questions and a new interruption of the 指令 wait for it.
   */
  private teacherFirst() {
    return this.interrupting || this.dictating;
  }

  /** The teacher pressed the 喚醒鍵 while a 指令 runs: listen. The 指令 goes on meanwhile. */
  private startInterrupt() {
    this.interrupting = true;
    this.startListening();
  }

  /** 「停」 cancels, 「繼續」 does nothing, anything else asks first, then replaces the 指令. */
  private async recordedInterrupt(recording: Recording) {
    const text = await this.heardText(recording);
    this.interrupting = false;
    const verdict = text ? classifyInterrupt(text) : "continue";
    const current = this.current;
    if (!current) {
      // The 指令 ended while the teacher spoke.
      if (verdict === "command") return this.runCommand(text);
      this.setState("idle");
      return this.resumeQuestions();
    }
    if (verdict === "stop") return this.cancelCommand(current, null);
    this.resume("processing");
    if (verdict === "continue") return this.resumeQuestions();
    const answer = await this.askTeacher({ question: SWITCH_QUESTION, kind: "confirm" });
    if (answer.kind !== "agree") return;
    if (this.current === current) this.cancelCommand(current, text);
    else if (!this.current && this.state === "idle") await this.runCommand(text);
  }

  /** Stop the voice and send ACP cancel (「停」 or 換指令). Open and waiting questions of this 指令 end as 不同意. */
  private cancelCommand(current: RunningCommand, next: string | null) {
    this.voice.stop();
    current.cancelled = true;
    current.next = next;
    this.cancelQuestions();
    this.setState("processing");
    this.ports.agent.cancel();
  }

  /** End the open question and every waiting question as cancelled (不同意). */
  private cancelQuestions() {
    const waiting = this.waitingQuestions;
    this.waitingQuestions = [];
    for (const w of waiting) w.resolve({ kind: "disagree", reason: "cancelled" });
    this.endQuestion({ kind: "disagree", reason: "cancelled" });
  }

  private resumeQuestions() {
    if (!this.asking) this.nextQuestion();
  }

  /**
   * 開新對話 (the menu, or the teacher said 「開新對話」 or 「清除對話」).
   * The 夥伴 does it itself: a running 指令 and an open question end, and Claude Code gets a new session.
   */
  async newConversation(): Promise<void> {
    if (this.state === "starting") return this.tell("notice", STILL_STARTING);
    if (this.state === "listening" || this.dictating) return; // the teacher speaks now: that comes first
    this.voice.stop();
    this.cancelQuestions();
    const current = this.current;
    if (current) {
      current.cancelled = true;
      current.quiet = true;
      this.ports.agent.cancel();
    }
    this.current = null;
    this.hideBubble();
    this.setState("processing");
    try {
      await this.ports.agent.newConversation();
    } catch (err) {
      this.showError(`開新對話失敗：${reason(err)}`);
      return;
    }
    this.tell("notice", NEW_CONVERSATION_DONE);
    this.setState("idle");
  }

  /**
   * Claude Code called ask_teacher: a 確認點 (`confirm`) or a 反問 (`ask_back`).
   * The 夥伴 shows and speaks the question and waits for the teacher's answer through the 喚醒鍵.
   * No answer in 60 s is 不同意. One question at a time: a second question waits for the first.
   */
  askTeacher(question: TeacherQuestion): Promise<TeacherAnswer> {
    return new Promise((resolve) => {
      this.waitingQuestions.push({ question, resolve });
      // While the teacher speaks to the 夥伴 (喚醒鍵 while working), the question waits for that first.
      // 聽寫 also comes first: the question waits until the paste or the failure.
      if (!this.asking && !this.teacherFirst()) this.nextQuestion();
    });
  }

  /**
   * Claude Code wants a tool that a switched-off 權限開關 covers. The 夥伴 asks it as a 確認點.
   * 同意 allows this one time (`allow_once`); anything else rejects it (`reject_once`).
   * Resolves with the chosen option id, or null when the request has no such option.
   */
  async permissionRequest(ask: PermissionAsk): Promise<string | null> {
    const answer = await this.askTeacher({ question: permissionQuestion(ask), kind: "confirm", signal: ask.signal });
    const kind = answer.kind === "agree" ? "allow_once" : "reject_once";
    return ask.options.find((o) => o.kind === kind)?.optionId ?? null;
  }

  private nextQuestion() {
    const next = this.waitingQuestions.shift();
    if (!next) return;
    const { question, resolve } = next;
    if (question.signal?.aborted) {
      resolve({ kind: "disagree", reason: "cancelled" });
      this.nextQuestion();
      return;
    }
    const busy = this.state === "processing" || this.state === "listening" || this.state === "confirming";
    const onAbort = () => this.endQuestion({ kind: "disagree", reason: "cancelled" });
    this.asking = { question, resolve, timer: null, after: busy ? "processing" : "idle", onAbort };
    question.signal?.addEventListener("abort", onAbort, { once: true });
    this.poseQuestion(question.question);
  }

  /** Show and speak the question (always, also in 隱私模式), then wait up to 60 s. */
  private poseQuestion(text: string) {
    const open = this.asking;
    if (!open) return;
    this.setState("confirming");
    this.tell("question", text, ANSWER_TIMEOUT_MS);
    open.timer = this.ports.clock.setTimeout(() => {
      open.timer = null;
      this.endQuestion({ kind: "disagree", reason: "timeout" });
    }, ANSWER_TIMEOUT_MS);
  }

  /** The teacher starts to answer: the 60 s wait stops while the 夥伴 listens. */
  private startAnswer() {
    const open = this.asking;
    if (open && open.timer !== null) this.ports.clock.clearTimeout(open.timer);
    if (open) open.timer = null;
    this.answering = true;
    this.startListening();
  }

  private async recordedAnswer(recording: Recording) {
    this.answering = false;
    const text = await this.heardText(recording);
    const open = this.asking;
    if (!open) {
      // The question ended (cancelled) while the teacher spoke.
      this.resume(this.afterAnswer);
      return;
    }
    const verdict = open.question.kind === "ask_back" ? (text ? "reply" : "unclear") : classifyAnswer(text);
    if (verdict !== "unclear" && this.current) this.answered(this.current, text);
    if (verdict === "agree") this.endQuestion({ kind: "agree" });
    else if (verdict === "disagree") this.endQuestion({ kind: "disagree", reason: "said" });
    else if (verdict === "reply") this.endQuestion({ kind: "reply", text });
    else this.poseQuestion(NOT_CLEAR + open.question.question); // ask again, do not guess
  }

  /** The text of a short answer. A short recording or a failed transcription gives "": not understood. */
  private async heardText(recording: Recording): Promise<string> {
    if (this.nothingToTranscribe(recording)) return "";
    return this.transcribe(recording).catch(() => "");
  }

  /** An accidental click, no microphone, or a recording with no sound: nothing to transcribe. */
  private nothingToTranscribe(recording: Recording): boolean {
    return this.listenMs < MIN_RECORDING_MS || recording.data.byteLength < MIN_RECORDING_BYTES;
  }

  /**
   * The words of the last listening. For a 指令 the open window names help the transcription;
   * 聽寫 uses its own prompt and marks the request. Rejects when it fails.
   */
  private async transcribe(recording: Recording, dictation = false): Promise<string> {
    const audio = { audio: recording.data, mime: recording.mime };
    const request = dictation
      ? { ...audio, prompt: DICTATION_PROMPT, dictation: true as const }
      : { ...audio, prompt: transcriptionPrompt(await this.windowsDuringListen) };
    return (await this.ports.transcriber.transcribe(request)).trim();
  }

  /** Start 聽寫: the same listening as for a 指令, with its own look and a longer limit. */
  private startDictation() {
    this.dictationAfter = this.state === "processing" || this.state === "starting" ? this.state : "idle";
    this.dictating = true;
    this.startListening("dictating", MAX_DICTATION_MS);
  }

  /**
   * The audio of a 聽寫: transcribe it and paste the text exactly as the transcriber returns it.
   * Nothing goes to Claude Code or into the 指令紀錄, and nothing is spoken.
   */
  private async recordedDictation(recording: Recording) {
    if (this.nothingToTranscribe(recording)) {
      const why = this.listening.micFailed ? "microphone failed" : this.listenMs < MIN_RECORDING_MS ? "recording too short" : "no sound";
      return this.dictationFailed(why);
    }
    let text: string;
    try {
      text = await this.transcribe(recording, true);
    } catch (err) {
      return this.dictationFailed(`transcription failed: ${reason(err)}`);
    }
    if (!text) return this.dictationFailed("empty transcription");
    try {
      await this.ports.paste.paste(text);
    } catch (err) {
      return this.dictationFailed(`paste failed: ${reason(err)}`);
    }
    this.dictating = false;
    this.dictationDone();
  }

  /** The 聽寫 ended: go back to the state before it. In processing the bubble shows the work of the 指令 again. */
  private dictationDone() {
    const waiting = this.whenDictationEnds;
    this.whenDictationEnds = [];
    this.resume(this.dictationAfter);
    if (waiting.length === 0) return this.resumeQuestions();
    for (const then of waiting) void then();
  }

  /** Do this after the 聽寫 ends, in place of going back to the state before it. */
  private afterDictation(then: () => unknown) {
    this.whenDictationEnds.push(then);
  }

  /** A failed 聽寫: paste nothing, say nothing, show the short failure look. The log gets the reason, never the words. */
  private dictationFailed(why: string) {
    // With nothing under it, a new listening can start during the failure look.
    // With a 指令 or the start of Claude Code under it, the 聽寫 lasts until the look ends.
    this.dictating = this.dictationAfter !== "idle" || this.whenDictationEnds.length > 0;
    this.ports.log?.(`dictation failed: ${why}`);
    this.hideBubble();
    this.setState("dictation-failed");
    this.bubbleTimer = this.ports.clock.setTimeout(() => {
      this.bubbleTimer = null;
      this.dictating = false;
      this.dictationDone();
    }, DICTATION_FAILED_MS);
  }

  private endQuestion(answer: TeacherAnswer) {
    const open = this.asking;
    if (!open) return;
    this.asking = null;
    if (open.timer !== null) this.ports.clock.clearTimeout(open.timer);
    open.question.signal?.removeEventListener("abort", open.onAbort);
    this.afterAnswer = open.after;
    // While the teacher still speaks, recordedAnswer() sets the state when the audio arrives.
    if (!this.answering) {
      this.hideBubble();
      this.resume(open.after);
    }
    open.resolve(answer);
    this.nextQuestion();
  }

  /** The 指令紀錄: the recent 指令, newest first. */
  history(): CommandRecord[] {
    return this.commands.list();
  }

  /**
   * Open the microphone for a 指令 or an answer (`listening`), or for 聽寫 (`dictating`).
   * The microphone must not record the 夥伴's own voice.
   */
  private startListening(state: "listening" | "dictating" = "listening", limitMs = MAX_LISTEN_MS) {
    this.voice.stop();
    this.hideBubble();
    this.setState(state);
    const listening: Listening = { micReadyAt: null, micFailed: false };
    this.listening = listening;
    const isCurrentListening = () => this.listening === listening && this.state === state;
    // Only the 指令 prompt uses the window names.
    this.windowsDuringListen = state === "listening" ? this.ports.windows.list().catch(() => []) : Promise.resolve([]);
    // The start cue sounds when the microphone records, so the teacher does not speak into a closed microphone.
    this.ports.recorder.start({
      ready: () => {
        if (!isCurrentListening() || listening.micReadyAt !== null) return;
        listening.micReadyAt = this.ports.clock.now();
        this.ports.view.playCue("start");
      },
      failed: () => {
        if (!isCurrentListening()) return;
        listening.micFailed = true;
        this.stopListening();
      },
    });
    this.listenLimitTimer = this.ports.clock.setTimeout(() => {
      this.listenLimitTimer = null;
      if (!isCurrentListening()) return;
      // After the whole limit the microphone still did not open: it hangs.
      if (listening.micReadyAt === null) listening.micFailed = true;
      this.stopListening();
    }, limitMs);
  }

  private stopListening() {
    if (this.listenLimitTimer !== null) this.ports.clock.clearTimeout(this.listenLimitTimer);
    this.listenLimitTimer = null;
    const readyAt = this.listening.micReadyAt;
    this.listenMs = readyAt === null ? 0 : this.ports.clock.now() - readyAt;
    this.ports.recorder.stop();
    // No start cue sounded before the microphone opened, so no stop cue either.
    if (readyAt !== null) this.ports.view.playCue("stop");
    this.setState("processing");
  }

  /** 出錯. An error from outside uses kind `error`; a fixed sentence of the 夥伴 itself (`notice`) is also spoken. */
  private showError(message: string, kind: "error" | "notice" = "error") {
    this.setState("error");
    this.tell(kind, message, ERROR_MS, () => this.setState("idle"));
  }

  /** Show the bubble. It hides itself after `ms`; with null it stays until the next bubble. */
  private showBubble(text: string, ms: number | null, then?: () => void) {
    this.hideBubble();
    this.ports.view.showBubble(text);
    if (ms === null) return;
    this.bubbleTimer = this.ports.clock.setTimeout(() => {
      this.bubbleTimer = null;
      this.ports.view.hideBubble();
      then?.();
    }, ms);
  }

  private hideBubble() {
    if (this.bubbleTimer !== null) this.ports.clock.clearTimeout(this.bubbleTimer);
    this.bubbleTimer = null;
    this.ports.view.hideBubble();
  }

  private setState(state: BuddyState) {
    const message = state === "idle" ? this.lostKeys.shift() : undefined;
    if (message !== undefined) {
      return this.showError(message, "notice");
    }
    this.state = state;
    this.ports.view.setState(state);
  }
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
