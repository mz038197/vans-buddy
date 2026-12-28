import { BUBBLE_MS, ERROR_MS } from "./buddy";
import type { BuddyCore } from "./buddy-core";
import { CallCommands, reasonOf, type CallCommand } from "./call-commands";
import { CallDictation } from "./call-dictation";
import { CallGuard } from "./call-guard";
import { CallQuestions, type PossibleAnswer } from "./call-questions";
import { WaitingReports } from "./call-reports";
import { CALL_LIMITS, Conversation, READER_LIMITS } from "./conversation";
import type { Recording } from "./dictation";
import { Dispatches } from "./dispatches";
import { HANG_UP, STOP, STOP_ALL } from "./fixed-phrases";
import { endForFront, forFront, frontInstructions } from "./front";
import type { HeardWords } from "./heard";
import type { CommandRecord } from "./history";
import { IdleRule } from "./idle-rule";
import { DEFAULT_LANGUAGE, type BuddyLanguage } from "./language";
import { permissionQuestion, type PermissionAsk, type PermissionSwitches } from "./permissions";
import type { BuddyState, Call, CallBuddyPorts, CallEvent, Cue, DispatchWords, PageTurn } from "./ports";
import type { OutputOptions } from "./presentation";
import { failure, fixed, ofEnd, type Output, secret, shown } from "./privacy";
import type { TeacherAnswer, TeacherQuestion } from "./teacher-question";
import { TEXT } from "./text";
import { ToolGate } from "./tool-gate";
import { Transcript, type TeacherSentence } from "./transcript";

/** Where a 指令 came from: its 通話, and its 派工 in that 通話. */
interface Source { call: Call; delegation: string; answer?: PossibleAnswer<Source> }
/**
 * A text for the 前台 that waits for the end of a 聽寫. `until`: when nobody needs it any more.
 * "newer": there is a newer text about the same 派工. "call": the 通話 is over; then the bubble shows it.
 * "said": never, so the next 通話 says it.
 */
interface Unsaid { source: Source; text: Output; until: "newer" | "call" | "said" }
/** What the bubble shows for some seconds. */
interface Notice { text: Output; error: boolean; timer: unknown }

/**
 * The 夥伴核心 of the 新版 (ADR 0008 to 0011): the teacher talks with the 前台 in a 通話, and the 大腦 does the 指令.
 * Like the old core, it gets events through its methods and acts only through the injected ports.
 */
export class CallBuddy implements BuddyCore {
  /** The state and the bubble that the 夥伴 shows now. */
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
  /** Reports `call` to the router while it is connected, and ends it when it is dead. */
  private guard: CallGuard | null = null;
  /** The 前台 speaks now. */
  private frontSpeaks = false;
  /** What the 前台 must say after the 聽寫, oldest first. */
  private unsaid: Unsaid[] = [];
  /** The last 派工 of `call` that the 前台 got words for. */
  private lastTold: Source | null = null;
  /** The last 「停」 or 「全部停」 of `call`. */
  private lastStop = { untilMs: -Infinity, all: false };
  /** Shows the next second of the 通話. */
  private secondTimer: unknown = null;
  private notice: Notice | null = null;
  /** start() ran. Before it, the 夥伴 does not look as if it prepares something. */
  private started = false;
  /** The newest 旁白 of the running 指令, or the words of the teacher before the first one. */
  private work: string | null = null;
  private privacyMode = false;
  private language: BuddyLanguage = DEFAULT_LANGUAGE;
  private readonly commands: CallCommands<Source>;
  private readonly questions: CallQuestions<Source>;
  private readonly reports: WaitingReports<Source>;
  /** A sound that the teacher did not hear yet: the 夥伴 keeps it while a 通話 starts and during a 聽寫. */
  private cue: Cue | null = null;
  /** It goes on over many 通話. */
  private conversation = new Conversation();
  private readonly dictation: CallDictation;
  readonly toolGate: ToolGate;
  /** The last values of the 聽寫 that the 通話 knows. */
  private recording = false;
  private hearing = true;
  /** The computer sleeps, or goes to sleep now. */
  private asleep = false;
  /** A short message of the 聽寫. It covers the bubble of the 通話 and the 大腦, until one of them has a newer notice. */
  private dictationNotice: { text: string; timer: unknown } | null = null;
  /** The errors of the 喚醒鍵 and the 耳機鍵 that the teacher did not see yet, oldest first. */
  private readonly lostKeys: string[] = [];

