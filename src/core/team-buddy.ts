// The 夥伴核心 (ADR 0008 to 0012): the teacher talks with the 前台 in a 通話, the 組長 understands the words, and its 組員 do the work.
// It gets events through its methods and acts only through the injected ports.
import type { BuddyCore, ClickSource, VideoControl } from "./buddy-core";
import { CallDictation } from "./call-dictation";
import { CallGuard } from "./call-guard";
import { WaitingReports } from "./call-reports";
import { CallVideo } from "./call-video";
import { CALL_LIMITS, Conversation } from "./conversation";
import type { Recording } from "./dictation";
import { Dispatches } from "./dispatches";
import { HANG_UP, STOP, STOP_ALL } from "./fixed-phrases";
import { endForFront, forFront, frontInstructions } from "./front";
import type { HeardWords } from "./heard";
import { CommandHistory, type CommandRecord } from "./history";
import { DEFAULT_LANGUAGE, type BuddyLanguage } from "./language";
import { DEFAULT_PERMISSION_SWITCHES, permissionRules, type PermissionAsk, type PermissionSwitches } from "./permissions";
import type { Call, CallBuddyPorts, CallEvent, PageTurn } from "./ports";
import { around, type CommandEnd, failure, fixed, ofEnd, type Output, type OutputOptions, secret, shown } from "./privacy";
import { showsPage } from "./page-steps";
import { needsRead, readsWindow, ScreenTurn } from "./screen-turn";
import type { StepInput } from "./step-check";
import { TeamLook } from "./team-look";
import { isTeacher, type MessageReason, TeamMessages, type TeamMessage } from "./team-messages";
import { TeamQuestions } from "./team-questions";
import { TEXT } from "./text";
import { ToolGate, usesScreen } from "./tool-gate";
import { isShortAnswer, Transcript, type Line, type TeacherSentence } from "./transcript";

export const SAY_KINDS = ["start", "question", "done", "other"] as const;
/**
 * One sentence of the 組長 for the teacher. `about`: the number of the message in which the teacher asked for this thing.
 * `thing`: a short name for it. A question must have it, because one message can have two things.
 * `read`: the number of the newest message that the 組長 read. For a question.
 * `member`: the agentId of the 組員 that needs the answer, or that has the thing. Without it, no 組員 has the thing.
 * `failed`: with "done", the thing was not done. 隱私模式 leaves only this.
 */
export interface LeadSays { text: string; about: number; kind: (typeof SAY_KINDS)[number]; thing?: string; read?: number; member?: string; failed?: boolean }

const ANSWER_PERMISSION = "mcp__vans__answer_permission";
const REGISTER_CONSENT = "mcp__vans__register_consent";
const STOP_MEMBER = "mcp__vans__stop_member";
const STOP_VIDEO = "mcp__vans__stop_video";
const RESIZE_PREVIEW = "mcp__vans__resize_preview";
const SEND_VIDEO = "mcp__vans__send_video";
const END_CALL = "mcp__vans__hang_up";
/** The 組長 opens a file or a folder itself when that is all that the teacher wants (ADR 0012). */
const OPEN_FILE = "mcp__vans__open_file";
/** The only tools of the 組長: apart from OPEN_FILE, it does not work on the computer itself. */
const FIND_TOOL = "ToolSearch";
const LEAD_TOOLS = new Set([OPEN_FILE, "mcp__vans__find_files", "mcp__vans__list_shortcuts", "Agent", "SendMessage", FIND_TOOL, "mcp__vans__say", REGISTER_CONSENT, ANSWER_PERMISSION, STOP_MEMBER, STOP_VIDEO, SEND_VIDEO, RESIZE_PREVIEW, END_CALL]);
const START_MEMBER = "Agent";
const CALL_MEMBER = "SendMessage";
const SAY = "mcp__vans__say";

/** So many times in a row, a question about one matter waits because the teacher said something new. */
const MAX_HOLDS = 2;

/** So many 組員 work at the same time (ADR 0010). */
const MAX_MEMBERS = 3;

/** One 通話. */
interface Talk {
  readonly call: Call;
  /** The 夥伴語言 at its start. Nothing can give the 前台 another one later. */
  readonly language: BuddyLanguage;
  readonly transcript: Transcript;
  /** null: not connected yet. `at`: when it connected. */
  connected: { messages: TeamMessages; now(): number; at: number } | null;
  /** The 前台 speaks now. */
  frontSpeaks: boolean;
  /** Finds the 派工 for 「開新對話」. The 組長 gets all others. */
  readonly dispatches: Dispatches;
  /** Reports it to the router while it is connected, and ends it when it is dead. */
  guard: CallGuard | null;
  /** When the 前台 got words to say: from the 組長, or why Claude Code failed. */
  readonly saidAt: number[];
  readonly video: CallVideo;
  /** The last 「停」 or 「全部停」. */
  lastStop: { untilMs: number; all: boolean };
}
/**
 * A text for the 前台 that waits for the end of a 聽寫. `until`: when nobody needs it any more.
 * "newer": there is a newer text about the same message. "call": the 通話 is over; then the bubble shows it.
 * "said": never, so the next 通話 says it.
 */
interface Unsaid { words: Output; about?: Source; until: "newer" | "call" | "said" }
/** A 組員 that the 組長 started. */
interface Member {
  /** `called`: the 組長 gave it a message after its work was over, and nothing told yet that it works again. `stopped` stays for good. */
  state: "works" | "called" | "rests" | "stopped";
  /** With `called`: the step that called it. */
  calledBy?: string;
  /** What it does, as the 組長 wrote it. Can be "". */
  thing: string;
  /** How many steps are over. They go on after the 組長 called it again. */
  steps: number;
  /** When it started for the first time. */
  since: number;
  /** The 組長 asked the teacher for it, and it did not work since then. So at rest, its work is not done. */
  asks?: boolean;
  /** The 組長 gave it a message after that question, while it still worked. So its next end is the end of its work. */
  answered?: boolean;
  readonly record: CommandRecord;
}
/**
 * A text that the 組長 did not finish yet. `kind`: words of a 通話, a notice, or the notice that everything stopped.
 * `tells`: what it says that was stopped. `stopped`: the teacher does not want it any more.
 * `said`: it has something that the teacher said. `message`: the one that it is. `given`: Claude Code has it.
 */
interface Prompt { readonly kind: "message" | "notice" | "allStopped"; readonly tells: Stopped[]; readonly said?: Said; readonly message?: Sent; stopped: boolean; given: boolean }
/**
 * Something that the teacher said in `talk`. It can be 「不要」 or 「停」. `lost`: for the 組長 when it could not read it. Without it, there are no new words.
 * `tellsGone`: a 同意 was cancelled, and the 組長 gets to know it only from this text.
 */
interface Said { readonly talk: Talk | null; readonly lost?: string; readonly tellsGone?: boolean }
/** Where words for the 前台 belong. */
type Source = Pick<Sent, "talk" | "delegation">;
/** What was stopped, for the 組長 and for the teacher. `member`: null when it did not start yet. */
interface Stopped { member: string | null; thing: string; steps: number; tools: string[] }
/** A message that the 組長 got. */
interface Sent {
  readonly talk: Talk;
  readonly delegation?: string;
  /** When the teacher said its last sentence, in `talk`. */
  readonly teacherMs: number;
  /** That sentence. Can be "". */
  readonly words: string;
  /** All that the teacher said for it, for the 指令紀錄: with the late rest of the sentence. */
  heard: string;
  /** The 指令 that came from it. */
  readonly records: CommandRecord[];
  /** The number of the message that started this matter. The late rest of a sentence belongs to the matter of the message before it. */
  readonly matter: number;
  /** The 組長 said something about it. */
  spoke: boolean;
  started: boolean;
  /** The 組長 knows already that the 前台 answered it. */
  frontAnswered: boolean;
  /** The 組長 used one of its tools while it read this. */
  acted: boolean;
  /** The 組長 opened a file itself while it read this. */
  opened: boolean;
}

