import type { BuddyPorts, BuddyState, OpenWindow } from "./ports";
import { transcriptionPrompt } from "./vocabulary";

/** A finished recording from the microphone. */
export interface Recording { data: Uint8Array; mime: string }

/** Recordings shorter than this are an accidental click: skip them. */
export const MIN_RECORDING_MS = 500;
/** A normal bubble hides itself after this time. */
export const BUBBLE_MS = 5000;
/** An error stays on screen for this time, then the 夥伴 goes back to idle. */
export const ERROR_MS = 8000;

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

  constructor(private readonly ports: BuddyPorts) {}

  /** The teacher clicked the 夥伴 picture. */
  click(): void {
    if (this.state === "idle" || this.state === "error") this.startListening();
    else if (this.state === "listening") this.stopListening();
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
      this.showError(`轉錄失敗：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (text) this.showBubble(text, BUBBLE_MS);
    this.setState("idle");
  }

  private startListening() {
    this.hideBubble();
    this.setState("listening");
    this.listenStartedAt = this.ports.clock.now();
    this.windowsDuringListen = this.ports.windows.list().catch(() => []);
    this.ports.recorder.start();
    this.ports.view.playCue("start");
  }

  private stopListening() {
    this.listenMs = this.ports.clock.now() - this.listenStartedAt;
    this.ports.recorder.stop();
    this.ports.view.playCue("stop");
    this.setState("processing");
  }

  private showError(message: string) {
    this.setState("error");
    this.showBubble(message, ERROR_MS, () => this.setState("idle"));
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
