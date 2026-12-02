import type { BuddyPorts, BuddyState, OpenWindow } from "./ports";
import { CommandHistory, type CommandRecord } from "./history";
import { transcriptionPrompt } from "./vocabulary";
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

/** The 指令 that Claude Code works on now. */
interface RunningCommand {
  record: CommandRecord;
  /** The 夥伴 sent ACP cancel for this 指令. */
  cancelled: boolean;
  /** The 指令 to run after the cancel ends (換指令). */
  next: string | null;
  /** 開新對話 cancelled it: say nothing when it ends. */
  quiet: boolean;
  /** The newest 旁白 of the 指令, or null before the first one. */
  narration: string | null;
}

/** What the voice speaks now and what waits. stopVoice() replaces the whole queue. */
interface VoiceQueue {
  /** The sentence that speaks now, or null. */
  sounding: string | null;
  /** The newest 旁白 that waits, or null. */
  narration: string | null;
  /** Results and questions that wait for the current sentence. */
  sentences: string[];
}

const newVoiceQueue = (): VoiceQueue => ({ sounding: null, narration: null, sentences: [] });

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

/** Recordings shorter than this are an accidental click: skip them. */
export const MIN_RECORDING_MS = 500;
/** A normal bubble hides itself after this time. */
export const BUBBLE_MS = 5000;
/** An error stays on screen for this time, then the 夥伴 goes back to idle. */
export const ERROR_MS = 8000;
/** A 喚醒鍵 press held longer than this is push-to-talk: the release ends the listening. */
export const HOLD_TO_TALK_MS = 400;
/** A listening ends by itself after this time. */
export const MAX_LISTEN_MS = 15_000;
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
/** The 確認點 before a new 指令 replaces the running one. */
export const SWITCH_QUESTION = "要中止目前的工作，改做新的指令嗎？";

/**
 * 夥伴核心: the state machine that holds all the behaviour of the 夥伴.
 * It gets events through its methods and acts only through the injected ports.
 */
export class Buddy {
  private state: BuddyState = "idle";
  private listenStartedAt = 0;
  private listenMs = 0;
  private windowsDuringListen: Promise<OpenWindow[]> = Promise.resolve([]);
  private bubbleTimer: unknown = null;
  private listenLimitTimer: unknown = null;
  private wakeKeyHeld = false;
  private pressAt = 0;
  private pressStartedListening = false;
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
  private switches: PermissionSwitches = { ...DEFAULT_PERMISSION_SWITCHES };
  /** The 喚醒鍵 error that waits for the next idle, or null. */
  private lostWakeKey: string | null = null;
  private voice = newVoiceQueue();