export class TeamBuddy implements BuddyCore {
  private talk: Talk | null = null;
  /** Message 1 is the first one. The numbers go on over many 通話 and 對話, so a late word of an old 組長 never belongs to a new message. */
  private readonly sent: Sent[] = [];
  /** So many messages belong to an earlier 對話. */
  private oldSent = 0;
  /** The 組員 of an earlier 對話. Nothing of them counts any more. */
  private readonly oldMembers = new Set<string>();
  /** 開新對話 waits for the new session. Until then, all that comes from Claude Code is old. */
  private renewing: Promise<void> | null = null;
  /** By agentId. */
  private readonly members = new Map<string, Member>();
  /**
   * The 組長 starts these 組員, and nothing told of them yet. `id`: the step that starts it. `stopped`: 「停」 came before that.
   * Claude Code tells of them in this order, because the 工具關卡 lets the next start run only after the one before it (checked with the real one, VC-655).
   */
  private starting: { readonly id: string; readonly thing: string; readonly record: CommandRecord; stopped: boolean }[] = [];
  /** The teacher answered these while MAX_MEMBERS others worked. Their steps wait until one of the others is over, and no new 組員 goes before them. */
  private held: string[] = [];
  /**
   * The 組長 gives these 組員 at work a message in that time. true: they got it, so the next step that they ask for can be from before they read it.
   * false: it is on its way.
   */
  private readonly additions = new Map<string, boolean>();
  /**
   * The teacher agreed to one step with this tool, by 組員. It did not run yet.
   * `ends`: after so many ends of its work the 同意 is gone. null: the 組長 did not tell the 組員 yet.
   */
  private readonly grants = new Map<string, { readonly tool: string; ends: number | null }>();
  /**
   * What the teacher agreed to before does not count, and `why`. Until the teacher says something new, the 組長 cannot register a 同意.
   * `told`: the 組長 got the notice of it, or it is on its way.
   * `stop`: a 「停」 that did not say which one, and its end in `talk`. Neither it nor the words before it are new, also when they reach the 組長 later.
   */
  private notAgreed: { readonly why: string; told: boolean; readonly stop?: { readonly talk: Talk | null; readonly endMs: number } } | null = null;
  /** 「停」 came, and the 組長 must ask which one. That question does not wait for another one. */
  private asksWhich = false;
  /**
   * These things had to wait, by the name that the 組長 gave. It can start one with another name, so an old name can stay here.
   * Each with the message that it is from.
   */
  private readonly waitingThings = new Map<string, Sent | undefined>();
  /** The 指令紀錄: one record for each 組員, and one for each result without a 組員. It stays after 開新對話. */
  private readonly records = new CommandHistory();
  /** The work for these is over, and the 組長 told no result yet. The 夥伴 closed them itself, and nobody hears of it. */
  private readonly untold = new WeakSet<CommandRecord>();
  /** The files that the 組長 opens or opened itself, by the step that does it. It told no result of them yet. */
  private readonly opened = new Map<string, CommandRecord>();
  /** The 組長 did not finish these messages. It reads the first one now. */
  private reading: Sent[] = [];
  /** The 組長 said that it starts something from this message. It is over at the end of the next message. */
  private startsFor: Sent | null = null;
  /** The 組長 gives a 組員 what the teacher added, by the step that does it. */
  private readonly added = new Map<string, { readonly record: CommandRecord; readonly text: string }>();
  private readonly prompts = new Set<Prompt>();
  /** The 組長 read the notice that everything stopped. New texts wait for it. */
  private stopRead: Promise<unknown> = Promise.resolve();
  /** How many times the work of a 組員 was over. After each, the 組長 starts a turn without a prompt, and nothing tells of that turn. */
  private ends = 0;
  /** So many of `ends` came before a prompt that is over now. The turns of these are over too. */
  private endsRead = 0;
  private readonly questions: TeamQuestions<Talk>;
  /** The results that the teacher did not hear yet. */
  private readonly reports: WaitingReports<Source>;
  private readonly look: TeamLook;
  /** What the 前台 of the next 通話 gets to know. The 組長 has its own session for this. */
  private conversation = new Conversation();
  /** How many times in a row a question waited, by its matter. */
  private readonly holds = new Map<number, number>();
  private ready: Promise<void> = Promise.resolve();
  /** Claude Code starts now. */
  private preparing = false;
  /** Claude Code ended by itself. The next text for the 組長 starts it again. Not at once, so one that always ends does not start again and again. */
  private ended = false;
  /** For the new 組長 after that, with its first message. */
  private leadIsNew: string | null = null;
  private readonly switches: PermissionSwitches = { ...DEFAULT_PERMISSION_SWITCHES };
  /** How many messages maybe had words that were not for the 夥伴. For buddy.log. */
  private extraMessages = 0;
  /** How many messages were one sentence that the 前台 answered by itself: a chat, or a lecture that it took for one. For buddy.log. */
  private answeredMessages = 0;
  readonly toolGate: ToolGate;
  private readonly screen: ScreenTurn;
  /** From the press of a 聽寫 until its text is pasted. */
  private dictation = false;
  private readonly dictations: CallDictation;
  /** What the 前台 must say after the 聽寫, oldest first. The open question comes after them. */
  private unsaid: Unsaid[] = [];
  /** The computer sleeps, or goes to sleep now. */
  private asleep = false;
  /** The 夥伴語言 of the next 通話. */
  private language: BuddyLanguage = DEFAULT_LANGUAGE;
  /** The 夥伴語言 of the last 通話. All that the 組長 says is in it. */
  private spoken: BuddyLanguage = DEFAULT_LANGUAGE;
  private hearing = true;

  constructor(private readonly ports: CallBuddyPorts) {
    this.questions = new TeamQuestions(ports.clock, {
      tell: (text, noAnswer) => {
        this.asksNoMore(noAnswer);
        void this.notify(text);
      },
      onAsk: (named) => {
        if (this.talk) this.sayNow(this.talk, fixed(forFront.question(named)));
      },
      onChange: () => this.look.render(),
      quiet: () => this.quiet,
    });
    this.reports = new WaitingReports<Source>(ports.clock, {
      onSay: (message, text) => {
        if (this.talk) this.sayTo(this.talk, text, message, "said");
      },
      mustWait: () => this.quiet || this.questions.unread,
      privacyMode: () => this.look.privacyMode,
    });
    this.look = new TeamLook(ports.clock, ports.view, {
      call: () => this.talk && { connectedAt: this.talk.connected?.at ?? null },
      preparingVideo: () => this.talk?.video.preparing ?? false,
      dictating: () => this.dictation,
      dictation: () => this.dictations.look,
      starting: () => this.notReady,
      working: () => this.busy.length > 0,
      question: () => this.questions.waiting,
      results: () => this.reports,
    });
    this.dictations = new CallDictation(ports, {
      changed: () => this.dictating(this.dictations.active),
      translationFailed: () => this.look.showForDictation(TEXT.translationFailed),
    });
    this.screen = new ScreenTurn(ports.clock, () => this.toolGate.check());
    // The 組員 work on after the turn of the 組長, so the gate never hears of the end of a turn here.
    this.toolGate = new ToolGate(ports.clock, {
      // The step can come before the news of the start of its 組員.
      working: (by) => !this.renewing && (by === "" || this.members.has(by) || !this.starting[0]?.stopped),
      dictating: () => this.dictation,
      waits: (by) => {
        // The answer ends the batch, and then the 組員 reads the message.
        if (this.additions.get(by) && this.additions.delete(by)) return TEXT.readMessageFirst;
        return this.held.includes(by) || (by !== "" && (this.readsLastWords || this.talk?.connected?.messages.maybeNo === true));
      },
      screen: this.screen,
      refuse: (tool, by, input, id) => this.refuse(tool, by, input, id),
      over: (tool, by, ok, id, input) => {
        const member = this.members.get(by);
        if (member) member.steps++;
        if (by === "" && tool !== FIND_TOOL && this.reading[0]) this.reading[0].acted = true;
        if (tool === START_MEMBER && !ok) {
          for (const one of this.starting) if (one.id === id && !one.stopped) this.records.remove(one.record);
          this.starting = this.starting.filter((one) => one.id !== id);
        }
        const opened = this.opened.get(id);
        if (opened) this.endRecord(opened, ok ? { ok, text: TEXT.emptyResult } : { ok, text: TEXT.fileNotOpened });
        const added = this.added.get(id);
        if (added && ok) (added.record.additions ??= []).push({ text: added.text, at: this.ports.clock.now() });
        this.added.delete(id);
        if (tool === CALL_MEMBER && !ok) for (const one of this.members.values()) if (one.state === "called" && one.calledBy === id) one.state = "rests";
        if ((tool === START_MEMBER || tool === CALL_MEMBER) && !ok) this.placeChanged();
        if (tool === CALL_MEMBER && this.additions.has(String(input.to))) {
          if (ok) this.additions.set(String(input.to), true);
          else if (!this.additions.get(String(input.to))) this.additions.delete(String(input.to));
        }
        // It gave the answer to a 組員, or it registered the 同意.
        if (by === "" && ok && (tool === CALL_MEMBER || tool === REGISTER_CONSENT)) {
          const to = tool === CALL_MEMBER ? input.to : input.member;
          this.questions.goesOn({ member: to === undefined ? undefined : String(to) });
          const told = tool === CALL_MEMBER ? this.members.get(String(to)) : undefined;
          if (told && !this.questions.isOpenFor(String(to))) told.answered = true;
        }
      },
    }, ports.log);
  }

  /** Start Claude Code. The teacher can start a 通話 before it is ready: the messages wait for it. When it does not start, each message tells why. */
  start(): Promise<void> {
    this.ready = this.prepare();
    return this.ready.catch(() => {});
  }

  /** Claude Code ended by itself: start it again. When it does not start, the next text tries it one more time. */
  private startAgain() {
    this.ended = false;
    this.ready = this.prepare(true);
    this.ready.catch(() => (this.ended = true)); // Each message tells why.
  }

  /** `again`: only Claude Code. agent-desktop still has its session. */
  private async prepare(again = false) {
    this.preparing = true;
    this.look.render();
    let problem: string | null = null;
    // agent-desktop first: its MCP server goes into the new session. Without it, Claude Code still starts.
    try {
      if (!again) await this.ports.desktop?.prepare();
    } catch (err) {
      problem = TEXT.desktopUnavailable(reasonOf(err));
    }
    try {
      await this.ports.agent.start();
    } catch (err) {
      problem = TEXT.claudeCodeFailed(reasonOf(err));
      throw new Error(problem);
    } finally {
      this.preparing = false;
      if (problem !== null) this.look.show(failure(problem), true);
      else this.look.render();
    }
  }

  /** Claude Code cannot read a message yet. */
  private get notReady(): boolean {
    return this.preparing || this.renewing !== null;
  }

  /** The switches apply from the next text for the 組長. */
  permissionsChanged(patch: Partial<PermissionSwitches>): void {
    Object.assign(this.switches, patch);
  }

  /** Start a 通話, or end the one that is on. A 聽寫 of the 耳機鍵 without a 通話 ends first: in a noisy room it does not end by itself. */
  click(from: ClickSource = "picture"): void {
    if (this.talk) this.endCall(undefined, from === "picture" ? "click on the picture" : from);
    else if (!this.dictations.stop()) this.startCall();
  }

