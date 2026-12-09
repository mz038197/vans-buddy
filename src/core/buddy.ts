import type { BuddyPorts, BuddyState, OpenWindow, Sentence } from "./ports";
import { CommandHistory, type CommandRecord } from "./history";
import { transcriptionPrompt } from "./vocabulary";
import { DEFAULT_HEARD_WORDS, sortHeard, withoutCallWord, type HeardWords } from "./heard";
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
import { ownSentence, TEXT } from "./text";
import { DEFAULT_LANGUAGE, needsTranslation, type BuddyLanguage } from "./language";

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
  /** The 夥伴語言 that the 指令 started with. A change during the 指令 applies to the next one. */
  language: BuddyLanguage;
}

/** A question and the language that it is in: 繁體中文 for the 夥伴's own questions, the 夥伴語言 of the 指令 for Claude Code's. */
interface AskedQuestion {
  question: TeacherQuestion;
  language: BuddyLanguage;
  resolve(answer: TeacherAnswer): void;
  readBy: AnswerReader;
}

/**
 * Who reads an answer to a 確認點. `claude-code`: Claude Code gets the words as heard (ask_teacher).
 * `buddy`: the 夥伴 sorts the answer into 同意 or 不同意, because Claude Code does not read it
 * (a permission request, 換指令).
 */
type AnswerReader = "claude-code" | "buddy";

/** The question that waits for the teacher (確認中). */
interface OpenQuestion extends AskedQuestion {
  timer: unknown;
  /** The state to go back to after the answer. */
  after: BuddyState;
  onAbort(): void;
}

/** A finished recording from the microphone. */
export interface Recording { data: Uint8Array; mime: string }

/** The microphone and the 夥伴語言 of one listening. */
interface Listening {
  /** When the microphone opened; null until it opens. */
  micReadyAt: number | null;
  /** The microphone did not open, or it did not open before the listening limit. */
  micFailed: boolean;
  /** The 夥伴語言 when the listening started. A change during the listening applies to the next one. */
  language: BuddyLanguage;
}

/** The last press of the 喚醒鍵. */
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
/** A listening ends by itself after this time: long enough for a full paragraph of 聽寫. */
export const MAX_LISTEN_MS = 60_000;
/** The silent failure look of a listening from rest stays this long, then the 夥伴 goes back to idle. */
export const LISTENING_FAILED_MS = 1500;
/** A 旁白 stays in the bubble until the next one or the result, but not longer than this. */
export const NARRATION_MS = 60_000;

/**
 * 夥伴核心: the state machine that holds all the behaviour of the 夥伴.
 * It gets events through its methods and acts only through the injected ports.
 */
export class Buddy {
  private state: BuddyState = "idle";
  /** The 夥伴語言 of the next listening and the next 指令. The 夥伴's own text is always 繁體中文 (TEXT). */
  private language: BuddyLanguage = DEFAULT_LANGUAGE;
  /** The last listening. The microphone events of an older listening do nothing. */
  private listening: Listening = { micReadyAt: null, micFailed: false, language: DEFAULT_LANGUAGE };
  /** How long the last listening recorded: from the open microphone to the end. 0 when it never opened. */
  private listenMs = 0;
  private windowsDuringListen: Promise<OpenWindow[]> = Promise.resolve([]);
  private bubbleTimer: unknown = null;
  private listenLimitTimer: unknown = null;
  private readonly wakeKey: KeyPress = { held: false, at: 0, startedListening: false };
  private readonly commands = new CommandHistory();
  private output: OutputOptions = { ...DEFAULT_OUTPUT };
  private asking: OpenQuestion | null = null;
  private waitingQuestions: AskedQuestion[] = [];
  /** The current listening is the answer to a question, not a new 指令. */
  private answering = false;
  private afterAnswer: BuddyState = "idle";
  private current: RunningCommand | null = null;
  /** The current listening (and its transcription) is the teacher's word while a 指令 runs. */
  private interrupting = false;
  /**
   * A listening from rest runs: from its start until the 指令 starts, the paste, or the end of the failure look.
   * The 呼叫詞 decides if it is a 指令 or 聽寫 (一種聽取, ADR 0006).
   */
  private hearing = false;
  /** Where the start of Claude Code is. Without start() (tests), Claude Code counts as ready. */
  private claudeCode: "starting" | "ready" | "failed" = "ready";
  /** How the start of Claude Code ended, when it ended during a listening from rest: it shows after that. */
  private startEnd: (() => void) | null = null;
  /** The 呼叫詞 and the 結尾口令 of the next listening. */
  private heardWords: HeardWords = DEFAULT_HEARD_WORDS;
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