  constructor(private readonly ports: BuddyPorts) {}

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
    else if (this.state === "idle" || this.state === "error") this.startListening();
    else if (this.state === "listening") this.stopListening();
  }

  /** The teacher pressed the 喚醒鍵. */
  wakeKeyDown(): void {
    if (this.wakeKeyHeld) return; // auto-repeat while the key is held
    this.wakeKeyHeld = true;
    this.pressAt = this.ports.clock.now();
    this.pressStartedListening = false;
    if (this.state === "starting") {
      this.tell("notice", STILL_STARTING);
    } else if (this.state === "confirming") {
      this.startAnswer();
      this.pressStartedListening = true;
    } else if (this.canInterrupt()) {
      this.startInterrupt();
      this.pressStartedListening = true;
    } else if (this.state === "idle" || this.state === "error") {
      this.startListening();
      this.pressStartedListening = true;
    } else if (this.state === "listening") {
      this.stopListening();
    }
  }

  /** The teacher released the 喚醒鍵. */
  wakeKeyUp(): void {
    this.wakeKeyHeld = false;
    const held = this.ports.clock.now() - this.pressAt;
    if (this.state === "listening" && this.pressStartedListening && held > HOLD_TO_TALK_MS) this.stopListening();
    this.pressStartedListening = false;
  }

  /**
   * The 喚醒鍵 hook stopped without a reason from the 夥伴. The 夥伴 shows 出錯 and says why.
   * While it works on something, the error waits until it goes back to idle.
   */
  wakeKeyLost(): void {
    this.lostWakeKey = WAKE_KEY_LOST;
    if (this.state === "idle" || this.state === "error") this.setState("idle");
  }

  /** The recorder delivered the audio of the last listening. */
  async recorded(recording: Recording): Promise<void> {
    if (this.state !== "processing") return;
    if (this.answering) return this.recordedAnswer(recording);
    if (this.interrupting) return this.recordedInterrupt(recording);
    if (this.tooShort(recording)) {
      // A long listening with no sound data means the microphone failed, not an accidental click.
      if (this.listenMs >= MIN_RECORDING_MS) this.tell("notice", NO_SOUND);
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
    try {
      await this.ports.agent.start();
    } catch (err) {
      this.showError(`Claude Code 連線失敗：${reason(err)}`);
      return;
    }
    if (desktopError) this.showError(`agent-desktop 無法使用，夥伴不能操作畫面：${desktopError}`);
    else this.setState("idle");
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
    if (out.speak !== null) this.say(out.speak, kind === "narration");
  }

  /**
   * The voice queue. One sentence speaks at a time; a sentence is never cut by the next one.
   * A 旁白 waits in the one 旁白 place: a newer 旁白 replaces the waiting one.
   * Any other sentence (a result, a question) drops the waiting 旁白 and waits for the current sentence.
   */
  private say(text: string, narration: boolean) {
    if (narration) {
      if (this.voice.sounding !== null) {
        this.voice.narration = text;
        return;
      }
    } else {
      this.voice.narration = null;
      if (this.voice.sounding !== null) {
        // The same sentence does not pile up, for example 「我還在準備」 after each 喚醒鍵 press.
        if (this.voice.sounding !== text && !this.voice.sentences.includes(text)) this.voice.sentences.push(text);
        return;
      }
    }
    this.sound(text);
  }

  private sound(text: string) {
    const voice = this.voice;
    voice.sounding = text;
    void this.ports.speech.speak(text).then(() => {
      if (this.voice !== voice) return; // stopped: the old queue is gone
      voice.sounding = null;
      let next = voice.sentences.shift();
      if (next === undefined && voice.narration !== null) {
        next = voice.narration;
        voice.narration = null;
      }
      if (next !== undefined) this.sound(next);
    });
  }

  /** Send one 指令 to Claude Code, then show and speak the reply. 開新對話 never goes to Claude Code. */
  private async runCommand(text: string): Promise<void> {
    if (isNewConversation(text)) return this.newConversation();
    const clock = this.ports.clock;
    const record = this.commands.begin(text, clock.now());
    const current: RunningCommand = { record, cancelled: false, next: null, quiet: false, narration: null };
    this.current = current;
    this.setState("processing");
    this.showWork(current);
    let reply = "";
    let failure: string | null = null;
    try {
      this.ports.permissions?.apply(permissionRules(this.switches));
      reply = (
        await this.ports.agent.prompt(
          text,
          (step) => this.stepDone(current, step.title),
          (narration) => this.narrated(current, narration),
        )
      ).trim();
    } catch (err) {
      failure = reason(err);
    }
    record.finishedAt = clock.now();
    if (this.current === current) this.current = null;
    if (current.cancelled) {
      record.error = CANCELLED;
      if (current.next !== null) return this.runCommand(current.next);
      if (current.quiet) return;
      this.tell("notice", STOPPED);
      this.setState("idle");
      return;
    }
    if (failure !== null) record.error = failure;
    else record.result = reply;
    // The teacher talks to the 夥伴 now (喚醒鍵 while working): do not cover it. The 指令紀錄 keeps the result.
    if (this.interrupting || this.state !== "processing") return this.commandEndedMeanwhile();
    if (failure !== null) {
      this.stopVoice();
      return this.showError(`Claude Code 出錯：${failure}`);
    }
    this.tell("result", reply);
    this.setState("idle");
  }

  /** One tool call of the 指令. The 指令紀錄 keeps it; the bubble does not show it. */
  private stepDone(current: RunningCommand, title: string) {
    current.record.steps.push({ title, at: this.ports.clock.now() });
  }

  /**
   * A 旁白 of the 指令. The 指令紀錄 keeps it in order with the steps. While the 夥伴 works
   * and the teacher does not talk to it, the bubble shows it and the voice queue gets it.
   */
  private narrated(current: RunningCommand, text: string) {
    current.record.steps.push({ narration: text, at: this.ports.clock.now() });
    current.narration = text;
    if (current.cancelled || this.current !== current) return;
    if (this.interrupting || this.state !== "processing") return;
    this.tell("narration", text, NARRATION_MS);
  }

  /**
   * While a 指令 runs, the bubble shows its newest 旁白, or the 指令 itself before the first 旁白.
   * The 指令 stays until the first 旁白 comes; it does not hide after BUBBLE_MS.
   */
  private showWork(current: RunningCommand) {
    const before = current.narration === null;
    const shown = before
      ? present("transcript", current.record.text, this.output).bubble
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
    return this.state === "processing" && this.current !== null && !this.interrupting && !this.answering;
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
    this.stopVoice();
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
    if (this.state === "listening") return; // the teacher speaks now: that comes first
    this.stopVoice();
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
      if (!this.asking && !this.interrupting) this.nextQuestion();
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
    if (verdict === "agree") this.endQuestion({ kind: "agree" });
    else if (verdict === "disagree") this.endQuestion({ kind: "disagree", reason: "said" });
    else if (verdict === "reply") this.endQuestion({ kind: "reply", text });
    else this.poseQuestion(NOT_CLEAR + open.question.question); // ask again, do not guess
  }

  /** The text of a short answer. A short recording or a failed transcription gives "": not understood. */
  private async heardText(recording: Recording): Promise<string> {
    if (this.tooShort(recording)) return "";
    return this.transcribe(recording).catch(() => "");
  }

  /** An accidental click or no microphone: nothing to transcribe. */
  private tooShort(recording: Recording): boolean {
    return this.listenMs < MIN_RECORDING_MS || recording.data.byteLength === 0;
  }

  /** The words of the last listening. The open window names help the transcription. Rejects when it fails. */
  private async transcribe(recording: Recording): Promise<string> {
    const prompt = transcriptionPrompt(await this.windowsDuringListen);
    return (await this.ports.transcriber.transcribe({ audio: recording.data, mime: recording.mime, prompt })).trim();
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

  /** The microphone must not record the 夥伴's own voice. */
  private startListening() {
    this.stopVoice();
    this.hideBubble();
    this.setState("listening");
    this.listenStartedAt = this.ports.clock.now();
    this.windowsDuringListen = this.ports.windows.list().catch(() => []);
    this.ports.recorder.start();
    this.ports.view.playCue("start");
    this.listenLimitTimer = this.ports.clock.setTimeout(() => {
      this.listenLimitTimer = null;
      if (this.state === "listening") this.stopListening();
    }, MAX_LISTEN_MS);
  }

  private stopListening() {
    if (this.listenLimitTimer !== null) this.ports.clock.clearTimeout(this.listenLimitTimer);
    this.listenLimitTimer = null;
    this.listenMs = this.ports.clock.now() - this.listenStartedAt;
    this.ports.recorder.stop();
    this.ports.view.playCue("stop");
    this.setState("processing");
  }

  /** 出錯. An error from outside uses kind `error`; a fixed sentence of the 夥伴 itself (`notice`) is also spoken. */
  private showError(message: string, kind: "error" | "notice" = "error") {
    this.setState("error");
    this.tell(kind, message, ERROR_MS, () => this.setState("idle"));
  }

  /** Stop the voice at once and clear what waits in the voice queue. */
  private stopVoice() {
    this.voice = newVoiceQueue();
    this.ports.speech.stop();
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
    if (state === "idle" && this.lostWakeKey !== null) {
      const message = this.lostWakeKey;
      this.lostWakeKey = null;
      return this.showError(message, "notice");
    }
    this.state = state;
    this.ports.view.setState(state);
  }
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