  private startCall() {
    // The 前台 reads the 待回報 first. During a 聽寫 the 通話 starts in silence, and after it the 前台 gets them one by one.
    const opening = this.dictation ? undefined : this.reports.opening(this.questions.opening());
    const open = [...[...this.busy, ...this.asking].map(([, one]) => one), ...this.starting.filter((one) => !one.stopped)].flatMap(({ thing }) => thing || []);
    const history = this.conversation.forCall(open, opening, this.look.privacyMode);
    const { language } = this;
    this.spoken = language;
    const call = this.ports.call.start((event) => {
      if (this.talk === talk) this.callEvent(talk, event);
    }, { instructions: frontInstructions(language), ...(history.length && { history }), ...(opening !== undefined && { opening }) });
    const transcript = new Transcript(this.ports.clock, (sentence) => {
      if (sentence.says(HANG_UP)) return this.endCall(undefined, "the teacher said it");
      this.stopWhenSaid(talk, sentence);
      talk.dispatches.update();
    });
    const decided = (id: string) => talk.connected?.messages.decided(id);
    const dispatches = new Dispatches(this.ports.clock, transcript, {
      isFixed: (sentence) => [HANG_UP, STOP, STOP_ALL].some((command) => sentence.says(command)),
      onNewConversation: () => void this.newConversation(),
      onPageTurn: (id, to, sentence) => void this.turnPage(talk, id, to, sentence),
      onOther: decided,
    });
    const video = new CallVideo(call, this.ports.view, {
      onChange: () => this.look.render(),
      onProblem: (problem) => this.look.show(fixed(problem), true),
    });
    const talk: Talk = { call, language, transcript, dispatches, video, guard: null, connected: null, frontSpeaks: false, saidAt: opening === undefined ? [] : [0], lastStop: { untilMs: -Infinity, all: false } };
    this.talk = talk;
    if (!this.hearing) call.setHearing(false);
    this.look.callStarts();
  }

  /** The connection to Claude Code tells it: a 組員 starts to work, also when the 組長 called it again, or its work is over. `stopped`: somebody stopped it. */
  memberChanged(id: string, working: boolean, stopped = false): void {
    if (this.renewing && !this.oldMembers.has(id)) this.leaveBehind(id);
    if (this.oldMembers.has(id)) {
      if (working) this.ports.agent.stopMember(id);
      return;
    }
    const known = this.members.get(id);
    if (!working) {
      if (known) this.ends++;
      // Not by the 夥伴: Claude Code itself stopped it.
      if (stopped && known?.state === "works") {
        this.screen.release(id, true);
        this.tellStopped("other", this.block([id, known]));
      }
      if (known?.state === "works") {
        known.state = "rests";
        if (known.record.finishedAt === undefined && (!known.asks || known.answered)) {
          this.endRecord(known.record, { ok: true, text: TEXT.emptyResult });
          this.untold.add(known.record);
        }
      }
      // When it goes on, it starts with the message.
      this.additions.delete(id);
      this.toolGate.dropConsent(id);
      this.screen.release(id);
      const grant = this.grants.get(id);
      if (grant?.ends && --grant.ends === 0) this.grants.delete(id);
      this.held = this.held.filter((one) => one !== id);
      this.placeChanged();
    } else if (known?.state === "stopped") this.ports.agent.stopMember(id);
    else if (known?.state !== "works") {
      const starting = known ? undefined : this.starting.shift();
      const record = known?.record ?? starting?.record ?? this.beginRecord(this.nowFor(""), "");
      // It goes on.
      if (known) this.reopenRecord(record);
      const member: Member = { state: "works", thing: (known ?? starting)?.thing ?? "", steps: known?.steps ?? 0, since: known?.since ?? this.ports.clock.now(), record };
      this.members.set(id, member);
      // The message of the 組長 came after its end, so nobody made a place for it.
      if (known?.state === "rests") this.worksAgain(id);
      if (!starting?.stopped) return;
      this.block([id, member]);
      this.ports.agent.stopMember(id);
    }
  }

  /**
   * The connection to Claude Code tells it: Claude Code ended by itself. The 組長 and all its 組員 are gone, and what the teacher agreed to.
   * Nobody knows how far they were, so the teacher must look. Nothing is done again by itself.
   */
  claudeCodeEnded(): void {
    this.ended = true;
    // 開新對話 forgot everything already.
    if (this.renewing) return;
    const end: CommandEnd = { ok: false, interrupted: true, text: TEXT.interrupted };
    // The 組長 did not tell these results yet, when its turn about them is maybe still on.
    const untold = this.ends > this.endsRead ? [...this.members.values()].filter(({ state, record }) => state === "rests" && this.untold.has(record)) : [];
    const work = [...this.busy.map(([, one]) => one), ...this.asking.map(([, one]) => one), ...untold, ...this.starting.filter((one) => !one.stopped), ...[...this.opened.values()].map((record) => ({ thing: "", record }))];
    const lost = work.map(({ thing, record }) => ({ thing: thing || record.text, message: this.sent.find((one) => one.records.includes(record)) }));
    for (const { record } of work) this.endRecord(record, end);
    for (const [thing, message] of this.waitingThings) lost.push({ thing, message });
    const question = this.questions.drop();
    if (question && question.member === undefined) lost.push(this.lostWords(this.sent[question.about - 1], end));
    for (const prompt of this.prompts) {
      const { message } = prompt;
      // The teacher waits for this one, and the 組長 did not come to its work or to an answer.
      if (prompt.given && !prompt.stopped && message?.delegation !== undefined && !message.records.length && (!message.spoke || message.started)) lost.push(this.lostWords(message, end));
      // What the 組長 did not get yet goes to the new one, but not a notice about the old work.
      if (prompt.given || prompt.kind !== "message") prompt.stopped = true;
    }
    this.reading = [...this.prompts].flatMap(({ message, stopped }) => (message && !stopped ? [message] : []));
    this.forgetWork();
    this.oldSent = this.sent.length - this.reading.length;
    this.toolGate.turnOver();
    this.placeChanged();
    // That something starts is old now.
    this.unsaid = this.unsaid.filter(({ until }) => until !== "newer");
    const things = [...new Set(lost.map(({ thing }) => thing).filter(Boolean))];
    this.leadIsNew = TEXT.leadIsNew(things);
    const about = lost.flatMap(({ message }) => message ?? []).at(-1) ?? this.sent.at(-1);
    if (lost.length && about) this.tellEnd(about, things.join("、"), end);
  }

  /** No 組員 had this. */
  private lostWords(message: Sent, end: CommandEnd): { thing: string; message: Sent } {
    if (!message.records.length) this.endRecord(this.beginRecord(message, ""), end);
    return { thing: message.words, message };
  }

  /** The connection to Claude Code tells it: 組員 `id` takes a step. */
  memberStep(id: string, title: string): void {
    const member = this.members.get(id);
    if (member && member.state !== "stopped") member.record.entries.push({ kind: "step", title, at: this.ports.clock.now() });
  }

  history(): CommandRecord[] {
    return this.records.list();
  }

  /** The message that a new 組員 for `thing` is from. The 組長 does not tell it at the start, but its result does. */
  private nowFor(thing: string): Sent | undefined {
    return this.waitingThings.get(thing) ?? this.startsFor ?? this.reading[0] ?? this.sent.slice(this.oldSent).at(-1);
  }

  private beginRecord(message: Sent | undefined, thing: string): CommandRecord {
    const record = this.records.begin(message?.heard || thing, this.ports.clock.now());
    message?.records.push(record);
    return record;
  }

  /** Its work is not over. */
  private reopenRecord(record: CommandRecord) {
    this.untold.delete(record);
    for (const field of ["finishedAt", "result", "error"] as const) delete record[field];
  }

  private endRecord(record: CommandRecord, end: CommandEnd) {
    this.reopenRecord(record);
    record.finishedAt = this.ports.clock.now();
    if (end.ok) record.result = end.text;
    else record.error = end.stopped ? TEXT.cancelled : end.text;
  }

  private cancelRecord(record: CommandRecord) {
    if (record.finishedAt === undefined) this.endRecord(record, { ok: false, stopped: true, text: "" });
  }

  /** The turn in which the 組長 opens files is stopped. */
  private cancelOpens() {
    for (const record of this.opened.values()) this.cancelRecord(record);
    this.opened.clear();
  }

  /** The record of a result. Without a 組員 in it, the 組長 can have forgotten to tell the one that is done. */
  private recordOf(message: Sent, id?: string): CommandRecord {
    const member = this.members.get(id ?? "");
    if (member) {
      const { record } = member;
      if (!record.additions) this.belongsTo(message, record);
      return record;
    }
    for (const [step, record] of this.opened) {
      this.opened.delete(step);
      this.belongsTo(message, record);
      return record;
    }
    const rests = [...this.members.values()].find(({ state, record }) => state === "rests" && (record.finishedAt === undefined || this.untold.has(record)) && message.records.includes(record));
    return rests?.record ?? this.beginRecord(message, "");
  }

  /** Now the 組長 tells which message this record is from. */
  private belongsTo(message: Sent, record: CommandRecord) {
    if (message.records.includes(record)) return;
    for (const one of this.sent) if (one.records.includes(record)) one.records.splice(one.records.indexOf(record), 1);
    message.records.push(record);
    record.text = message.heard || record.text;
  }

