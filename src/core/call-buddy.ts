import { BUBBLE_MS, ERROR_MS } from "./buddy";
import type { BuddyCore } from "./buddy-core";
import { CallCommands, reasonOf, type CallCommand } from "./call-commands";
import { Dispatches } from "./dispatches";
import { HANG_UP } from "./fixed-phrases";
import { forFront, frontInstructions } from "./front";
import type { CommandRecord } from "./history";
import { IdleRule } from "./idle-rule";
import { DEFAULT_LANGUAGE, type BuddyLanguage } from "./language";
import type { PermissionSwitches } from "./permissions";
import type { BuddyState, Call, CallBuddyPorts, CallEvent } from "./ports";
import type { TeacherAnswer } from "./teacher-question";
import { TEXT } from "./text";
import { Transcript } from "./transcript";

/** Where a 指令 came from: its 通話, and its 派工 in that 通話. */
interface Source { call: Call; delegation: string }
/** What the bubble shows for some seconds. */
interface Notice { text: string; error: boolean; timer: unknown }

/**
 * The 夥伴核心 of the 新版 (ADR 0008 to 0011): the teacher talks with the 前台 in a 通話, and the 大腦 does the 指令.
 * Like the old core, it gets events through its methods and acts only through the injected ports.
 */
export class CallBuddy implements BuddyCore {
  private state: BuddyState = "idle";
  private bubble: string | null = null;
  /** The 通話 that starts or goes on now, or null. */
  private call: Call | null = null;
  /** When `call` connected, or null. */
  private connectedAt: number | null = null;
  /** The 逐字稿 of `call`. */
  private transcript: Transcript | null = null;
  /** The 派工 of `call`. */
  private dispatches: Dispatches | null = null;
  /** Ends `call` when the 前台 does nothing for 20 seconds. */
  private idle: IdleRule | null = null;
  /** Shows the next second of the 通話. */
  private secondTimer: unknown = null;
  private notice: Notice | null = null;
  /** start() ran. Before it, the 夥伴 does not look as if it prepares something. */
  private started = false;
  /** The newest 旁白 of the running 指令, or the words of the teacher before the first one. */
  private work: string | null = null;
  private language: BuddyLanguage = DEFAULT_LANGUAGE;
  private readonly commands: CallCommands<Source>;

  constructor(private readonly ports: CallBuddyPorts) {
    this.commands = new CallCommands<Source>(ports, {
      onStart: (command) => this.showWork(command.record.text),
      onNarration: (command, text) => {
        this.tellFront(command.source, forFront.narration(text));
        this.showWork(text);
      },
      onEnd: (command, end) => {
        this.tellFront(command.source, end.ok ? forFront.result(end.text) : forFront.failure(end.text));
        this.work = null;
        this.show(end.text, !end.ok);
      },
    });
  }

  /** Start Claude Code. The teacher can start a 通話 before it is ready: the 指令 wait for it. */
  async start(): Promise<void> {
    this.started = true;
    this.render();
    // agent-desktop first: its MCP server goes into the new session. Without it, Claude Code still starts.
    let problem: string | null = null;
    try {
      await this.ports.desktop?.prepare();
    } catch (err) {
      problem = TEXT.desktopUnavailable(reasonOf(err));
    }
    try {
      await this.ports.agent.start();
      this.commands.begin();
    } catch (err) {
      problem = TEXT.claudeCodeFailed(reasonOf(err));
      this.commands.fail(problem);
    }
    if (problem !== null) this.show(problem, true);
    else this.render();
  }

  /** A click on the 夥伴圖案 starts a 通話. The next click ends it, or cancels it when it is not connected yet. */
  click(): void {
    if (this.call) this.endCall();
    else this.startCall();
  }

  private startCall() {
    this.clearNotice();
    // A 通話 and its 指令 keep the 夥伴語言 that the 通話 started with: nothing can give the 前台 another one.
    const { language } = this;
    const call = this.ports.call.start((event) => {
      // After its end, a 通話 can still send events. They must not touch the next 通話.
      if (this.call === call) this.callEvent(event);
    }, { instructions: frontInstructions(language) });
    this.call = call;
    const transcript = new Transcript(this.ports.clock, (sentence) => {
      if (sentence.says(HANG_UP)) this.endCall();
      else this.dispatches?.update();
    });
    this.transcript = transcript;
    const commands = new Map<string, CallCommand<Source>>();
    this.dispatches = new Dispatches(this.ports.clock, transcript, {
      onWords: (delegation, said) => {
        if (this.commands.starting) call.say(TEXT.stillStarting, delegation);
        commands.set(delegation, this.commands.add({ call, delegation }, said, language));
        this.render();
      },
      onMoreWords: (delegation, words) => {
        const command = commands.get(delegation);
        return command !== undefined && this.commands.moreWords(command, words);
      },
      onUnclear: (delegation) => call.say(TEXT.sayAgain, delegation),
      onNothing: (delegation) => call.say("", delegation),
    });
    this.idle = new IdleRule(this.ports.clock, () => this.endCall());
    this.render();
  }