  /**
   * The teacher changed the 夥伴語言. It applies to the next listening; the 夥伴 does not restart.
   * A listening keeps the 夥伴語言 that it started with.
   */
  languageChanged(language: BuddyLanguage): void {
    this.language = language;
  }

  /** The teacher changed the 呼叫詞 or the 結尾口令. They apply to the next listening; the 夥伴 does not restart. */
  heardWordsChanged(words: HeardWords): void {
    this.heardWords = words;
  }

  /** The teacher clicked the 夥伴 picture (or pressed the 耳機鍵 once). */
  click(): void {
    this.press();
  }

  /**
   * One press of the picture, the 喚醒鍵 or the 耳機鍵. There is one listening (一種聽取):
   * at a question it is the answer, while a 指令 runs it is 插話, else the 呼叫詞 decides after it ends.
   * Returns true when it started a listening.
   */
  private press(): boolean {
    if (this.state === "confirming") this.startAnswer();
    else if (this.canInterrupt()) this.startInterrupt();
    else if (this.resting() || (this.state === "starting" && !this.hearing)) {
      this.hearing = true;
      this.startListening();
    } else {
      if (this.state === "listening") this.stopListening();
      return false;
    }
    return true;
  }

  /** Idle, or showing an error or a failed listening: a new listening can start. */
  private resting() {
    if (this.hearing) return false;
    return this.state === "idle" || this.state === "error" || this.state === "listening-failed";
  }

  /** The teacher pressed the 喚醒鍵. */
  wakeKeyDown(): void {
    this.keyDown(this.wakeKey, () => this.press());
  }

  /** The teacher released the 喚醒鍵. */
  wakeKeyUp(): void {
    this.keyUp(this.wakeKey);
  }

  /** A key went down. `act` does what the press does and returns true when it started a listening. */
  private keyDown(key: KeyPress, act: () => boolean) {
    if (key.held) return; // auto-repeat while the key is held
    key.held = true;
    key.at = this.ports.clock.now();
    key.startedListening = act();
  }

  /** A key went up. A press that started this listening and was held long enough is 按住說話: the release ends it. */
  private keyUp(key: KeyPress) {
    key.held = false;
    const held = this.ports.clock.now() - key.at;
    if (this.state === "listening" && key.startedListening && held > HOLD_TO_TALK_MS) this.stopListening();
    key.startedListening = false;
  }

  /**
   * The recorder heard the teacher speak and then stay quiet for a short time (說完自動結束;
   * the 夥伴 page measures it, see SPEECH_END_SILENCE_MS in renderer/buddy.js).
   * It ends a listening that a click started. A held 喚醒鍵 (按住說話) ends only on release.
   */
  speechEnded(): void {
    if (this.state !== "listening" || this.wakeKey.held) return;
    this.stopListening();
  }

  /**
   * The 喚醒鍵 hook stopped without a reason from the 夥伴. The 夥伴 shows 出錯 and says why.
   * While it works on something, the error waits until it goes back to idle.
   */
  wakeKeyLost(): void {
    this.keyLost(TEXT.wakeKeyLost);
  }

  /**
   * The 耳機鍵 helper stopped without stop(). Same as wakeKeyLost(): the 夥伴 shows 出錯 and says why,
   * and while it works on something, the error waits until it goes back to idle.
   */
  earphoneKeyLost(): void {
    this.keyLost(TEXT.earphoneKeyLost);
  }