  /** The 組長 gives a message to this 組員. Is it something that the teacher added? The answer to a question is not. */
  private noteAddition(step: string, id: string, member: Member) {
    const [message] = this.reading;
    if (!message || member.asks || this.questions.answeredForNobody || this.questions.isOpenFor(id)) return;
    // The late rest of a sentence is in the text of the record already.
    if (message.matter !== this.sent.indexOf(message) + 1 || message.records.includes(member.record) || !message.heard) return;
    this.added.set(step, { record: member.record, text: message.heard });
  }

  /**
   * The 組長 stops the 組員 `id`, at work or at rest. Returns what the 組長 must know.
   * TaskStop cannot do it: Claude Code refuses it for a 組員 at rest, and the gate hears nothing of that.
   */
  stopMember(id: string): string {
    const member = this.members.get(id);
    if (!member) return TEXT.noSuchMember(id);
    if (member.state === "stopped") return TEXT.memberStoppedBefore;
    // Nothing is left to stop.
    if (member.state === "rests" && !member.asks) return TEXT.memberIsDone;
    const [stopped] = this.block([id, member]);
    this.ports.agent.stopMember(id);
    this.sayStopped([stopped]);
    // Maybe the question was which one to stop.
    this.questions.goesOn({ member: id });
    return TEXT.stoppedByLeader(tellMember(stopped), this.talk?.connected != null, this.placeFree());
  }

  resizePreview(step: "larger" | "smaller"): string {
    const width = this.talk?.video.resizePreview(step);
    return width ? `鏡頭預覽的目標寬度為 ${width}。` : "沒有鏡頭預覽。不要開啟或切換視訊。";
  }

  /** The 組長 understood that the teacher does not want the 前台 to see the video any more. Returns what the 組長 must know. */
  stopVideo(): string {
    const active = this.video.chosen !== null;
    this.video.stop();
    return active ? TEXT.videoStopped : TEXT.videoIsOff;
  }

  /**
   * The 組長 understood that the teacher wants the 前台 to see a screen or camera. Without a name or number, only a unique source of that kind opens.
   * Resolves with what the 組長 must know, after the images go out.
   */
  async sendVideo(screen?: number, camera?: true | string): Promise<string> {
    const { talk } = this;
    if (!talk?.connected) return TEXT.noCallForVideo;
    if (this.look.privacyMode) {
      // 隱私模式 hides the words of the 組長, so the 夥伴 tells the reason itself.
      this.sayTo(talk, fixed(forFront.failure(TEXT.privateNoVideo)), undefined, "newer");
      this.look.show(fixed(TEXT.privateNoVideo), true);
      return TEXT.videoIsPrivate;
    }
    let source;
    if (camera !== undefined) {
      const cameras = await talk.video.findCameras();
      if (!cameras || this.talk !== talk || !this.video.canSend) return TEXT.videoDropped;
      if (!cameras.length) {
        talk.video.stop();
        this.look.show(fixed(TEXT.noCamera), true);
        return TEXT.videoFailed(TEXT.noCamera);
      }
      source = camera === true ? (cameras.length === 1 ? cameras[0] : undefined) : cameras.find((item) => item.name === TEXT.cameraName(camera));
      if (!source) return TEXT.whichCamera(cameras.map((item) => item.name));
    } else {
      const sources = this.ports.screens.list();
      source = screen === undefined && sources.length === 1 ? sources[0] : sources[(screen ?? 0) - 1];
      if (!source) return TEXT.whichScreen(sources.map(({ id, name, place }, i) => ({ name, place, main: i === 0, sent: talk.video.source?.id === id })));
    }
    const problem = await talk.video.send(source);
    if (problem !== null) return TEXT.videoFailed(problem);
    return talk.video.chosen?.id === source.id ? TEXT.videoSent(source.name) : TEXT.videoDropped;
  }

  /** The 組長 understood that the teacher wants to end the 通話. The 組員 go on. Returns what the 組長 must know. */
  hangUp(): string {
    if (!this.talk) return TEXT.noCall;
    this.endCall(undefined, "the 組長 hung up");
    return TEXT.hungUp;
  }

  /** A 聽寫 of the teacher starts, or its text is pasted. Until then the 前台 hears nothing, and steps that use the 畫面 wait. */
  dictating(on: boolean): void {
    this.dictation = on;
    this.updateHearing();
    this.look.ring();
    this.toolGate.check();
    this.look.render();
  }

  /** The teacher pressed the 耳機鍵 two times: 聽寫. */
  dictate(): void {
    this.dictations.start();
  }

  wakeKeyDown(): void {
    this.dictations.keyDown();
  }

  wakeKeyUp(): void {
    if (this.dictations.keyUp()) this.click("wake key");
    this.sayUnsaid(); // After the click: a tap can end the 通話.
  }

  wakeKeyLost(): void {
    this.dictations.keyLost();
    this.sayUnsaid();
    this.look.keyLost(TEXT.wakeKeyLost);
  }

  earphoneKeyLost(): void {
    this.look.keyLost(TEXT.earphoneKeyLost);
  }

  speechEnded(): void {
    this.dictations.speechEnded();
  }

  async recorded(recording: Recording): Promise<void> {
    await this.dictations.recorded(recording);
    this.sayUnsaid();
  }

  /** A new 夥伴語言 applies to the next 通話 and to the next 聽寫. */
  languageChanged(language: BuddyLanguage): void {
    this.language = language;
    this.dictations.language = language;
  }

  /** 隱私模式 applies from the next words. The bubble changes at once, and the 視訊 stops. */
  settingsChanged({ privacyMode }: Partial<OutputOptions>): void {
    if (privacyMode === undefined) return;
    this.look.privacyMode = privacyMode;
    if (privacyMode) this.video.stop();
    this.look.render();
  }

  heardWordsChanged(words: HeardWords): void {
    this.dictations.endPhrases = words.endPhrases;
  }

  private updateHearing() {
    const hearing = !this.dictation && !this.asleep;
    if (hearing === this.hearing) return;
    this.hearing = hearing;
    this.talk?.call.setHearing(hearing);
  }

  /** No sound goes out from here on. So after the sleep, nothing is sent before the 夥伴 knows how long it was. */
  computerSleeps(): void {
    this.asleep = true;
    this.talk?.guard?.sleeps();
    this.updateHearing();
  }

  computerWoke(): void {
    // A 通話 that was not connected yet has no good report. The teacher starts it again.
    if (this.talk?.guard) this.talk.guard.woke();
    else if (this.talk) this.endCall(TEXT.callSlept);
    this.asleep = false;
    this.updateHearing();
  }

  readonly video: VideoControl = this.videoControl();

  private videoControl(): VideoControl {
    const buddy = this;
    return {
      get canSend() {
        return buddy.talk?.connected != null && !buddy.look.privacyMode;
      },
      async cameras() {
        const talk = buddy.talk;
        if (!talk || !this.canSend) return [];
        const cameras = await talk.call.cameras();
        return talk === buddy.talk && this.canSend ? cameras : [];
      },
      get chosen() {
        return buddy.talk?.video.chosen?.id ?? null;
      },
      send(source) {
        if (this.canSend) void buddy.talk?.video.send(source);
      },
      stop: () => buddy.talk?.video.stop(),
    };
  }

  /** 「全部停止」 in the menu. It needs no 通話 and no network. It also stops what the teacher said just before. */
  stopAll(): void {
    this.stop(true, this.talk?.connected?.now());
  }

  /**
   * 「開新對話」, from the menu or said: the 通話 ends, every 組員 stops, and a new 組長 starts. Nobody hears of what was before.
   * When Claude Code cannot do it, the old 組長 goes on, and it knows what was stopped.
   */
  newConversation(): Promise<void> {
    const stopped = this.forget();
    // Nothing went to the session that comes, so it is still new.
    if (this.renewing) return this.renewing;
    if (this.ended) this.startAgain();
    const { ready } = this;
    this.renewing = this.renew(ready, stopped);
    this.ready = this.renewing.then(() => ready);
    this.ready.catch(() => {}); // Each message tells it.
    return this.renewing;
  }

  private async renew(ready: Promise<void>, stopped: Stopped[]) {
    let problem: string | null = null;
    // Before Claude Code is ready, nothing went to its first session, so that one is still new.
    const unused = this.preparing;
    try {
      await ready;
      if (!unused) await this.ports.agent.newConversation();
    } catch (err) {
      problem = reasonOf(err);
    }
    this.renewing = null;
    // A step of the old 組長 must not hold back the first one of the new 組長.
    this.toolGate.turnOver();
    // When Claude Code ended during this, the next text starts a new 組長 anyway.
    if (problem === null || (this.ended && !unused)) return this.look.show(fixed(TEXT.newConversationDone));
    this.look.show(failure(TEXT.newConversationFailed(problem)), true);
    if (!this.ended) void this.notify(TEXT.stopNotice("all", stopped.map(tellMember), false, ""));
  }

  /** Stop everything, and forget it. Returns what was stopped. */
  private forget(): Stopped[] {
    const { busy } = this;
    const stopped = this.block(...busy, ...this.asking);
    for (const { thing } of this.starting.filter((one) => !one.stopped)) stopped.push({ member: null, thing, steps: 0, tools: [] });
    this.ports.agent.cancel();
    for (const [id] of busy) this.ports.agent.stopMember(id);
    for (const { record } of [...this.members.values(), ...this.starting]) this.cancelRecord(record);
    this.cancelOpens();
    this.reading = [];
    for (const prompt of this.prompts) prompt.stopped = true;
    this.prompts.clear();
    this.oldSent = this.sent.length;
    this.leadIsNew = null;
    this.forgetWork();
    this.reports.clear();
    this.talk?.connected?.messages.drop(Infinity);
    this.endCall(undefined, "new conversation");
    this.look.silence();
    this.conversation = new Conversation();
    return stopped;
  }