  private callEvent(event: CallEvent) {
    if (event.type === "connected") {
      // The cue tells the teacher that the 前台 hears now, so it must not sound before this.
      this.ports.view.playCue("start");
      this.connectedAt = this.ports.clock.now();
      this.nextSecond();
      this.idle?.restart();
    } else if (event.type === "words") {
      this.transcript?.hear(event);
      this.dispatches?.update();
      if (event.who === "front" && event.text.trim()) this.idle?.restart();
    } else if (event.type === "sound") {
      // Only the 前台 counts. A sound of the teacher can be the lecture, noise or the speaker.
      if (event.who === "front") event.on ? this.idle?.pause("front") : this.idle?.resume("front");
    } else if (event.type === "delegation") {
      this.idle?.restart();
      this.dispatches?.add(event.id, event.atMs);
    } else this.endCall(event.problem);
  }

  /** The only way out of a 通話, so each one ends exactly one time. The 大腦 goes on. `problem`: what the teacher must know. */
  private endCall(problem?: string) {
    const call = this.call;
    this.call = null;
    this.connectedAt = null;
    this.ports.clock.clearTimeout(this.secondTimer);
    const wordsLost = this.dispatches?.close() ?? false;
    this.dispatches = null;
    this.transcript?.close();
    this.transcript = null;
    this.idle?.close();
    this.idle = null;
    void call?.end();
    if (problem !== undefined) this.show(problem, true);
    else if (wordsLost) this.show(TEXT.lastWordsLost, false);
    else this.render();
  }

  /** Give the 前台 something to say. Without a connected 通話, only the bubble tells it. */
  private tellFront({ call, delegation }: Source, text: string) {
    if (this.connectedAt !== null) this.call?.say(text, call === this.call ? delegation : undefined);
  }

  // ---- the look: it comes only from the 通話 and the 大腦, never from what the 前台 says ----

  private showWork(text: string) {
    this.work = text;
    this.render();
  }

  /** Show a text for some seconds. */
  private show(text: string, error: boolean) {
    this.clearNotice();
    const timer = this.ports.clock.setTimeout(() => {
      this.notice = null;
      this.render();
    }, error ? ERROR_MS : BUBBLE_MS);
    this.notice = { text, error, timer };
    this.render();
  }

  private clearNotice() {
    if (this.notice) this.ports.clock.clearTimeout(this.notice.timer);
    this.notice = null;
  }

  /** Show how long the 通話 is, and again at each full second. */
  private nextSecond() {
    if (this.connectedAt === null) return;
    this.render();
    const ms = this.ports.clock.now() - this.connectedAt;
    this.secondTimer = this.ports.clock.setTimeout(() => this.nextSecond(), 1000 - (ms % 1000));
  }

  private render() {
    const { state, bubble } = this.look();
    if (state !== this.state) this.ports.view.setState((this.state = state));
    if (bubble === this.bubble) return;
    this.bubble = bubble;
    if (bubble === null) this.ports.view.hideBubble();
    else this.ports.view.showBubble(bubble);
  }

  private look(): { state: BuddyState; bubble: string | null } {
    const text = this.notice?.text ?? this.work;
    if (this.connectedAt !== null) {
      const time = callTime(this.ports.clock.now() - this.connectedAt);
      return { state: "in-call", bubble: text === null ? TEXT.inCall(time) : TEXT.inCallWith(time, text) };
    }
    if (this.call) return { state: "connecting", bubble: TEXT.connecting };
    if (this.notice?.error) return { state: "error", bubble: text };
    if (this.commands.busy) return { state: "processing", bubble: text };
    return { state: this.started && this.commands.starting ? "starting" : "idle", bubble: text };
  }

  permissionsChanged(patch: Partial<PermissionSwitches>): void {
    this.commands.permissionsChanged(patch);
  }
  /** A new 夥伴語言 applies to the next 通話. */
  languageChanged(language: BuddyLanguage): void {
    this.language = language;
  }
  history(): CommandRecord[] {
    return this.commands.history();
  }

  // ---- Not in the 新版 yet. VC-341 adds the keys and the 聽寫, and VC-345 adds the questions. ----
  // Until then, the answer to each question and to each permission request is the safe one (不同意).
  wakeKeyDown(): void {}
  wakeKeyUp(): void {}
  wakeKeyLost(): void {}
  earphoneKeyLost(): void {}
  speechEnded(): void {}
  async recorded(): Promise<void> {}
  async askTeacher(): Promise<TeacherAnswer> {
    return { kind: "disagree", reason: "cancelled" };
  }
  async permissionRequest(): Promise<string | null> {
    return null;
  }
  async newConversation(): Promise<void> {}
  settingsChanged(): void {}
  heardWordsChanged(): void {}
}

/** 「1:05」, or 「1:01:05」 from one hour on. */
function callTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${two(seconds % 60)}`;
  return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}