  constructor(private readonly ports: CallBuddyPorts) {
    this.commands = new CallCommands<Source>(ports, {
      onStart: (command) => {
        this.toolGate.turnOver(); // 開新對話 does not wait for the end of the last turn.
        this.dropOlder(command.source); // It does not wait in the queue any more.
        this.showWork(command.said.words);
      },
      onQueued: (command, ahead) => this.tellFront(command.source, fixed(forFront.queued(ahead)), "newer"),
      onNarration: (command, text) => {
        this.tellFront(command.source, secret(forFront.narration(text)), "newer");
        this.showWork(text);
      },
      onEnd: (command, end) => {
        this.conversation.ended(command.goal, end, ports.clock.now());
        this.tellFront(command.source, endForFront(end), "said");
        this.work = null;
        // The teacher stopped it, so nothing waits for the teacher.
        if (!end.stopped) this.reports.add(command.source, command.record.text, end, this.dictating);
        if (this.connectedAt !== null || end.stopped) return this.show(ofEnd(end), !end.ok && !end.stopped);
        this.ring("result");
        this.clearNotice();
        this.clearDictationNotice();
        if (end.ok) this.render();
        else this.show(this.reports.newest!, true);
      },
      onNothing: ({ source }) => this.nothingMore(source),
      onAnswer: ({ source, said }) => {
        this.nothingMore(source);
        if (source.answer) void this.questions.answer(source.answer, said.words, source);
      },
      onUnread: ({ source }) => this.askAgain(source),
      onTurnOver: () => {
        this.questions.cancelAll();
        this.toolGate.turnOver();
      },
    });
    this.questions = new CallQuestions<Source>(ports, {
      onAsk: (source, text) => this.sayNow(source, fixed(forFront.question(text))),
      onChange: () => {
        if (this.questions.open) {
          this.clearNotice();
          if (this.connectedAt === null) this.ring("question");
        }
        this.render();
      },
      answering: () => this.commands.readsAnswer || (this.dispatches?.open ?? false),
      quiet: () => this.quiet,
    });
    this.reports = new WaitingReports<Source>(ports.clock, {
      onSay: (source, text) => this.tellFront(source, text, "said"),
      // These words of the 前台 are not its answer to the teacher.
      onRead: () => this.connectedAt !== null && this.questions.expectWords(ports.clock.now() - this.connectedAt),
      mustWait: () => this.quiet || this.questions.unread || this.commands.readsAnswer || (this.dispatches?.open ?? false),
      privacyMode: () => this.privacyMode,
    });
    this.toolGate = new ToolGate(ports.clock, { working: () => this.commands.asking !== null, dictating: () => this.dictating }, ports.log);
    this.dictation = new CallDictation(ports, {
      changed: () => this.dictationChanged(),
      translationFailed: () => this.showDictationNotice(TEXT.translationFailed),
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
    if (problem !== null) this.show(failure(problem), true);
    else this.render();
  }

  /**
   * A click on the 夥伴圖案, a tap on the 喚醒鍵, or one press of the 耳機鍵 starts a 通話. The next one ends it, or cancels
   * it when it is not connected yet. A 聽寫 of the 耳機鍵 without a 通話 ends first: in a noisy room it does not end by itself.
   */
  click(): void {
    if (this.call) this.endCall();
    else if (!this.dictation.stop()) this.startCall();
  }

  /** The teacher pressed the 耳機鍵 two times: 聽寫. */
  dictate(): void {
    this.dictation.start();
  }

  wakeKeyDown(): void {
    this.dictation.keyDown();
  }

  wakeKeyUp(): void {
    if (this.dictation.keyUp()) this.click();
    this.sayUnsaid(); // After the click: a tap can end the 通話.
  }

  wakeKeyLost(): void {
    this.dictation.keyLost();
    this.sayUnsaid();
    this.keyLost(TEXT.wakeKeyLost);
  }

  earphoneKeyLost(): void {
    this.keyLost(TEXT.earphoneKeyLost);
  }

  /** At rest, the teacher sees it now. During a 通話, a 指令 or another notice, it waits for the end of that. */
  private keyLost(message: string) {
    if (!this.lostKeys.includes(message)) this.lostKeys.push(message);
    this.render();
  }

  speechEnded(): void {
    this.dictation.speechEnded();
  }

  async recorded(recording: Recording): Promise<void> {
    await this.dictation.recorded(recording);
    this.sayUnsaid();
  }

  /** A new 夥伴語言 applies to the next 通話 and to the next 聽寫. */
  languageChanged(language: BuddyLanguage): void {
    this.language = language;
    this.dictation.language = language;
  }

  heardWordsChanged(words: HeardWords): void {
    this.dictation.endPhrases = words.endPhrases;
  }

  /** A 聽寫 goes on, from the press until its text is pasted. A step that uses the 畫面 must wait for its end. */
  get dictating(): boolean {
    return this.dictation.active;
  }

  /** The 前台 must not get a new text to say now. */
  private get quiet(): boolean {
    return this.dictating || this.unsaid.length > 0;
  }

  /** The 前台 hears nothing until the text is pasted. The 20 秒 rule waits only until the release. */
  private dictationChanged() {
    const { recording } = this.dictation;
    if (recording !== this.recording) {
      this.recording = recording;
      if (recording) this.idle?.pause("dictation");
      else this.idle?.resume("dictation");
    }
    this.updateHearing();
    this.ring();
    this.toolGate.check();
    this.render();
  }

  private updateHearing() {
    const hearing = !this.dictation.active && !this.asleep;
    if (hearing === this.hearing) return;
    this.hearing = hearing;
    this.call?.setHearing(hearing);
  }

  /** No sound goes out from here on. So after the sleep, nothing is sent before the 夥伴 knows how long it was. */
  computerSleeps(): void {
    this.asleep = true;
    this.guard?.sleeps();
    this.updateHearing();
  }

  computerWoke(): void {
    // A 通話 that was not connected yet has no good report. The teacher starts it again.
    if (this.guard) this.guard.woke();
    else if (this.call) this.endCall(TEXT.callSlept);
    this.asleep = false;
    this.updateHearing();
  }

  private startCall() {
    this.clearNotice();
    // A 通話 and its 指令 keep the 夥伴語言 that the 通話 started with: nothing can give the 前台 another one.
    const { language, conversation } = this;
    // During a 聽寫 the 通話 starts in silence. After it, the 前台 gets them one by one.
    const opening = this.dictating ? undefined : this.reports.opening(this.questions.opening());
    const history = conversation.forCall(this.commands.open, opening, this.privacyMode);
    const call = this.ports.call.start((event) => {
      // After its end, a 通話 can still send events. They must not touch the next 通話.
      if (this.call === call) this.callEvent(event);
    }, { instructions: frontInstructions(language), ...(history.length && { history }), ...(opening !== undefined && { opening }) });
    this.call = call;
    const transcript = new Transcript(this.ports.clock, (sentence) => {
      if (sentence.says(HANG_UP)) return this.endCall();
      this.stopWhenSaid(sentence);
      this.dispatches?.update();
    });
    this.transcript = transcript;
    const commands = new Map<string, CallCommand<Source>>();
    const add = (delegation: string, said: DispatchWords, sentences: TeacherSentence[]) => {
      const answer = this.questions.possibleAnswer(sentences);
      if (this.commands.starting) this.tellFront({ call, delegation }, fixed(TEXT.stillStarting), "newer");
      const dialogue = conversation.forReader(transcript.dialogue(READER_LIMITS.lines, sentences[0].startMs));
      commands.set(delegation, this.commands.add({ call, delegation, answer }, said, language, dialogue, answer?.question.question));
      this.render();
    };
    this.dispatches = new Dispatches(this.ports.clock, transcript, {
      isFixed,
      onWords: add,
      onPageTurn: (delegation, to, said, sentences) => void this.turnPage({ call, delegation }, to, () => {
        if (this.conversation === conversation) add(delegation, said, sentences);
      }),
      onNewConversation: () => void this.newConversation(),
      onMoreWords: (delegation, words) => {
        const command = commands.get(delegation);
        return command !== undefined && this.commands.moreWords(command, words);
      },
      onUnclear: (delegation) => this.askAgain({ call, delegation }),
      onMaybeSecond: (delegation) => (this.questions.open ? this.askAgain({ call, delegation }) : this.tellFront({ call, delegation }, fixed(TEXT.sayOnlyNew), "call")),
      onNothing: (delegation) => call.say("", delegation),
    });
    this.idle = new IdleRule(this.ports.clock, () => this.endCall());
    if (this.recording) this.idle.pause("dictation");
    if (!this.hearing) call.setHearing(false);
    this.render();
  }

  private callEvent(event: CallEvent) {
    if (event.type === "connected") {
      // The cue tells the teacher that the 前台 hears now, so it must not sound before this.
      this.ports.view.playCue("start");
      this.cue = null; // The 前台 tells it now.
      this.connectedAt = this.ports.clock.now();
      this.nextSecond();
      this.idle?.restart();
      if (this.call) this.guard = new CallGuard(this.ports.clock, this.call, event.expiresAt, (problem) => this.endCall(problem));
      const { connectedAt, transcript } = this;
      if (!transcript) return;
      const connected = { transcript, now: () => this.ports.clock.now() - connectedAt, frontSpeaks: () => this.frontSpeaks };
      this.questions.connected(connected);
      this.reports.connected(connected);
    } else if (event.type === "words") {
      this.transcript?.hear(event);
      this.dispatches?.update();
      if (event.who === "front" && event.text.trim()) {
        this.idle?.restart();
        this.reports.frontSpoke();
        this.questions.frontSpoke();
      }
    } else if (event.type === "sound") {
      // Only the 前台 counts. A sound of the teacher can be the lecture, noise or the speaker.
      if (event.who !== "front") return;
      this.frontSpeaks = event.on;
      if (event.on) this.idle?.pause("front");
      else {
        this.idle?.resume("front");
        this.reports.frontSpoke();
        this.questions.frontSpoke();
      }
    } else if (event.type === "delegation") {
      this.idle?.restart();
      this.questions.expectWords(event.atMs, true);
      this.dispatches?.add(event.id, event.atMs);
    } else this.endCall(event.problem);
  }

  /**
   * 「下一頁」 and 「上一頁」: a 快速動作, so it does not wait for the 大腦 and it is not in the 指令紀錄.
   * `noShow`: PowerPoint shows no slides now. The teacher can mean another program, and that is work for the 大腦.
   */
  private async turnPage(source: Source, to: PageTurn, noShow: () => void) {
    try {
      if (!(await this.ports.slides.turn(to))) return noShow();
    } catch (err) {
      this.ports.log?.(`slides: ${reasonOf(err)}`);
      this.tellFront(source, fixed(forFront.failure(TEXT.pageNotTurned)), "call");
      return this.show(fixed(TEXT.pageNotTurned), true);
    }
    if (source.call !== this.call) return;
    this.nothingMore(source);
    this.idle?.restart();
  }

  /** 「停」 and 「全部停」 come without a 派工. The same sentence can come again with more words: never do it twice. */
  private stopWhenSaid(sentence: TeacherSentence) {
    const all = sentence.says(STOP_ALL);
    if (!all && !sentence.says(STOP)) return;
    const { untilMs, all: wasAll } = this.lastStop;
    const again = sentence.startMs <= untilMs;
    this.lastStop = { untilMs: sentence.endMs, all };
    if (again && (wasAll || !all)) return;
    if (all) this.dispatches?.drop(sentence.startMs);
    const stopped = all ? this.commands.stopAll() : this.commands.stop();
    // No 指令 is at work, so the teacher means the words of the 前台.
    if (!stopped) {
      this.reports.hush();
      if (this.frontSpeaks && this.lastTold) this.nothingMore(this.lastTold);
    }
    this.render();
  }

  /** 「全部停止」 in the menu. It also stops what the teacher said just before. */
  stopAll(): void {
    if (this.connectedAt !== null) this.dispatches?.drop(this.ports.clock.now() - this.connectedAt);
    this.commands.stopAll();
    this.render();
  }

  /** 「開新對話」, from the menu or said: the 通話 ends, every 指令 stops, and the next 通話 knows nothing of before. */
  async newConversation(): Promise<void> {
    this.reports.clear();
    this.questions.cancelAll(); // Nothing waits after this, so the end of the 通話 makes no sound.
    this.cue = null;
    if (this.call) this.endCall();
    this.stopAll();
    this.conversation = new Conversation();
    this.unsaid = [];
    this.work = null;
    try {
      await this.commands.renew();
      this.show(fixed(TEXT.newConversationDone), false);
    } catch (err) {
      this.show(failure(TEXT.newConversationFailed(reasonOf(err))), true);
    }
  }

  /** The only way out of a 通話, so each one ends exactly one time. The 大腦 goes on. `problem`: what the teacher must know. */
  private endCall(problem?: string) {
    // No more words come, so a last 「停」 does not wait for them.
    const last = this.transcript?.between(0, Infinity).at(-1);
    if (last && !last.complete) this.stopWhenSaid(last);
    this.reports.disconnected();
    const { call, connectedAt } = this;
    // What the teacher did not hear becomes a 待回報 now. Without a connected 通話, its sound came already.
    const waits = connectedAt === null ? undefined : this.questions.unheard ? "question" : this.reports.count ? "result" : undefined;
    if (connectedAt !== null)
      this.conversation.add((this.transcript?.dialogue(CALL_LIMITS.lines) ?? []).map(({ who, text, startMs }) => ({ who, text, at: connectedAt + startMs })));
    this.call = null;
    this.connectedAt = null;
    this.frontSpeaks = false;
    this.lastTold = null;
    this.lastStop = { untilMs: -Infinity, all: false };
    this.ports.clock.clearTimeout(this.secondTimer);
    this.questions.disconnected();
    const wordsLost = this.dispatches?.close() ?? false;
    this.dispatches = null;
    this.transcript?.close();
    this.transcript = null;
    this.idle?.close();
    this.idle = null;
    this.guard?.close();
    this.guard = null;
    void call?.end();
    this.ring(waits);
    // The 待回報 keep the results, and the bubble has the rest.
    const toShow = this.unsaid.filter(({ until }) => until === "call").at(-1);
    this.unsaid = [];
    if (problem !== undefined) this.show(fixed(problem), true);
    else if (wordsLost) this.show(fixed(TEXT.lastWordsLost), false);
    else if (toShow) this.show(toShow.text, false);
    else this.render();
  }

  /** Give the 前台 something to say. During a 聽寫 it waits. Without a connected 通話, only the bubble tells it. */
  private tellFront(source: Source, text: Output, until: Unsaid["until"]) {
    if (this.connectedAt === null) return;
    if (this.dictating) {
      this.dropOlder(source);
      this.unsaid.push({ source, text, until });
      return;
    }
    if (shown(text, this.privacyMode) === null) return;
    this.questions.expectWords(this.ports.clock.now() - this.connectedAt);
    this.sayNow(source, text);
  }

  private dropOlder(source: Source) {
    this.unsaid = this.unsaid.filter((one) => one.until !== "newer" || one.source.call !== source.call || one.source.delegation !== source.delegation);
  }

  /** The 聽寫 is over: say what waited, and the question last. */
  private sayUnsaid() {
    if (this.connectedAt === null || this.dictating) return;
    const waited = this.unsaid.splice(0);
    for (const { source, text, until } of waited) {
      if (until === "said") this.reports.told(source);
      this.tellFront(source, text, until);
    }
    // The 20 秒 count from the release, and the paste can come late. Do not hang up before the 前台 speaks.
    if (this.questions.speakAgain() || waited.length) this.idle?.restart();
  }

  /** The only way for words to the 前台 of a 通話 that is connected. */
  private sayNow(source: Source, output: Output) {
    const text = shown(output, this.privacyMode);
    if (text === null) return;
    this.lastTold = source;
    this.call?.say(text, source.call === this.call ? source.delegation : undefined);
  }

  /** Nobody could read the words of this 派工. When a question waits, they can be its answer. */
  private askAgain(source: Source) {
    if (this.questions.open) this.questions.askAgain(source, source.answer);
    else this.tellFront(source, fixed(TEXT.sayAgain), "call");
  }

  /** The 前台 says no more about this 派工. Only its own 通話 knows the 派工. */
  private nothingMore(source: Source) {
    this.dropOlder(source);
    const { call, delegation } = source;
    if (this.connectedAt !== null && call === this.call) call.say("", delegation);
  }

  /** Something waits for the teacher, and no 通話 is on. One sound is enough for all that the 夥伴 kept, and a question goes first. */
  private ring(cue?: Cue) {
    if (cue && this.cue !== "question") this.cue = cue;
    if (!this.cue || this.call || this.dictation.active) return;
    // What it was for can be over now, for example after 「全部停止」.
    const now = this.cue === "question" && this.questions.open ? "question" : this.reports.count ? "result" : null;
    this.cue = null;
    if (now) this.ports.view.playCue(now);
  }

  // ---- the look: it comes only from the 聽寫, the 通話 and the 大腦, never from what the 前台 says ----

  private showWork(text: string) {
    this.work = text;
    this.render();
  }

  /** Show a text for some seconds. */
  private show(text: Output, error: boolean) {
    this.clearNotice();
    this.clearDictationNotice();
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

  private showDictationNotice(text: string) {
    this.clearDictationNotice();
    const timer = this.ports.clock.setTimeout(() => {
      this.dictationNotice = null;
      this.render();
    }, BUBBLE_MS);
    this.dictationNotice = { text, timer };
    this.render();
  }

  private clearDictationNotice() {
    if (this.dictationNotice) this.ports.clock.clearTimeout(this.dictationNotice.timer);
    this.dictationNotice = null;
  }

  /** Show how long the 通話 is, and again at each full second. */
  private nextSecond() {
    if (this.connectedAt === null) return;
    this.render();
    const ms = this.ports.clock.now() - this.connectedAt;
    this.secondTimer = this.ports.clock.setTimeout(() => this.nextSecond(), 1000 - (ms % 1000));
  }

  /** The 聽寫 covers the state of the 通話, because the 前台 hears nothing then. The time and the 旁白 stay in the bubble. */
  private render() {
    const look = this.look();
    if (look.state === "idle" && !this.notice && this.lostKeys.length) return this.show(fixed(this.lostKeys.shift()!), true);
    const state = this.dictation.look ?? look.state;
    const bubble = this.dictationNotice?.text ?? look.bubble;
    if (state !== this.state) this.ports.view.setState((this.state = state));
    if (bubble === this.bubble) return;
    this.bubble = bubble;
    if (bubble === null) this.ports.view.hideBubble();
    else this.ports.view.showBubble(bubble);
  }

  /** What the 夥伴 shows without the 聽寫. */
  private look(): { state: BuddyState; bubble: string | null } {
    const question = this.questions.open;
    const output = question ? fixed(question.text) : this.workAndQueue();
    const now = output && shown(output, this.privacyMode);
    const text = this.notice ? shown(this.notice.text, this.privacyMode) : this.call ? now : this.withReports(now, question !== null);
    if (this.connectedAt !== null) {
      const time = callTime(this.ports.clock.now() - this.connectedAt);
      return { state: "in-call", bubble: text === null ? TEXT.inCall(time) : TEXT.inCallWith(time, text) };
    }
    if (this.call) return { state: "connecting", bubble: TEXT.connecting };
    if (this.notice?.error) return { state: "error", bubble: text };
    if (question) return { state: "confirming", bubble: text };
    if (this.commands.busy) return { state: "processing", bubble: text };
    return { state: this.started && this.commands.starting ? "starting" : "idle", bubble: text };
  }

  /** The 待回報 stay in the bubble until the next 通話. A question is more important than a result, and a result than a 旁白. */
  private withReports(now: string | null, question: boolean): string | null {
    const { count, newest } = this.reports;
    if (newest === null) return now;
    const more = question ? count : count - 1;
    const rest = more ? [TEXT.moreReports(more)] : [];
    return (question ? [now, ...rest] : [shown(newest, this.privacyMode), ...rest, ...(now === null ? [] : [now])]).join("｜");
  }

  private workAndQueue(): Output | null {
    const { queue } = this.commands;
    return this.work === null ? null : secret(queue.length ? TEXT.workAndQueue(this.work, queue[0], queue.length - 1) : this.work);
  }

  permissionsChanged(patch: Partial<PermissionSwitches>): void {
    this.commands.permissionsChanged(patch);
  }
  history(): CommandRecord[] {
    return this.commands.history();
  }

  /** The 大腦 asks the teacher. No answer in CALL_ANSWER_LIMIT_MS is 不同意. A 同意 opens the 工具關卡 for the asker and this action, until the end of the turn. */
  async askTeacher(question: TeacherQuestion): Promise<TeacherAnswer> {
    const command = this.commands.asking;
    const answer = await this.ask(question);
    const { asker, action } = question;
    // Without an asker, nobody knows who may use the 同意.
    if (answer.kind === "agree" && action && asker !== undefined && command === this.commands.asking) this.toolGate.registerConsent(asker, [action]);
    return answer;
  }
  /** Claude Code wants a tool that a switched-off 權限開關 covers. Only 同意 allows it, one time. */
  async permissionRequest(ask: PermissionAsk): Promise<string | null> {
    const answer = await this.ask({ question: permissionQuestion(ask), kind: "confirm", signal: ask.signal });
    const kind = answer.kind === "agree" ? "allow_once" : "reject_once";
    return ask.options.find((o) => o.kind === kind)?.optionId ?? null;
  }
  private async ask(question: TeacherQuestion): Promise<TeacherAnswer> {
    const command = this.commands.asking;
    // The teacher stopped the 指令 just now, so nobody needs the answer.
    if (!command) return { kind: "disagree", reason: "cancelled" };
    return this.questions.ask(question, command.record.text, command.source);
  }

  /** 隱私模式 applies from the next output. The bubble changes at once. */
  settingsChanged({ privacyMode }: Partial<OutputOptions>): void {
    if (privacyMode === undefined) return;
    this.privacyMode = privacyMode;
    this.render();
  }
}

/** The 夥伴 does these when it sees the words, so a 派工 for them has nothing to do. */
const isFixed = (sentence: TeacherSentence) => [HANG_UP, STOP, STOP_ALL].some((command) => sentence.says(command));

/** 「1:05」, or 「1:01:05」 from one hour on. */
export function callTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${two(seconds % 60)}`;
  return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}