  /** The session of the 組長 is over: nothing of its work goes on, and nobody asks or agrees for it. */
  private forgetWork() {
    this.startsFor = null;
    this.added.clear();
    this.opened.clear();
    for (const id of this.members.keys()) this.leaveBehind(id);
    this.members.clear();
    this.starting = [];
    this.held = [];
    this.additions.clear();
    this.grants.clear();
    this.notAgreed = null;
    this.waitingThings.clear();
    this.holds.clear();
    this.asksWhich = false;
    this.stopRead = Promise.resolve();
    this.ends = this.endsRead = 0;
    this.questions.clear();
  }

  /** This 組員 belongs to an earlier 對話, or to a Claude Code that ended. */
  private leaveBehind(id: string) {
    this.oldMembers.add(id);
    this.toolGate.stop(id);
    this.screen.release(id, true);
  }

  /** The 組長 speaks to the teacher. Only these words go to the 前台. Returns what the 組長 must know. */
  say({ text, about, kind, thing, read, member, failed }: LeadSays): string {
    if (this.renewing || (about > 0 && about <= this.oldSent)) return TEXT.oldConversation;
    const message = this.sent[about - 1];
    if (!message) return TEXT.noSuchMessage(about, this.sent.length);
    // The teacher can say no now. So nothing that the teacher agreed to before counts any more.
    const gone = kind === "question" && this.dropAgreed(member) ? TEXT.consentsGone : "";
    if (kind !== "question") {
      this.questions.toldAbout(about, member, this.members.get(member ?? "")?.since);
      if (kind === "done" && member !== undefined && !this.questions.isOpenFor(member)) this.asksNoMore({ member });
      this.holds.delete(message.matter);
    }
    if (kind === "start" && message.started) return TEXT.startSaidBefore;
    if (kind === "done") return this.tellResult(message, thing || this.members.get(member ?? "")?.thing || message.words, { ok: !failed, text }, member);
    if (kind === "question") return this.ask(message, { text, about, thing, read, member }) + gone;
    const { talk } = this;
    if (!talk?.connected) return TEXT.callIsOver;
    const own = kind === "other" && talk === message.talk && !message.frontAnswered ? answerOfFront(message) : "";
    if (own) {
      // One time only: the 組長 can still speak when the 前台 was wrong.
      message.frontAnswered = true;
      return TEXT.frontAnswered(own);
    }
    // 隱私模式 leaves nothing of it. Then the 前台 must not wait for more words about its 派工.
    message.spoke ||= kind === "start" || !this.look.privacyMode;
    if (kind === "start") {
      message.started = true;
      this.startsFor = message;
      this.sayTo(talk, secret(forFront.narration(text)), message, "newer");
      this.look.starts(secret(text));
    } else this.sayTo(talk, secret(text), message, "call");
    return TEXT.saidIt;
  }

  /** The 組長 asks the teacher. Without a connected 通話, the question waits for the next one. Returns what the 組長 must know. */
  private ask(message: Sent, { text, about, thing, read, member }: Omit<LeadSays, "kind">): string {
    if (!thing) return TEXT.questionNeedsThing;
    // Also when the question must wait: its work is not done.
    const asker = this.members.get(member ?? "");
    if (asker) {
      this.waitsForTeacher(asker);
      // It stopped its work to ask.
      if (this.untold.has(asker.record)) this.reopenRecord(asker.record);
    }
    const wait = this.asksWhich ? null : this.questions.refuse(about, member);
    if (wait !== null) return wait;
    const talk = this.talk?.connected ? this.talk : null;
    const newest = this.sent.length;
    const unread = talk?.connected?.messages.waiting ? TEXT.questionHeld : read !== newest ? TEXT.questionUnread(newest) : null;
    const holds = this.holds.get(message.matter) ?? 0;
    if (unread !== null && holds < MAX_HOLDS) {
      this.holds.set(message.matter, holds + 1);
      return unread;
    }
    this.holds.clear();
    this.asksWhich = false;
    message.spoke = true;
    const named = TEXT.questionAbout(thing, text, this.spoken);
    const putOff = this.questions.asked(talk?.connected ? { talk, askedMs: talk.connected.now() } : null, { about, text, named, member });
    if (talk && !this.quiet) this.sayNow(talk, fixed(forFront.question(named)), message);
    if (!talk) {
      this.look.clearNotice();
      this.look.ring("question");
      this.look.render();
    }
    return (talk ? TEXT.questionAsked : TEXT.questionKept) + (putOff ? TEXT.questionPutOff(putOff.text, putOff.about) : "");
  }

  /** A thing is over. The teacher hears it now or in the next 通話. `name`: the thing. Returns what the 組長 must know. */
  private tellResult(message: Sent, name: string, end: CommandEnd, member?: string): string {
    if (this.members.get(member ?? "")?.state !== "stopped") this.endRecord(this.recordOf(message, member), end);
    return this.tellEnd(message, name, end);
  }

  private tellEnd(message: Sent, name: string, end: CommandEnd): string {
    name ||= this.spoken === "en" ? TEXT.someThingEnglish : TEXT.someThing;
    this.reports.add(message, name, end, this.dictation, this.spoken);
    this.conversation.ended(name, end, this.ports.clock.now());
    message.spoke = true;
    const { talk } = this;
    if (talk?.connected) {
      // It can be about several things.
      const words = end.interrupted ? { ...end, text: TEXT.questionAbout(name, end.text, this.spoken) } : end;
      this.sayTo(talk, endForFront(words), message, "said");
      this.look.show(ofEnd(words), !end.ok, true);
      return TEXT.saidIt;
    }
    this.look.ring("result");
    this.look.clearNotice();
    if (end.ok) this.look.render();
    else this.look.show(this.reports.newest!, true);
    return TEXT.resultKept;
  }

  /** The 前台 of a connected 通話 gets words to say, or after the 聽寫 when one goes on. `about`: the message that they belong to. */
  private sayTo(talk: Talk, words: Output, about: Source | undefined, until: Unsaid["until"]) {
    if (!this.dictation) return this.sayNow(talk, words, about);
    this.unsaid = this.unsaid.filter((one) => one.until !== "newer" || !about || one.about !== about);
    this.unsaid.push({ words, about, until });
  }

  /** The only way for words to the 前台. Only its own 通話 knows a 派工. */
  private sayNow(talk: Talk, words: Output, about?: Source) {
    const text = shown(words, this.look.privacyMode);
    if (text === null) return;
    if (talk.connected) talk.saidAt.push(talk.connected.now());
    talk.call.say(text, talk === about?.talk ? about.delegation : undefined);
  }

  /** The 前台 must not get a new text to say now. */
  private get quiet(): boolean {
    return this.dictation || this.unsaid.length > 0;
  }

  /** The 聽寫 is over: say what waited, and the question last. */
  private sayUnsaid() {
    const { talk } = this;
    if (!talk?.connected || this.dictation) return;
    const waited = this.unsaid.splice(0);
    for (const { words, about, until } of waited) {
      if (until === "said" && about) this.reports.told(about);
      this.sayNow(talk, words, about);
    }
    this.questions.speakAgain();
  }

  /** A 權限開關 is off, and a 組員 needs it. The 組長 asks the teacher. `member`: its agentId. Resolves with the optionId of the answer. */
  async permissionRequest(ask: PermissionAsk, member: string): Promise<string | null> {
    if (this.renewing || this.oldMembers.has(member)) return ask.options.find((o) => o.kind === "reject_once")?.optionId ?? null;
    const grant = this.grants.get(member);
    // The teacher agreed to this step before. To read the window again belongs to it.
    if (grant && (grant.tool === ask.tool || readsWindow(ask.tool ?? "") || showsPage(ask.tool ?? ""))) {
      if (grant.tool === ask.tool) this.grants.delete(member);
      return ask.options.find((o) => o.kind === "allow_once")?.optionId ?? null;
    }
    // The teacher is asked again.
    this.grants.delete(member);
    const answer = this.questions.permission(ask, member, () => {
      this.placeChanged();
      return this.placeFree();
    });
    this.screen.waitsForTeacher(member);
    const optionId = await answer;
    if (this.oldMembers.has(member)) return optionId;
    this.worksAgain(member);
    if (this.grants.has(member)) return optionId;
    this.asksNoMore({ member });
    if (optionId !== ask.options.find((o) => o.kind === "allow_once")?.optionId) this.dropAgreed(member);
    return optionId;
  }

  /** Forget what the teacher agreed to for this 組員. Without a `member` that the 夥伴 knows, nobody knows whom it is about, so for all of them. Returns if a registered 同意 was there. */
  private dropAgreed(member?: string): boolean {
    let dropped = false;
    for (const id of new Set([...(this.members.has(member ?? "") ? [] : this.members.keys()), ...(member === undefined ? [] : [member])])) {
      this.grants.delete(id);
      if (this.toolGate.dropConsent(id)) dropped = true;
    }
    return dropped;
  }

  /** Nothing that the teacher agreed to until now counts any more. `why`: for the 組長. `gone`: a 同意 was cancelled before, and the 組長 does not know it. */
  private agreedNoMore(why: string, gone = false) {
    this.notAgreed = { why, told: false, stop: this.notAgreed?.stop };
    if (this.forgetAgreed() || gone) this.tellNotAgreed();
  }

  /** Returns if the teacher had agreed to something. */
  private forgetAgreed(): boolean {
    const granted = this.grants.size > 0;
    const registered = this.dropAgreed();
    return this.questions.forgetAnswers() || granted || registered;
  }