  private keyLost(message: string) {
    if (!this.lostKeys.includes(message)) this.lostKeys.push(message);
    if (this.resting()) this.setState("idle");
  }

  /** The recorder delivered the audio of the last listening. */
  async recorded(recording: Recording): Promise<void> {
    if (this.state !== "processing") return;
    if (this.answering) return this.recordedAnswer(recording);
    if (this.interrupting) return this.recordedInterrupt(recording);
    if (this.hearing) return this.recordedHeard(recording);
  }

  /** Start Claude Code and open the 對話 for this run of the 夥伴. */
  async start(): Promise<void> {
    this.claudeCode = "starting";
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
      this.claudeCode = "ready";
      const error = desktopError;
      ended = error
        ? () => this.showError(TEXT.desktopUnavailable(error))
        : () => this.setState("idle");
    } catch (err) {
      this.claudeCode = "failed";
      const message = TEXT.claudeCodeFailed(reason(err));
      ended = () => this.showError(message);
    }
    // A listening from rest runs: the start shows its end after it.
    if (this.hearing) this.startEnd = ended;
    else ended();
  }

  /**
   * Show a sentence in the bubble and speak it, as 隱私模式 and the voice setting allow.
   * A 確認點 uses kind `question`: it is always shown and spoken.
   * The 夥伴's own text is 繁體中文 (ownSentence); what Claude Code says is in the 夥伴語言 of the 指令.
   */
  private tell(kind: MessageKind, said: Sentence | Sentence[], ms = BUBBLE_MS, then?: () => void) {
    const out = present(kind, said, this.output);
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
    for (const sentence of out.speak) {
      if (kind === "narration") this.voice.narrate(sentence);
      else this.voice.say(sentence);
    }
  }

  /** Send one 指令 to Claude Code, then show and speak the reply. 開新對話 never goes to Claude Code. */
  private async runCommand(text: string): Promise<void> {
    if (isNewConversation(text)) return this.newConversation();
    const clock = this.ports.clock;
    const language = this.language; // A 指令 keeps the 夥伴語言 it started with.
    const record = this.commands.begin(text, clock.now());
    const current: RunningCommand = {
      record, cancelled: false, next: null, quiet: false, narration: null, teacherWords: text, language,
    };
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
        }, language)
      ).trim();
    } catch (err) {
      failure = reason(err);
    }
    record.finishedAt = clock.now();
    if (this.current === current) this.current = null;
    if (current.cancelled) record.error = TEXT.cancelled;
    else if (failure !== null) record.error = failure;
    else record.result = reply || TEXT.emptyResult;
    return this.commandEnded(current, reply, failure);
  }

  /** Show and speak how the 指令 ended. The 指令紀錄 already has it. */
  private async commandEnded(current: RunningCommand, reply: string, failure: string | null): Promise<void> {
    if (current.cancelled) {
      if (current.next !== null) return this.runCommand(current.next);
      if (current.quiet) return;
      this.tell("notice", ownSentence(TEXT.stopped));
      this.setState("idle");
      return;
    }
    // The teacher talks to the 夥伴 now (喚醒鍵 while working): do not cover it. The 指令紀錄 keeps the result.
    if (this.interrupting || this.state !== "processing") return this.commandEndedMeanwhile();
    if (failure !== null) {
      this.voice.stop();
      return this.showError(TEXT.claudeCodeError(failure));
    }
    // Claude Code said nothing after its last tool call: the 夥伴 says its own 「完成了。」.
    this.tell("result", reply ? { text: reply, language: current.language } : ownSentence(TEXT.emptyResult));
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
    this.tell("narration", { text, language: current.language }, NARRATION_MS);
  }

  /**
   * While a 指令 runs, the bubble shows its newest 旁白, or before the first 旁白 the teacher's newest words.
   * Those words stay until the first 旁白 comes; they do not hide after BUBBLE_MS.
   */
  private showWork(current: RunningCommand) {
    const before = current.narration === null;
    const shown = before
      ? present("transcript", { text: current.teacherWords, language: current.language }, this.output).bubble
      : present("narration", { text: current.narration!, language: current.language }, this.output).bubble;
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
   * The teacher talks to the 夥伴 while a 指令 runs (插話).
   * That comes first: the 旁白, the questions and a new interruption of the 指令 wait for it.
   */
  private teacherFirst() {
    return this.interrupting;
  }

  /** The teacher pressed the 喚醒鍵 while a 指令 runs: listen. The 指令 goes on meanwhile. */
  private startInterrupt() {
    this.interrupting = true;
    this.startListening();
  }

  /**
   * 「停」 cancels, 「繼續」 does nothing, anything else asks first, then replaces the 指令.
   * 插話 needs no 呼叫詞; when the teacher says one anyway (「夥伴，停」), it does not count.
   */
  private async recordedInterrupt(recording: Recording) {
    const text = this.withoutCallWord(await this.heardText(recording));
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
    const answer = await this.ask({ question: TEXT.switchQuestion, kind: "confirm" }, DEFAULT_LANGUAGE, "buddy");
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
    if (this.state === "starting") return this.tell("notice", ownSentence(TEXT.stillStarting));
    if (this.state === "listening" || this.hearing) return; // the teacher speaks now: that comes first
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
      this.showError(TEXT.newConversationFailed(reason(err)));
      return;
    }
    this.tell("notice", ownSentence(TEXT.newConversationDone));
    this.setState("idle");
  }

  /**
   * Claude Code called ask_teacher: a 確認點 (`confirm`) or a 反問 (`ask_back`).
   * The 夥伴 shows and speaks the question and waits for the teacher's answer through the 喚醒鍵.
   * No answer in 60 s is 不同意. One question at a time: a second question waits for the first.
   */
  askTeacher(question: TeacherQuestion): Promise<TeacherAnswer> {
    return this.ask(question, this.current?.language ?? this.language, "claude-code");
  }

  /** Ask a question in `language`. One question at a time: a second question waits for the first. */
  private ask(question: TeacherQuestion, language: BuddyLanguage, readBy: AnswerReader): Promise<TeacherAnswer> {
    return new Promise((resolve) => {
      this.waitingQuestions.push({ question, language, resolve, readBy });
      // While the teacher speaks to the 夥伴 (插話), the question waits for that first.
      if (!this.asking && !this.teacherFirst()) this.nextQuestion();
    });
  }

  /**
   * Claude Code wants a tool that a switched-off 權限開關 covers. The 夥伴 asks it as a 確認點.
   * 同意 allows this one time (`allow_once`); anything else rejects it (`reject_once`).
   * Resolves with the chosen option id, or null when the request has no such option.
   */
  async permissionRequest(ask: PermissionAsk): Promise<string | null> {
    const answer = await this.ask({ question: permissionQuestion(ask), kind: "confirm", signal: ask.signal }, DEFAULT_LANGUAGE, "buddy");
    const kind = answer.kind === "agree" ? "allow_once" : "reject_once";
    return ask.options.find((o) => o.kind === kind)?.optionId ?? null;
  }

  private nextQuestion() {
    const next = this.waitingQuestions.shift();
    if (!next) return;
    const { question, language, resolve, readBy } = next;
    if (question.signal?.aborted) {
      resolve({ kind: "disagree", reason: "cancelled" });
      this.nextQuestion();
      return;
    }
    const busy = this.state === "processing" || this.state === "listening" || this.state === "confirming";
    const onAbort = () => this.endQuestion({ kind: "disagree", reason: "cancelled" });
    this.asking = { question, language, resolve, readBy, timer: null, after: busy ? "processing" : "idle", onAbort };
    question.signal?.addEventListener("abort", onAbort, { once: true });
    this.poseQuestion();
  }

  /**
   * Show and speak the open question (always, also in 隱私模式), then wait up to 60 s.
   * `again`: the 夥伴 did not understand the answer, so 「我沒聽清楚。」 comes first. It is the 夥伴's own text:
   * in a question of another language, the voice speaks it as a 繁體中文 sentence of its own (present).
   */
  private poseQuestion(again = false) {
    const open = this.asking;
    if (!open) return;
    this.setState("confirming");
    const asked: Sentence = { text: open.question.question, language: open.language };
    this.tell("question", again ? [ownSentence(NOT_CLEAR), asked] : asked, ANSWER_TIMEOUT_MS);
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

  /**
   * The audio of an answer. `answering` stays true until the answer is read: while the transcription and the
   * model work, a cancel does not change the state, and a press does not start a 插話.
   */
  private async recordedAnswer(recording: Recording) {
    const open = this.asking;
    const heard = await this.heardText(recording);
    const text = open ? this.answerText(open, heard) : "";
    const answer = open && this.asking === open ? await this.readAnswer(open, text) : null;
    this.answering = false;
    if (!open || this.asking !== open) {
      // The question ended (cancelled) while the teacher spoke or while the model read the answer.
      // When the next question is open, it set its own state.
      if (!this.asking) this.resume(this.afterAnswer);
      return;
    }
    if (!answer) return this.poseQuestion(true); // ask again, do not guess
    if (this.current) this.answered(this.current, text);
    this.endQuestion(answer);
  }

  /**
   * The words of an answer. A 反問 answer is free text: Claude Code gets it as heard. A 確認點 answer needs no
   * 呼叫詞; when the teacher says one anyway (「夥伴，好」), it does not count.
   */
  private answerText(open: OpenQuestion, heard: string): string {
    return open.question.kind === "ask_back" ? heard : this.withoutCallWord(heard);
  }

  /**
   * The answer to the open question, or null when the 夥伴 does not understand it.
   * Claude Code reads the words of its own questions, so a word list does not lose a natural answer.
   * Claude Code does not read a 確認點 of the 夥伴's own (a permission request, 換指令). The model judges it.
   * When the model fails, the word list judges it.
   */
  private async readAnswer(open: OpenQuestion, text: string): Promise<TeacherAnswer | null> {
    if (!text) return null;
    if (open.question.kind === "ask_back") return { kind: "reply", text };
    if (open.readBy === "claude-code") return { kind: "confirm_reply", text };
    const verdict = await this.ports.answerJudge.judge(open.question.question, text).catch((err) => {
      this.ports.log?.(`answer judge failed: ${reason(err)}`);
      return classifyAnswer(text);
    });
    if (verdict === "agree") return { kind: "agree" };
    if (verdict === "disagree") return { kind: "disagree", reason: "said" };
    return null;
  }

  /** The heard text without a 呼叫詞 at its start (插話, 確認點), or the text as heard when it has none. */
  private withoutCallWord(heard: string): string {
    return withoutCallWord(heard, this.heardWords) ?? heard;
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
   * The words of the last listening, with the one prompt of every listening (呼叫詞 and open windows),
   * in the 夥伴語言 that the listening started with.
   * `fromRest`: the audio of a listening from rest; its words must not be logged. Rejects when it fails.
   */
  private async transcribe(recording: Recording, fromRest = false): Promise<string> {
    const { language } = this.listening;
    const prompt = transcriptionPrompt(language, this.heardWords.callWords, await this.windowsDuringListen);
    const request = { audio: recording.data, mime: recording.mime, prompt, language, ...(fromRest ? { fromRest: true as const } : {}) };
    return (await this.ports.transcriber.transcribe(request)).trim();
  }

  /**
   * The audio of a listening from rest. A 呼叫詞 at the start makes it a 指令. Anything else is 聽寫:
   * the 夥伴 pastes it in the 夥伴語言 that the listening started with. The 呼叫詞 and the 結尾口令 count in the
   * words as heard. The 夥伴 translates only the text between them, and only when it is not in the 夥伴語言 yet.
   * 聽寫 does not go to Claude Code or into the 指令紀錄, and nothing is spoken, except when the translation fails.
   */
  private async recordedHeard(recording: Recording) {
    const { language } = this.listening; // Read it now: a new listening can replace this.listening later.
    if (this.nothingToTranscribe(recording)) {
      const why = this.listening.micFailed ? "microphone failed" : this.listenMs < MIN_RECORDING_MS ? "recording too short" : "no sound";
      return this.listeningFailed(why);
    }
    let text: string;
    try {
      text = await this.transcribe(recording, true);
    } catch (err) {
      return this.listeningFailed(`transcription failed: ${reason(err)}`);
    }
    const heard = sortHeard(text, this.heardWords);
    if (heard.kind === "nothing") return this.listeningFailed(text ? "only the call word" : "empty transcription");
    if (heard.kind === "command") return this.commandHeard(heard.text);
    if (heard.kind === "discard") return this.hearingDone();
    const { text: pasteText, failed } = await this.inLanguage(heard.text, language);
    try {
      await this.ports.paste.paste(pasteText, heard.end);
    } catch (err) {
      return this.listeningFailed(`paste failed: ${reason(err)}`);
    }
    this.hearingDone();
    if (failed) this.tell("notice", ownSentence(TEXT.translationFailed));
  }

  /**
   * The text of a 聽寫 in `language`. When the translation fails or takes too long, the text as heard, so the
   * teacher's words do not get lost. The log gets the reason, never the words.
   */
  private async inLanguage(text: string, language: BuddyLanguage): Promise<{ text: string; failed: boolean }> {
    if (!needsTranslation(text, language)) return { text, failed: false };
    try {
      return { text: await this.ports.translator.translate(text, language), failed: false };
    } catch (err) {
      this.ports.log?.(`translation failed: ${reason(err)}`);
      return { text, failed: true };
    }
  }

  /** The teacher said a 指令 after a listening from rest. While Claude Code starts, the 夥伴 only says so. */
  private commandHeard(text: string) {
    const end = this.endHearing();
    if (this.claudeCode === "starting") {
      this.setState("starting");
      return this.tell("notice", ownSentence(TEXT.stillStarting));
    }
    if (end && this.claudeCode === "failed") return end();
    return this.runCommand(text);
  }

  /** The listening from rest ended without a 指令: show how the start of Claude Code ended, or go back. */
  private hearingDone() {
    const end = this.endHearing();
    if (end) return end();
    this.setState(this.claudeCode === "starting" ? "starting" : "idle");
  }

  /** End the listening from rest. Returns the waiting end of the Claude Code start, if any, and clears it. */
  private endHearing(): (() => void) | null {
    this.hearing = false;
    const end = this.startEnd;
    this.startEnd = null;
    return end;
  }

  /**
   * A failed listening from rest: paste nothing, say nothing, show the short failure look.
   * The log gets the reason, never the words.
   */
  private listeningFailed(why: string) {
    // At rest, a new listening can start during the failure look. While Claude Code starts (or its end
    // waits to show), the listening lasts until the look ends.
    this.hearing = this.claudeCode === "starting" || this.startEnd !== null;
    this.ports.log?.(`listening failed: ${why}`);
    this.hideBubble();
    this.setState("listening-failed");
    this.bubbleTimer = this.ports.clock.setTimeout(() => {
      this.bubbleTimer = null;
      this.hearingDone();
    }, LISTENING_FAILED_MS);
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
   * Open the microphone. There is one listening and one look (`listening`) for all of them.
   * The microphone must not record the 夥伴's own voice.
   */
  private startListening() {
    this.voice.stop();
    this.hideBubble();
    this.setState("listening");
    const listening: Listening = { micReadyAt: null, micFailed: false, language: this.language };
    this.listening = listening;
    const isCurrentListening = () => this.listening === listening && this.state === "listening";
    this.windowsDuringListen = this.ports.windows.list().catch(() => []);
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
    }, MAX_LISTEN_MS);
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
    this.tell(kind, ownSentence(message), ERROR_MS, () => this.setState("idle"));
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
