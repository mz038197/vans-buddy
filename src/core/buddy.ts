import type { BuddyPorts, BuddyState, OpenWindow } from "./ports";
import { CommandHistory, type CommandRecord } from "./history";
import { transcriptionPrompt } from "./vocabulary";
import { DEFAULT_OUTPUT, present, type MessageKind, type OutputOptions } from "./presentation";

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

  constructor(private readonly ports: BuddyPorts) {}

  /** The teacher changed 隱私模式 or the voice setting. It applies to the next output. */
  settingsChanged(patch: Partial<OutputOptions>): void {
    this.output = { ...this.output, ...patch };
  }

  /** The teacher clicked the 夥伴 picture. */
  click(): void {
    if (this.state === "starting") this.tell("notice", STILL_STARTING);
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

  /** The recorder delivered the audio of the last listening. */
  async recorded(recording: Recording): Promise<void> {
    if (this.state !== "processing") return;
    if (this.listenMs < MIN_RECORDING_MS || recording.data.byteLength === 0) {
      this.setState("idle");
      return;
    }
    let text: string;
    try {
      const prompt = transcriptionPrompt(await this.windowsDuringListen);
      text = (await this.ports.transcriber.transcribe({ audio: recording.data, mime: recording.mime, prompt })).trim();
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
    if (out.speak !== null) this.ports.speech.speak(out.speak);
  }

  /** Send one 指令 to Claude Code, then show and speak the reply. */
  private async runCommand(text: string) {
    const clock = this.ports.clock;
    const record = this.commands.begin(text, clock.now());
    this.tell("transcript", text);
    let reply: string;
    try {
      reply = (await this.ports.agent.prompt(text, (step) => record.steps.push({ title: step.title, at: clock.now() }))).trim();
    } catch (err) {
      record.finishedAt = clock.now();
      record.error = reason(err);
      this.showError(`Claude Code 出錯：${record.error}`);
      return;
    }
    record.finishedAt = clock.now();
    record.result = reply;
    this.tell("result", reply);
    this.setState("idle");
  }

  /** The 指令紀錄: the recent 指令, newest first. */
  history(): CommandRecord[] {
    return this.commands.list();
  }

  private startListening() {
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

  private showError(message: string) {
    this.setState("error");
    this.tell("error", message, ERROR_MS, () => this.setState("idle"));
  }

  private showBubble(text: string, ms: number, then?: () => void) {
    this.hideBubble();
    this.ports.view.showBubble(text);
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
    this.state = state;
    this.ports.view.setState(state);
  }
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