  /** The 組長 gets words of the teacher from `fromMs` on. Are some of them new after the 「停」 that did not say which one? */
  private saysNew(talk: Talk, fromMs: number): boolean {
    const stop = this.notAgreed?.stop;
    if (!stop) return true;
    const afterMs = stop.talk === talk ? stop.endMs : -Infinity;
    // The whole sentence, because its rest can come later: 「停」 and then 「下來」 is still only 「停」, but 「停」 and then 「名單那個」 is new.
    return talk.transcript.between(Math.max(fromMs, afterMs), Infinity).some((one) => one.text !== "" && one.endMs > afterMs && !one.says(STOP));
  }

  /** The words that the 夥伴 took for the echo can be 「不要」. The message to the 組長 tells it, or a notice. Returns if the teacher had agreed to something. */
  private maybeSaidNo(): boolean {
    // The 組長 does not know an older reason from this message.
    this.tellNotAgreed();
    this.notAgreed = { why: TEXT.maybeEcho, told: true, stop: this.notAgreed?.stop };
    this.questions.maybeAnswered();
    return this.forgetAgreed();
  }

  private tellNotAgreed() {
    const { notAgreed } = this;
    if (!notAgreed || notAgreed.told) return;
    notAgreed.told = true;
    void this.notify(notAgreed.why === TEXT.maybeEcho ? TEXT.maybeEchoNotice : TEXT.agreedGone(notAgreed.why)).then((read) => (notAgreed.told = read));
  }

  /** The teacher answered this 組員, or the time for it is over. It goes on, before all that did not start yet. */
  private worksAgain(id: string) {
    if (this.members.get(id)?.state === "stopped") return;
    this.screen.answeredFor(id);
    if (this.atWork > MAX_MEMBERS && !this.held.includes(id)) this.held.push(id);
  }

  /** The teacher agreed to a step of this 組員. Must it come again, so that the 組員 reads the window first, or so that it waits for the last words? */
  private mustComeAgain(id: string, tool = ""): boolean {
    this.worksAgain(id);
    if (!this.readsLastWords && !this.held.includes(id) && (!usesScreen(tool) || (!needsRead(tool) && !this.dictation && this.screen.takeFree(id)))) return false;
    this.grants.set(id, { tool, ends: null });
    const member = this.members.get(id);
    if (member) this.waitsForTeacher(member);
    return true;
  }

  private waitsForTeacher(member: Member) {
    member.asks = true;
    member.answered = false;
  }

  private asksNoMore(question: { member?: string } | null | undefined) {
    const member = this.members.get(question?.member ?? "");
    if (member) member.asks = false;
  }

  /** The 組長 read the answer of the teacher to permission request number `request`. Returns what the 組長 must know. */
  answerPermission(request: number, agree: boolean): string {
    return this.questions.answerPermission(request, agree, (member, tool) => this.mustComeAgain(member, tool));
  }

  private callEvent(talk: Talk, event: CallEvent) {
    if (event.type === "connected") {
      const connectedAt = this.ports.clock.now();
      const now = () => this.ports.clock.now() - connectedAt;
      const messages = new TeamMessages(this.ports.clock, talk.transcript, now, talk.saidAt, {
        onMessage: (message) => {
          void this.send(talk, message, now());
          // The steps that waited for it.
          this.toolGate.check();
        },
        onReplaced: (delegation) => talk.call.say("", delegation),
        onMaybeEcho: () => {
          this.maybeSaidNo();
          this.notAgreed!.told = false;
          this.tellNotAgreed();
        },
        awaitsAnswer: (startMs) => this.questions.awaitsAnswer(talk, startMs),
      });
      talk.connected = { messages, now, at: connectedAt };
      // The sound tells the teacher that the 前台 hears now.
      this.look.connected();
      talk.guard = new CallGuard(this.ports.clock, talk.call, event.expiresAt, (problem) => this.endCall(problem));
      const connected = { transcript: talk.transcript, now, frontSpeaks: () => talk.frontSpeaks };
      this.questions.connected(talk, connected);
      this.reports.connected(connected);
    } else if (event.type === "words") {
      if (!event.text.trim()) return;
      talk.transcript.hear(event);
      talk.connected?.messages.heard();
      talk.dispatches.update();
      // New words can show that it was no 「不要」.
      this.toolGate.check();
      if (event.who !== "front") return;
      this.frontSpoke();
    } else if (event.type === "sound") {
      talk.frontSpeaks = event.on;
      if (!event.on) this.frontSpoke();
    } else if (event.type === "delegation") {
      if (talk.dispatches.has(event.id)) return;
      talk.connected?.messages.dispatched(event.id);
      talk.dispatches.add(event.id, event.atMs);
    } else if (event.type === "videoLost") talk.video.lost(event.source, event.problem);
    else this.endCall(event.problem, event.problem ?? "the 夥伴 ends"); // Only the end of the 夥伴 gives no problem (LiveCalls.endAll).
  }

  /** 「下一頁」 and 「上一頁」: a 快速動作. When PowerPoint shows no slides, the teacher can mean another program, and that is for the 組長. */
  private async turnPage(talk: Talk, delegation: string, to: PageTurn, sentence: TeacherSentence) {
    const messages = talk.connected?.messages;
    if (!messages) return;
    messages.take(delegation, sentence);
    this.toolGate.check();
    try {
      if (!(await this.ports.slides.turn(to))) return messages.giveBack(delegation, sentence);
    } catch (err) {
      this.ports.log?.(`slides: ${reasonOf(err)}`);
      if (this.talk?.connected) this.sayTo(this.talk, fixed(forFront.failure(TEXT.pageNotTurned)), { talk, delegation }, "newer");
      return this.look.show(fixed(TEXT.pageNotTurned), true);
    }
    if (this.talk !== talk) return;
    talk.call.say("", delegation);
  }

  /** The 前台 said something, or its voice stopped. */
  private frontSpoke() {
    this.reports.frontSpoke();
    this.questions.frontSpoke();
  }

  /** 「停」 and 「全部停」 come without a 派工. The same sentence can come again with more words: never do it twice. */
  private stopWhenSaid(talk: Talk, sentence: TeacherSentence) {
    const all = sentence.says(STOP_ALL);
    if (!all && !sentence.says(STOP)) return;
    const { untilMs, all: wasAll } = talk.lastStop;
    talk.lastStop = { untilMs: sentence.endMs, all };
    if (sentence.startMs <= untilMs && (wasAll || !all)) return;
    this.stop(all, sentence.startMs);
  }

  /**
   * `all` false: only the one 組員 at work, or of several the one that has the 畫面, because the teacher sees that one. When none has it,
   * the 組長 asks which one. It also asks when none works and several wait for an answer. When nothing else is there, 「停」 is about what comes next, so it stops the same as `all`.
   * `saidMs`: when the teacher said it, in the 通話.
   */
  private stop(all: boolean, saidMs?: number) {
    this.asksWhich = false;
    let atWork = this.busy;
    let starts = this.starting.filter((one) => !one.stopped);
    if (!all) {
      // One that waits for the teacher is not at work, but it is there when nothing else is.
      const working = atWork.filter(([id]) => !this.questions.waits(id));
      if (working.length + starts.length) atWork = working;
      else {
        const waiting = [...atWork, ...this.asking];
        if (waiting.length > 1) return this.askWhich(waiting);
      }
      if (atWork.length + starts.length > 1) {
        atWork = atWork.filter(([id]) => id === this.screen.user);
        if (!atWork.length) return this.askWhich();
        starts = [];
      }
    }
    for (const one of starts) {
      one.stopped = true;
      this.cancelRecord(one.record);
    }
    // First hold back all steps, then stop: so no step comes between.
    const stopped = this.block(...atWork);
    for (const { thing } of starts) stopped.push({ member: null, thing, steps: 0, tools: [] });
    const rest = all || !stopped.length;
    if (rest) this.waitingThings.clear();
    let some = stopped.length > 0;
    let ownTurn = false;
    /** The 組長 opened a file itself, so something is done. */
    let opens = false;
    /** What the 組長 did not read yet, because the cancellation also ends that notice. */
    const unread: Stopped[] = [];
    if (rest) {
      if (saidMs !== undefined && this.talk?.connected?.messages.drop(saidMs)) some = true;
      if (this.questions.drop()) some = true;
      // They stopped their work to ask.
      stopped.push(...this.block(...this.asking));
      for (const prompt of this.prompts) {
        if (prompt.stopped) continue;
        if (prompt.kind === "message") some = true;
        if (prompt.message?.opened) opens = true;
        unread.push(...prompt.tells);
        prompt.stopped = true;
      }
      ownTurn = this.ends > this.endsRead;
      this.cancelOpens();
      this.ports.agent.cancel();
    }
    for (const [id] of atWork) this.ports.agent.stopMember(id);
    // Nobody knows if a turn of its own is on, or what it is about. So say only that it stopped.
    // The teacher means the words of the 前台.
    if (!some) this.reports.hush();
    if (some || ownTurn || unread.length) this.tellStopped(rest ? "all" : "one", stopped, unread, some && !opens && !unread.length ? TEXT.stoppedBeforeStart : "");
  }

  /** `waiting`: none works, and these wait for an answer. */
  private askWhich(waiting?: [id: string, member: Member][]) {
    this.asksWhich = true;
    const { talk } = this;
    // The words that the 組長 could not read are not in the notice of the 「停」.
    this.tellNotAgreed();
    // Maybe the teacher means what needs a 同意, and maybe nobody answers. The notice tells the 組長 of it.
    this.notAgreed = { why: TEXT.stopUnanswered, told: true, stop: { talk, endMs: talk?.lastStop.untilMs ?? -Infinity } };
    const tellsGone = this.forgetAgreed();
    const things = [...(waiting ?? this.busy).map(([id, { thing }]) => TEXT.memberAtWork(thing, id)), ...this.starting.map(({ thing }) => TEXT.memberAtWork(thing, null))];
    void this.notify(TEXT.stopWhich(things, this.sent.length, waiting !== undefined), "notice", [], { talk, lost: TEXT.stopLost, tellsGone });
  }

  /** From now on, nothing of these 組員 runs, and nobody asks or agrees for them. */
  private block(...members: [id: string, member: Member][]): Stopped[] {
    const stopped = members.map(([id, member]) => {
      member.state = "stopped";
      this.cancelRecord(member.record);
      const tools = this.toolGate.stop(id);
      this.questions.stopped(id);
      this.grants.delete(id);
      return { member: id, thing: member.thing, steps: member.steps + tools.length, tools };
    });
    this.held = this.held.filter((id) => !members.some(([one]) => one === id));
    // Only now, so that the 畫面 does not go to one that also stops.
    for (const [id] of members) this.screen.release(id);
    this.placeChanged();
    return stopped;
  }

  /**
   * The teacher hears where it stopped, and the 組長 knows it too. `unread`: the teacher heard these before, but the 組長 did not read them.
   * `noMember`: how far it was when no 組員 had it.
   */
  private tellStopped(which: "one" | "all" | "other", stopped: Stopped[], unread: Stopped[] = [], noMember = "") {
    this.sayStopped(stopped, noMember);
    const tells = [...unread, ...stopped];
    const read = this.notify(TEXT.stopNotice(which, tells.map(tellMember), this.talk?.connected != null, which === "all" ? "" : this.placeFree()), which === "all" ? "allStopped" : "notice", tells);
    if (which === "all") this.stopRead = read;
  }

  private sayStopped(stopped: Stopped[], noMember = "") {
    for (const one of stopped) if (one.thing) this.conversation.ended(one.thing, { ok: false, stopped: true, text: TEXT.stopped + howFar(one) }, this.ports.clock.now());
    const { talk } = this;
    if (!talk?.connected) return;
    const goOn = [...this.busy.map(([, one]) => one), ...this.starting.filter((one) => !one.stopped)].map(({ thing }) => thing).filter(Boolean);
    const where = stopped.map((one) => TEXT.stoppedThing(one.thing, howFar(one))).join("") || noMember;
    const words = { full: TEXT.stopped + where + (goOn.length ? TEXT.othersGoOn(goOn) : ""), hidden: TEXT.stopped };
    // What starts or waits is old now.
    this.unsaid = this.unsaid.filter(({ until }) => until !== "newer");
    this.sayTo(talk, around(words, forFront.stopped), undefined, "newer");
    this.look.show(words);
  }

  /** The only way out of a 通話. A lost connection is the same as 掛斷: the 組員 go on. `problem`: what the teacher must know. `why`: for buddy.log. */
  private endCall(problem: string | undefined, why = problem) {
    const { talk } = this;
    if (!talk) return;
    this.ports.log?.(`call ends: ${why}`);
    // No more words come, so a last 「停」 does not wait for them.
    const last = talk.transcript.between(0, Infinity).at(-1);
    if (last && !last.complete) this.stopWhenSaid(talk, last);
    this.reports.disconnected();
    const waits = this.questions.unheard ? "question" : this.reports.count ? "result" : undefined;
    this.talk = null;
    for (const sentence of talk.transcript.between(-Infinity, Infinity)) if (sentence.says(HANG_UP)) talk.connected?.messages.hangUp(sentence);
    // The last words can be the answer to a question of this 通話.
    talk.connected?.messages.close();
    this.toolGate.check();
    this.questions.disconnected();
    if (talk.connected) {
      const { at } = talk.connected;
      this.conversation.add(talk.transcript.dialogue(CALL_LIMITS.lines).map(({ who, text, startMs }) => ({ who, text, at: at + startMs })));
    }
    talk.dispatches.close();
    talk.transcript.close();
    talk.guard?.close();
    this.look.callIsOver();
    // Only now: the last message for the 組長 tells what the 前台 saw.
    talk.video.close();
    void talk.call.end();
    // What the teacher did not hear to its end waits now. Without a connected 通話, its sound came already.
    this.look.ring(talk.connected ? waits : undefined);
    // The 待回報 keep the results and the question, and the bubble has the rest.
    const toShow = this.unsaid.filter(({ until }) => until === "call").at(-1);
    this.unsaid = [];
    if (problem !== undefined) this.look.show(fixed(problem), true);
    else if (toShow) this.look.show(toShow.words);
    else this.look.render();
  }

  /** What the 組長 writes in its turn goes nowhere: it speaks only with say(). */
  private async send(talk: Talk, { reason, lines, delegation, dispatchedMs, maybeEcho }: TeamMessage, nowMs: number) {
    const teacher = lines.filter(isTeacher).at(-1);
    // Without new words, the 派工 is about the sentence before it.
    const before = this.sent.filter((m) => m.talk === talk).at(-1);
    const teacherMs = teacher?.startMs ?? before?.teacherMs ?? nowMs;
    // The order of the lines does not show it: a line stands where it starts.
    const early = (line: Line) => this.questions.tooEarly(talk, line.startMs);
    if (teacher) {
      this.questions.told(talk, teacher.startMs);
      // The 組長 remembers what the teacher agreed to, so it must know this before it reads the new words.
      this.tellNotAgreed();
      if (this.saysNew(talk, lines.find(isTeacher)!.startMs)) this.notAgreed = null;
      // An answer before the 「停」 can come only now.
      else this.questions.forgetAnswers();
    }
    const tellsGone = maybeEcho && this.maybeSaidNo();
    const matter = reason === "rest" && before ? before.matter : this.sent.length + 1;
    const words = teacher?.text ?? before?.words ?? "";
    const rest = matter <= this.sent.length ? before : undefined;
    const heard = rest ? rest.heard + (teacher?.text ?? "") : words;
    if (rest) {
      rest.heard = heard;
      for (const record of rest.records) record.text = heard;
    }
    const message: Sent = { talk, delegation, teacherMs, words, heard, records: rest?.records ?? [], matter, spoke: false, started: false, frontAnswered: false, acted: false, opened: false };
    const n = this.sent.push(message);
    this.reading.push(message);
    // How long the teacher waits before the 組長 gets it (VC-790).
    const waited = [...(teacher ? [`${nowMs - teacher.endMs}ms after the teacher`] : []), ...(dispatchedMs === undefined ? [] : [`${nowMs - dispatchedMs}ms after the 派工`])];
    if (waited.length) this.ports.log?.(`message ${n} to the 組長: ${waited.join(", ")}`);
    const about = TEXT.messageAbout(n, reason, teacher !== undefined, maybeEcho);
    const { source: video } = talk.video;
    const text = [...lines.map((line) => `${!isTeacher(line) ? "前台" : early(line) ? TEXT.teacherTooEarly : "老師"}：${line.text}`), ...(video ? [TEXT.leadVideo(video.name, video.place)] : []), about].join("\n");
    if (this.ended) this.startAgain();
    if (delegation !== undefined && this.preparing && this.talk === talk) this.sayTo(talk, fixed(TEXT.stillStarting), message, "newer");
    const lost = ((teacher ? TEXT.wordsLost(lines.filter(isTeacher).map((line) => line.text).join("")) : "") + (maybeEcho ? TEXT.maybeEchoLost : "")) || undefined;
    try {
      // At 掛斷, also a 派工 without new words: nothing comes after it.
      const read = await this.prompt(text, "message", [], teacher || maybeEcho || this.talk !== talk ? { talk, lost, tellsGone } : undefined, message);
      if (read !== "unsent") this.countExtra(n, message, reason, lines.filter(isTeacher).length, read === "stopped");
    } catch (err) {
      // Without a 派工, the teacher does not wait for anything.
      if (delegation !== undefined && n > this.oldSent) this.tellResult(message, words, { ok: false, text: reasonOf(err) });
      // Claude Code ended, and the teacher heard of it with another 派工.
      else if (delegation !== undefined && this.talk === talk && !message.spoke) talk.call.say("", delegation);
      return;
    } finally {
      if (this.reading.includes(message)) this.startsFor = null;
      this.reading = this.reading.filter((one) => one !== message);
      // Its turn is over, so no result comes any more.
      for (const [step, { finishedAt }] of this.opened) if (finishedAt !== undefined) this.opened.delete(step);
    }
    // The 前台 must not wait for words about a 派工 that has nothing to do.
    if (delegation !== undefined && this.talk === talk && !message.spoke) talk.call.say("", delegation);
  }

  /**
   * Words that are not for the 夥伴, such as a lecture, can go to the 組長 with the others (ADR 0012). The teacher wants to know how often,
   * so buddy.log gets a number and never the words. Nobody knows which words they are, so this counts each message that has
   * another sentence before the last one, or that the 組長 did nothing with. It can count too many, for example a command with a break in it.
   * It can also miss some: without a break of 0.7 seconds, a lecture and the command after it are one sentence.
   * One sentence that the 前台 answered has its own number: it can be a chat, which needs nothing from the 組長, or a lecture.
   */
  private countExtra(n: number, { acted, spoke }: Sent, reason: MessageReason, sentences: number, stopped: boolean) {
    if (!sentences) return;
    const nothingDone = !stopped && !acted && !spoke;
    if (reason === "answered" && sentences === 1 && nothingDone) this.ports.log?.(`one sentence that the 前台 answered went to the 組長: ${++this.answeredMessages} times (message ${n})`);
    const ignored = reason !== "answered" && nothingDone;
    if (sentences < 2 && !ignored) return;
    this.ports.log?.(`maybe extra words to the 組長: ${++this.extraMessages} times (message ${n}, ${reason}, ${sentences} sentences${ignored ? ", nothing done" : ""})`);
  }

  /** The 組長 reads a text of the 夥伴. Resolves with false when it did not get it. */
  private notify(text: string, kind: "notice" | "allStopped" = "notice", tells: Stopped[] = [], said?: Said): Promise<boolean> {
    return this.prompt(text, kind, tells, said).then(() => true, () => {
      // Without the reason: it comes from Claude Code, and it can have words of the teacher.
      this.ports.log?.("the 組長 did not get a notice");
      return false;
    });
  }

  /** "unsent": it was stopped before the 組長 got it. */
  private async prompt(text: string, kind: Prompt["kind"], tells: Stopped[] = [], said?: Said, message?: Sent): Promise<"read" | "stopped" | "unsent"> {
    const prompt: Prompt = { kind, tells, said, message, stopped: false, given: false };
    // Later, the next 通話 can have another one.
    const language = said?.talk?.language ?? this.spoken;
    this.prompts.add(prompt);
    const { stopRead } = this;
    try {
      await this.ready;
      if (kind !== "allStopped") await stopRead;
      let ends = await this.give(prompt, text, language);
      // Claude Code was gone already, and only this text showed it. The new one gets it, but only one more time.
      if (ends === "unsent" && !prompt.stopped) ends = await this.give(prompt, text, language, true);
      if (ends === "unsent") return "unsent";
      // The 組長 does one turn after the other. A cancelled prompt can be over before the turns in front of it.
      if (prompt.stopped) return "stopped";
      this.endsRead = ends;
      return "read";
    } catch (err) {
      // Before the steps that wait go on.
      if (said?.lost && !prompt.stopped) this.agreedNoMore(said.lost, said.tellsGone);
      throw err;
    } finally {
      this.prompts.delete(prompt);
      if (said) this.toolGate.check();
    }
  }

  /** One try of prompt(). Returns how many 組員 had ended before the 組長 got it. "unsent": it did not get it. `last`: then it is an error. */
  private async give(prompt: Prompt, text: string, language: BuddyLanguage, last = false): Promise<number | "unsent"> {
    // Claude Code can have ended while this text waited.
    if (this.ended && !prompt.stopped) this.startAgain();
    await this.ready;
    if (prompt.stopped) return "unsent";
    prompt.given = true;
    const { ends, leadIsNew } = this;
    if (leadIsNew !== null) text = `${leadIsNew}\n${text}`;
    this.leadIsNew = null;
    this.ports.permissions?.apply(permissionRules(this.switches));
    try {
      await this.ports.agent.prompt(text, { onStep: () => {}, onNarration: () => {}, onNotSent: () => void (prompt.given = false) }, language);
      return ends;
    } catch (err) {
      if (prompt.given || last) throw err;
      return "unsent";
    }
  }

  /**
   * The 組長 did not finish something that the teacher said in a 通話 that is over. It can say 「不要」 or 「停」, and nobody can say it again.
   * So until then, no step of a 組員 starts.
   */
  private get readsLastWords(): boolean {
    return [...this.prompts].some(({ said }) => said && said.talk !== this.talk);
  }

  /** The rules for the steps of the 組長 and of the 組員 that the gate alone does not know. */
  private refuse(tool: string, by: string, input: StepInput, id: string): string | null {
    if (by !== "") {
      // It goes on after the 組員 is done, and then the 夥伴 cannot stop it.
      if (tool === "Monitor" || ((tool === "Bash" || tool === "PowerShell") && input.run_in_background === true)) return TEXT.memberWorksInFront;
      // The 夥伴 does not hear of a subagent of a 組員, so it could not stop it.
      return { [START_MEMBER]: TEXT.memberCannotStart, [SAY]: TEXT.memberCannotSpeak, [ANSWER_PERMISSION]: TEXT.memberCannotPermit, [STOP_MEMBER]: TEXT.memberCannotStop, [STOP_VIDEO]: TEXT.memberCannotStopVideo, [SEND_VIDEO]: TEXT.memberCannotSendVideo, [RESIZE_PREVIEW]: TEXT.memberCannotResizePreview, [END_CALL]: TEXT.memberCannotHangUp }[tool] ?? null;
    }
    // Claude Code needs a moment to end a turn that was stopped, also one without a prompt. The end of the notice shows that it is over. stop_video and hang_up may still run: they only end what the 前台 sees, or the 通話.
    if (tool !== STOP_VIDEO && tool !== END_CALL && [...this.prompts].some((prompt) => prompt.stopped || prompt.kind === "allStopped")) return TEXT.leaderStopped;
    if (tool === REGISTER_CONSENT && this.notAgreed) return TEXT.cannotRegister(this.notAgreed.why);
    if (tool === "TaskStop") return TEXT.useStopMember;
    if (!LEAD_TOOLS.has(tool)) return TEXT.onlyMembersWork;
    if (tool === CALL_MEMBER) {
      if (this.oldMembers.has(String(input.to))) return TEXT.memberStopped;
      const member = this.members.get(String(input.to));
      if (member?.state === "stopped") return TEXT.memberStopped;
      const grant = this.grants.get(String(input.to));
      // It can end before it reads the message. Then Claude Code calls it again by itself (seen with the real one, VC-655).
      if (grant) grant.ends = member?.state === "works" ? 2 : 1;
      if (member?.state === "works" && this.readsLastWords && !this.additions.has(String(input.to))) this.additions.set(String(input.to), false);
      if (member?.state !== "rests") {
        if (member) this.noteAddition(id, String(input.to), member);
        return null;
      }
      // Without a name in the question, it is for the 組員 that gets a message after the answer.
      const answered = member.asks || this.questions.answeredForNobody;
      if (this.full && !answered) return this.waits(member.thing);
      this.noteAddition(id, String(input.to), member);
      member.state = "called";
      member.calledBy = id;
      if (answered) this.worksAgain(String(input.to));
      this.waitingThings.delete(member.thing);
      return null;
    }
    if (tool === OPEN_FILE) return this.opens(id);
    if (tool !== START_MEMBER) return null;
    const thing = typeof input.description === "string" ? input.description : "";
    if (this.full) return this.waits(thing);
    // Nothing was at work, so what waited before is started or not wanted any more.
    if (!this.atWork) this.waitingThings.clear();
    this.starting.push({ id, thing, record: this.beginRecord(this.nowFor(thing), thing), stopped: false });
    this.waitingThings.delete(thing);
    return null;
  }

  /** The 組長 opens a file itself. It must not wait for the 畫面: in that time it could not read new words of the teacher. Not one of MAX_MEMBERS. */
  private opens(step: string): string | null {
    if (this.dictation || !this.screen.free) return TEXT.leaderCannotOpenNow;
    const record = this.beginRecord(this.nowFor(""), "");
    record.entries.push({ kind: "step", title: OPEN_FILE, at: this.ports.clock.now() });
    this.opened.set(step, record);
    if (this.reading[0]) this.reading[0].opened = true;
    return null;
  }

  /** The 組員 whose work is not over, by agentId. It can wait for a permission. */
  private get busy(): [id: string, member: Member][] {
    return [...this.members].filter(([, { state }]) => state === "works" || state === "called");
  }

  /** The 組員 that stopped their work to ask the teacher. */
  private get asking(): [id: string, member: Member][] {
    return [...this.members].filter(([, { state, asks }]) => state === "rests" && asks);
  }

  /** How many 組員 work or start now. One that waits for the teacher does not count. */
  private get atWork(): number {
    const work = this.busy.filter(([id]) => !this.questions.waits(id));
    return work.length + this.starting.filter((one) => !one.stopped).length;
  }

  /** No more 組員 can start now. */
  private get full(): boolean {
    return this.atWork >= MAX_MEMBERS;
  }

  /** For the 組長: a thing had to wait, maybe it still does, and one can start now. */
  private placeFree(): string {
    return this.waitingThings.size && !this.full ? TEXT.placeFree : "";
  }

  /** Maybe one that the teacher answered can go on now. */
  private placeChanged() {
    while (this.held.length && this.atWork - this.held.length < MAX_MEMBERS) this.held.shift();
    this.toolGate.check();
    if (!this.busy.length && !this.starting.length) this.look.workIsOver();
    else this.look.render();
  }

  /** In a 通話 the teacher hears it, one time. Returns what the 組長 must know. */
  private waits(thing: string): string {
    const { talk } = this;
    const words = { full: forFront.waits(TEXT.thingWaits(thing)), hidden: forFront.waits(TEXT.thingWaits("")) };
    if (talk?.connected && !this.waitingThings.has(thing)) this.sayTo(talk, words, undefined, "newer");
    this.waitingThings.set(thing, this.nowFor(thing));
    return TEXT.membersFull;
  }
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const howFar = ({ steps }: Stopped) => (steps ? TEXT.stoppedAfterSteps(steps) : TEXT.stoppedBeforeStart);
/** For the 組長. */
const tellMember = (one: Stopped) => TEXT.stoppedMember(one.thing, one.member, howFar(one), one.tools);

/** What the 前台 answered by itself to this message, or "". After the 組長 spoke, the 前台 can only pass on its words. */
function answerOfFront({ talk, teacherMs }: Sent): string {
  const untilMs = talk.saidAt.find((ms) => ms >= teacherMs) ?? Infinity;
  const said = talk.transcript.front(teacherMs).filter((line) => line.startMs < untilMs && !isShortAnswer(line.text));
  return said.map((line) => line.text).join("");
}
