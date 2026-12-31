// The 夥伴核心 (ADR 0008 to 0014): the teacher talks with the 前台 in a 通話, and three 組員 do the work. The 夥伴 keeps the 登記表, and Jev reads
// it to choose which thing the words of the teacher are about. It gets events through its methods and acts only through the injected ports.
import type { BuddyCore, ClickSource, VideoControl } from "./buddy-core";
import { CallDictation } from "./call-dictation";
import { CallGuard } from "./call-guard";
import { WaitingReports } from "./call-reports";
import { CallVideo } from "./call-video";
import { CALL_LIMITS, Conversation } from "./conversation";
import type { Recording } from "./dictation";
import { Dispatches } from "./dispatches";
import { HANG_UP, NEW_CONVERSATION, NEXT_PAGE, plain, PREVIOUS_PAGE, STOP, STOP_ALL } from "./fixed-phrases";
import { endForFront, forFront, frontInstructions } from "./front";
import type { HeardWords } from "./heard";
import { CommandHistory, type CommandRecord } from "./history";
import { DEFAULT_LANGUAGE, type BuddyLanguage } from "./language";
import { type Letter, Members } from "./members";
import { DEFAULT_PERMISSION_SWITCHES, type PermissionSwitches, switchForTool } from "./permissions";
import type { Call, CallBuddyPorts, CallEvent, PageTurn } from "./ports";
import { around, type CommandEnd, failure, fixed, ofEnd, type Output, type OutputOptions, secret, shown } from "./privacy";
import { type Choice, SaidLine, type Sentence } from "./said-line";
import { looksAgain, ScreenTurn } from "./screen-turn";
import type { StepInput } from "./step-check";
import type { ConfirmedAction } from "./teacher-question";
import { TeamLook } from "./team-look";
import { isTeacher, TeamMessages, type TeamMessage } from "./team-messages";
import { TeamQuestions } from "./team-questions";
import { TEXT } from "./text";
import { MEMBER_IDS, type MemberId, stepName, type Thing as AnyThing, Things } from "./things";
import { ToolGate } from "./tool-gate";
import { isShortAnswer, Transcript, type Line, type TeacherSentence } from "./transcript";

export const SAY_KINDS = ["start", "question", "done", "other"] as const;
/** One sentence of a 組員 for the teacher. `thing`: a short name for its thing. `failed`: with "done", the thing was not done. 隱私模式 leaves only this. */
export interface MemberSays { text: string; kind: (typeof SAY_KINDS)[number]; thing?: string; failed?: boolean }
/** What a 組員 can register. `permission`: one step with a tool whose 權限開關 is off. */
export type Agreed = ConfirmedAction | "permission";

const REGISTER_CONSENT = "mcp__vans__register_consent";
/** These do nothing on the computer, so they are no steps of a thing. */
const QUIET_TOOLS = new Set(["ToolSearch", "mcp__vans__say", REGISTER_CONSENT, "mcp__vans__pass_on", "mcp__vans__stop_mine"]);

/** The 前台 gets the 登記表 at most so often. */
const STATUS_MS = 3000;
/** Two orders one after the other have a shorter pause than this. An estimate. */
const SAME_BREATH_MS = 3000;
/** At most so many sentences before the last one are one text with it. With a 派工, the others are a lecture. An estimate. */
const JOINED_BEFORE = 2;
/**
 * A stop that Jev chose waits until the teacher said nothing for this time, because a part of a sentence can look like a stop (VC-812).
 * In a real 通話, the words after a pause of 2.2 seconds came 2.5 seconds after the ones before it.
 */
const STOP_QUIET_MS = 3000;
/** So long after the first such answer, the wait is over. When the teacher said more, Jev usually gets all the words one last time. */
const STOP_LIMIT_MS = 6000;
/** This many late characters are only the end of a stop: 「先不要弄」「了」. An estimate. */
const STOP_END = 2;
/** The teacher can answer 「是哪一件？」 in this time. An estimate. */
const WHICH_LIMIT_MS = 2 * 60_000;
/** A 組員 gets at most so many lines about what the others did. */
const NEWS_LINES = 20;
/** A second 派工 for the same words comes in this time (VC-329). */
const SAME_WORDS_MS = 5000;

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
  /** Finds the 派工 that the 夥伴 does itself. */
  readonly dispatches: Dispatches;
  /** Reports it to the router while it is connected, and ends it when it is dead. */
  guard: CallGuard | null;
  /** When the 前台 got words to say. */
  readonly saidAt: number[];
  readonly video: CallVideo;
  /** The last 「停」 or 「全部停」. */
  lastStop: { untilMs: number; all: boolean; words: string; startMs: number };
  /** The 夥伴 did what the sentences until this time say. */
  usedUntilMs: number;
}
/**
 * A text for the 前台 that waits for the end of a 聽寫. `until`: when nobody needs it any more.
 * "newer": there is a newer text about the same words. "call": the 通話 is over; then the bubble shows it.
 * "said": never, so the next 通話 says it.
 */
interface Unsaid { words: Output; about?: Pick<Said, "talk" | "delegation">; until: "newer" | "call" | "said" }
/** One sentence of the teacher, or some in one breath, on their way to a 組員. */
interface Said extends Sentence {
  readonly talk: Talk;
  /** `words` can be several sentences. The last one can come again with more words. */
  readonly last: { startMs: number; text: string };
  readonly endMs: number;
  /** What was said before it and nobody got yet. It can be a lecture. */
  readonly before: readonly Line[];
  /** What the 前台 saw then. The words can wait, also until the 通話 is over. */
  readonly video: { name: string; place: string } | null;
  /** Of `before`: said just before it with the same 派工, and nobody else gets it. */
  readonly also: readonly Line[];
  /** It is the late rest of that one, or that one with more words. */
  readonly restOf?: Said;
  /** The things that got it. */
  readonly things: Thing[];
  /** The 前台 got words about it. */
  spoke: boolean;
  /** The 組員 that passed it on. */
  readonly passedBy: Set<MemberId>;
}
type Thing = AnyThing<Said>;
type StopChoice = Extract<Choice<Said>, { act: "stop" }>;
/** `one`: the thing that would stop now, when the teacher did not say which one. `joining`: Jev gets it again, with what came after it. */
interface HeldStop { readonly said: Said; readonly choice: StopChoice; readonly one: Thing | null; readonly untilMs: number; joining: boolean; timer: unknown }

export class TeamBuddy implements BuddyCore {
  private talk: Talk | null = null;
  private readonly things: Things<Said>;
  private readonly line: SaidLine<Said>;
  private readonly members: Members<Said>;
  /** The words that each queued thing got, oldest first. */
  private readonly waitingWords = new Map<Thing, Said[]>();
  /** The last sentence that went out. Its late rest can still come. */
  private lastSaid: Said | null = null;
  /** The last sentence without a 派工. It can come again with more words. */
  private lastHeard: Said | null = null;
  /** The stop that waits until the teacher is quiet. */
  private held: HeldStop | null = null;
  /** The 前台 asked which thing this sentence is about. */
  private which: { said: Said; untilMs: number } | null = null;
  /** The teacher switched this tool off. `agreed`: the 組員 may do one step with it. */
  private readonly grants = new Map<string, { tool: string; agreed: boolean }>();
  /** The steps of each 組員 in this turn. */
  private readonly turnSteps = new Map<string, number>();
  /** What happened, for the 組員 that did not do it. `seen`: how many of all lines each one got. */
  private news: { of: MemberId; text: string }[] = [];
  private readonly seen = new Map<MemberId, number>();
  /** The thing of this 組員 that the teacher stopped. It does not know it yet. */
  private readonly stoppedThing = new Map<MemberId, string>();
  /** The Claude Code of these ended, so the next one knows nothing. With the things that it did not finish. */
  private readonly lostMembers = new Map<MemberId, string[]>();
  /** 開新對話 waits for the new sessions. Until then, all that comes from Claude Code is old. */
  private renewing: Promise<void> | null = null;
  /** The 指令紀錄: one record for each thing. It stays after 開新對話. */
  private readonly records = new CommandHistory();
  private readonly questions: TeamQuestions<Talk>;
  /** The results that the teacher did not hear yet. */
  private readonly reports: WaitingReports<Said>;
  private readonly look: TeamLook;
  /** What the 前台 of the next 通話 gets to know. Each 組員 has its own session for this. */
  private conversation = new Conversation();
  private ready: Promise<void> = Promise.resolve();
  /** Claude Code starts now. */
  private preparing = false;
  /** Claude Code ended by itself. The next text for a 組員 starts it again. Not at once, so one that always ends does not start again and again. */
  private ended = false;
  private readonly switches: PermissionSwitches = { ...DEFAULT_PERMISSION_SWITCHES };
  /** How many times a 組員 maybe got words that were not for the 夥伴. For buddy.log. */
  private extraWords = 0;
  readonly toolGate: ToolGate;
  private readonly screen: ScreenTurn;
  /** From the press of a 聽寫 until its text is pasted. */
  private dictation = false;
  private readonly dictations: CallDictation;
  /** What the 前台 must say after the 聽寫, oldest first. The open question comes after them. */
  private unsaid: Unsaid[] = [];
  /** What the 前台 knows of the 登記表, in `talk`. */
  private status: { talk: Talk; text: string; at: number } | null = null;
  private statusTimer: unknown = null;
  /** The computer sleeps, or goes to sleep now. */
  private asleep = false;
  /** The 夥伴語言 of the next 通話. */
  private language: BuddyLanguage = DEFAULT_LANGUAGE;
  /** The 夥伴語言 of the last 通話. All that a 組員 says is in it. */
  private spoken: BuddyLanguage = DEFAULT_LANGUAGE;
  private hearing = true;

  constructor(private readonly ports: CallBuddyPorts) {
    const { clock } = ports;
    this.questions = new TeamQuestions<Talk>(clock, {
      timeout: (member, text) => this.members.give(member, { text: TEXT.questionTimeout(text) }),
      onAsk: (named) => {
        const asks = this.things.live.find(({ member }) => this.questions.openOf(member) !== null);
        if (this.talk) this.sayNow(this.talk, fixed(forFront.question(named)), asks?.source);
      },
      onChange: () => this.look.render(),
      quiet: () => this.quiet,
    });
    this.reports = new WaitingReports<Said>(clock, {
      onSay: (said, text) => {
        if (this.talk) this.sayTo(this.talk, text, said, "said");
      },
      mustWait: () => this.quiet || this.questions.unread,
      privacyMode: () => this.look.privacyMode,
    });
    this.look = new TeamLook(clock, ports.view, {
      call: () => this.talk && { connectedAt: this.talk.connected?.at ?? null },
      preparingVideo: () => this.talk?.video.preparing ?? false,
      dictating: () => this.dictation,
      dictation: () => this.dictations.look,
      starting: () => this.notReady,
      working: () => this.things.working.length > 0,
      question: () => this.questions.waiting,
      results: () => this.reports,
    });
    this.dictations = new CallDictation(ports, {
      changed: () => this.dictating(this.dictations.active),
      translationFailed: () => this.look.showForDictation(TEXT.translationFailed),
    });
    this.screen = new ScreenTurn(clock, () => {
      this.toolGate.check();
      this.tellStatus();
    });
    this.toolGate = new ToolGate(clock, {
      working: (by) => !this.renewing && this.members.atWork(by as MemberId),
      dictating: () => this.dictation,
      waits: (by, tool, agreed) => {
        const member = by as MemberId;
        if (this.members.hasNews(member)) return TEXT.readMessageFirst;
        // Maybe the teacher wants a stop, and nobody can undo such a step.
        if (this.held && (agreed || tool === REGISTER_CONSENT)) return true;
        // The words that wait for Jev can be 「不要」.
        if (tool === REGISTER_CONSENT && (this.line.waits() || this.talk?.connected?.messages.waiting)) return true;
        return this.lastWordsWait(member) || this.talk?.connected?.messages.maybeNo === true;
      },
      screen: this.screen,
      refuse: (tool, by, input) => this.refuse(tool, by as MemberId, input),
      begins: () => this.tellStatus(),
      over: (tool, by, ok) => this.stepOver(tool, by as MemberId, ok),
    }, ports.log);
    this.members = new Members<Said>(clock, ports.agent, {
      ready: () => {
        if (this.ended) this.startAgain();
        return this.ready;
      },
      language: () => this.spoken,
      busy: (member) => this.toolGate.busy(member),
      before: (member) => this.beforeTurn(member),
      onTurnOver: (member, given, end) => this.turnOver(member, given, end),
    });
    this.things = new Things<Said>({ screen: () => this.screen.user, asked: (thing) => this.questions.openOf(thing.member), answered: (thing) => this.questions.isRead(thing.member), running: ({ member }) => member !== null && this.toolGate.running(member).some((tool) => !QUIET_TOOLS.has(tool)) });
    this.line = new SaidLine<Said>(clock, ports.jev, this.things, {
      known: (said) => (said.restOf?.things.length ? { act: "give", things: said.restOf.things, isNew: false } : undefined),
      onChoice: (said, choice, again) => this.chosen(said, choice, again),
      joined: (said) => this.withHeld(said),
      onIdle: () => {
        this.checkHeld();
        this.toolGate.check();
      },
    }, ports.log);
  }

  /** Start Claude Code. The teacher can start a 通話 before it is ready: the words wait for it. When it does not start, each 派工 tells why. */
  start(): Promise<void> {
    this.ready = this.prepare();
    return this.ready.catch(() => {});
  }

  /** Claude Code ended by itself: start it again. When it does not start, the next text tries it one more time. */
  private startAgain() {
    this.ended = false;
    this.ready = this.prepare(true);
    this.ready.catch(() => (this.ended = true)); // Each 派工 tells why.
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

  /** Claude Code cannot read anything yet. */
  private get notReady(): boolean {
    return this.preparing || this.renewing !== null;
  }

  /** The switches apply from the next step. */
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
    const open = this.things.live.map(({ name }) => name);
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
    const talk: Talk = { call, language, transcript, dispatches, video, guard: null, connected: null, frontSpeaks: false, saidAt: opening === undefined ? [] : [0], lastStop: { untilMs: -Infinity, all: false, words: "", startMs: -Infinity }, usedUntilMs: -Infinity };
    this.talk = talk;
    if (!this.hearing) call.setHearing(false);
    this.look.callStarts();
  }

  // ---- what the teacher said ----

  /** Words of the 通話 go out. `nowMs`: the time in the 通話. */
  private hear(talk: Talk, { reason, lines, delegation, dispatchedMs, maybeEcho }: TeamMessage, nowMs: number) {
    // The echo can be 「不要」.
    if (maybeEcho) this.maybeSaidNo();
    const teacher = lines.filter(isTeacher).at(-1);
    const { lastSaid, lastHeard } = this;
    const near = teacher ? saidJustBefore(lines, teacher, talk.usedUntilMs) : [];
    // Without a 派工, what is too much for one text goes to Jev before it.
    if (reason === "heard" && near.length + 1 < lines.length) this.hear(talk, { reason, lines: lines.slice(0, -near.length - 1) }, nowMs);
    if (!teacher) return this.noWords(talk, delegation, maybeEcho === true);
    // The 夥伴 stopped already when it saw the words.
    if (STOP.find(teacher.text) || STOP_ALL.find(teacher.text)) return this.answered(talk, delegation);
    const rest = reason === "rest" && lastSaid?.talk === talk ? lastSaid : undefined;
    const again = !rest && lastHeard?.talk === talk && lastHeard.last.startMs === teacher.startMs && teacher.text.startsWith(lastHeard.last.text) ? lastHeard : undefined;
    // Jev gets the sentences as one text: a part alone can look like a stop (VC-812). With an empty 登記表, nobody asks Jev.
    const text = this.things.all.length > 0 ? [...near, teacher] : [teacher];
    const words = rest ? rest.words + teacher.text : again ? again.words + teacher.text.slice(again.last.text.length) : text.map((line) => line.text).join(" ");
    const startMs = (rest ?? again ?? text[0]!).startMs;
    const restOf = rest ?? (again && again.words !== words ? again : undefined);
    const said: Said = {
      talk,
      words,
      last: rest?.last ?? { startMs: teacher.startMs, text: teacher.text },
      startMs,
      endMs: teacher.endMs,
      delegation: delegation ?? restOf?.delegation,
      before: restOf?.before ?? lines.filter((line) => line.startMs < (isTeacher(line) ? startMs : teacher.startMs)),
      also: restOf?.also ?? (this.things.all.length ? [] : near),
      video: talk.video.source,
      restOf,
      things: [],
      spoke: false,
      passedBy: new Set(),
    };
    if (reason === "heard") this.lastHeard = said;
    else this.lastSaid = said;
    if (delegation !== undefined) {
      this.ports.log?.(`words go out: ${[`${nowMs - teacher.endMs}ms after the teacher`, ...(dispatchedMs === undefined ? [] : [`${nowMs - dispatchedMs}ms after the 派工`])].join(", ")}`);
      if (this.preparing && this.talk === talk) this.sayTo(talk, fixed(TEXT.stillStarting), said, "newer");
    }
    this.line.add(said);
  }

  /** A 派工 without new words of the teacher. A second one for the same words is normal. */
  private noWords(talk: Talk, delegation: string | undefined, maybeEcho: boolean) {
    const { lastSaid } = this;
    const same = lastSaid?.talk === talk && talk.connected !== null && talk.connected.now() - lastSaid.endMs < SAME_WORDS_MS;
    if (delegation === undefined || same || maybeEcho || this.talk !== talk) return this.answered(talk, delegation);
    this.sayTo(talk, fixed(TEXT.notHeard), { talk, delegation }, "newer");
  }

  /** The 前台 must not wait for words about this 派工. */
  private answered(talk: Talk, delegation: string | undefined) {
    if (delegation !== undefined && this.talk === talk) talk.call.say("", delegation);
  }
  private nothingFor(said: Said) {
    if (!said.spoke) this.answered(said.talk, said.delegation);
    said.spoke = true;
  }

  /** Jev chose. Without a 派工, only a stop and a known thing count, because the words can be a lecture. */
  private chosen(said: Said, choice: Choice<Said>, again: boolean) {
    const held = this.held?.joining ? this.held : null;
    if (held) this.held = null;
    const now = this.ports.clock.now();
    // Without an answer about all the words, the one before counts.
    choice ??= held && held.choice;
    if (choice?.act !== "stop" || this.isEndOfStop(said, choice) || (again && said.startMs === said.talk.lastStop.startMs)) return this.carryOut(said, choice, again);
    this.held = { said, choice, one: held ? held.one : (this.things.toStop() ?? null), untilMs: held?.untilMs ?? now + STOP_LIMIT_MS, joining: false, timer: null };
    this.checkHeld(held !== null && now >= held.untilMs);
  }

  /** The words that Jev gets: when a stop waits, what the teacher said after it is one text with it. */
  private withHeld(said: Said): Said {
    const { held } = this;
    if (held?.said.talk !== said.talk) return said;
    this.ports.clock.clearTimeout(held.timer);
    held.joining = true;
    const { words, startMs, before, also, delegation } = held.said;
    // It is the same sentence again, or its late rest.
    if (said.startMs <= startMs) return said;
    // Its 派工 is for the words after it only when it was for something new, too.
    const kept = held.choice.isNew && said.delegation === undefined;
    if (!kept) this.nothingFor(held.said);
    const all: Said = { ...said, words: `${words} ${said.words}`, startMs, before, also, ...(kept && { delegation }) };
    if (this.lastSaid === said) this.lastSaid = all;
    if (this.lastHeard === said) this.lastHeard = all;
    return all;
  }

  /** Do the stop that waits, when the teacher is quiet. `last`: Jev had its last time, so do it now. */
  private checkHeld(last = false) {
    const { held } = this;
    if (!held || held.joining) return;
    const { said, choice, one } = held;
    const { clock } = this.ports;
    clock.clearTimeout(held.timer);
    const messages = this.talk === said.talk ? said.talk.connected?.messages : undefined;
    const wait = messages && !last ? Math.min(held.untilMs - clock.now(), STOP_QUIET_MS - messages.quietMs) : 0;
    if (wait > 0) return void (held.timer = clock.setTimeout(() => this.checkHeld(), wait));
    if (!last) {
      messages?.sendNow();
      // What goes out comes to withHeld(), and Jev gets all of it.
      if (this.held !== held || held.joining || this.line.waits(({ talk }) => talk === said.talk)) return;
    }
    this.held = null;
    // The thing is over by itself: the next one must not stop in its place.
    const gone = !choice.all && !choice.things.length && one !== null && !this.things.live.includes(one);
    // Maybe the teacher meant the others.
    if (gone) this.agreedNoMore();
    this.carryOut(said, gone ? (choice.isNew ? { act: "give", things: [], isNew: true } : { act: "not" }) : choice, false, one);
    this.toolGate.check();
  }

  /** Another stop came, or a new 對話. */
  private dropHeld() {
    const { held } = this;
    this.held = null;
    this.ports.clock.clearTimeout(held?.timer);
    if (held) this.nothingFor(held.said);
  }

  /** `one`: the thing for a stop that names none. */
  private carryOut(said: Said, choice: Choice<Said>, again: boolean, one: Thing | null = null) {
    const dispatched = said.delegation !== undefined;
    if (choice === null) {
      if (dispatched && !this.hasBegun(said)) this.withoutJev(said);
    } else if (choice.act === "ask") {
      if (dispatched) this.askWhich(said);
    } else if (choice.act !== "not" && !this.isEndOfStop(said, choice)) {
      if (!again) {
        if (choice.act === "give") for (const thing of choice.things) this.give(said, thing);
        else this.stopChosen(said, choice, one);
      }
      if (choice.isNew && dispatched && !this.hasBegun(said)) this.begin(said);
      this.which = null;
    }
    if (said.things.length || choice?.act === "stop") said.talk.usedUntilMs = Math.max(said.talk.usedUntilMs, said.endMs);
    if (dispatched && !said.things.length) this.nothingFor(said);
    this.changed();
  }

  /** Another thing than `but` started with these words. A 派工 for them can come late. */
  private hasBegun({ talk, startMs }: Said, but?: Thing): boolean {
    return this.things.all.some((one) => one !== but && one.first.talk === talk && one.first.startMs === startMs);
  }

  /** The sentence that stopped something comes again, with only its last characters new, such as 「了」. It must do nothing more, except stop all. */
  private isEndOfStop({ talk: { lastStop }, words, startMs }: Said, choice: NonNullable<Choice<Said>>): boolean {
    if (startMs !== lastStop.startMs || words === lastStop.words || !words.startsWith(lastStop.words)) return false;
    return plain(words.slice(lastStop.words.length)).length <= STOP_END && !(choice.act === "stop" && choice.all && !lastStop.all);
  }

  /** The same sentence can come again with more words, after its thing is gone from the 登記表. Then it must not stop the next one. */
  private stopChosen({ talk, words, startMs, endMs }: Said, { things, all }: StopChoice, one: Thing | null) {
    const last = talk.lastStop;
    talk.lastStop = { untilMs: Math.max(last.untilMs, endMs), all, words, startMs };
    if (!all && things.length) this.stopThings(things);
    else if (startMs > last.untilMs || (all && !last.all)) this.stop(all, startMs, one);
  }

  /** The words for this sentence, with the one that the 前台 asked about. */
  private fullWords(said: Said): string {
    const { which } = this;
    if (which && this.ports.clock.now() > which.untilMs) this.which = null;
    return this.which && this.which.said !== said ? TEXT.withAnswer(this.which.said.words, said.words) : said.words;
  }

  /** The names go out in 隱私模式 too: without them the teacher cannot answer. */
  private askWhich(said: Said) {
    const first = this.which?.said ?? said;
    this.which = { said: first, untilMs: this.ports.clock.now() + WHICH_LIMIT_MS };
    const things = this.things.live.length > 1 ? this.things.live : this.things.all;
    said.spoke = true;
    if (this.talk === said.talk) this.sayTo(said.talk, fixed(forFront.question(TEXT.whichThing(things.map(({ name }) => name)))), said, "newer");
  }

  /** Jev did not answer: a free 組員 reads the words with the 登記表. It does them, or it passes them on. */
  private withoutJev(said: Said) {
    if (this.freeMember() !== null) return this.begin(said, TEXT.withoutJev);
    said.spoke = true;
    if (this.talk === said.talk) this.sayTo(said.talk, fixed(TEXT.sayAgain), said, "newer");
  }

  /** The teacher wants something new. `hint`: for its 組員. */
  private begin(said: Said, hint: string = TEXT.newThing) {
    const words = this.fullWords(said);
    const record = this.records.begin(words, this.ports.clock.now());
    const thing: Thing = { name: words, words, member: null, source: said, first: said, record, step: TEXT.stepStarts, steps: 0, spoke: false, started: false, asks: false, asked: false, done: false };
    said.things.push(thing);
    const member = this.freeMember();
    if (member !== null) return this.assign(thing, member, [said], hint);
    this.things.add(thing);
    this.waitingWords.set(thing, [said]);
    said.spoke = true;
    if (this.talk === said.talk) this.sayTo(said.talk, { full: forFront.waits(TEXT.thingWaits(words)), hidden: forFront.waits(TEXT.thingWaits("")) }, said, "newer");
  }

  private assign(thing: Thing, member: MemberId, words: Said[], hint: string) {
    // The last thing of this 組員 stayed until now.
    const before = this.things.of(member);
    if (before) this.things.remove(before);
    thing.member = member;
    if (!this.things.all.includes(thing)) this.things.add(thing);
    for (const said of words) this.deliver(said, thing, member, said === words[0] ? hint : TEXT.moreWords);
  }

  /** Not at work, and nothing waits for it. The one whose last thing is the oldest, so that the newest ones stay in the 登記表. */
  private freeMember(): MemberId | null {
    const free = MEMBER_IDS.filter((id) => !this.members.atWork(id) && this.things.of(id)?.done !== false);
    const age = (id: MemberId) => this.things.of(id)?.record.finishedAt ?? -Infinity;
    return free.sort((a, b) => age(a) - age(b))[0] ?? null;
  }

  /** The words are about this thing. Its 組員 reads them itself, also when they mean that it must stop. */
  private give(said: Said, thing: Thing) {
    if (said.things.includes(thing)) return;
    // It is over since Jev read the 登記表.
    if (!this.things.all.includes(thing)) return void (said.delegation !== undefined && this.begin(said));
    said.things.push(thing);
    if (said.restOf) thing.record.text = thing.record.text === said.restOf.words ? said.words : thing.record.text;
    if (thing.member === null) {
      this.waitingWords.get(thing)?.push(said);
      return;
    }
    if (!said.restOf && !thing.asks) (thing.record.additions ??= []).push({ text: said.words, at: this.ports.clock.now() });
    const hint = this.hintFor(said, thing, thing.member);
    this.deliver(said, thing, thing.member, said.restOf?.things.includes(thing) ? TEXT.restOfWords : hint);
  }

  /** What the 組員 must know about these words. From now on, they can be the answer to its question. */
  private hintFor(said: Said, thing: Thing, member: MemberId): string {
    if (this.questions.told(member, said.talk, said.last.startMs)) {
      this.screen.answeredFor(member);
      return TEXT.maybeAnswer;
    }
    return thing.asks ? TEXT.notHeardQuestion : thing.done ? TEXT.moreForDone(thing.name) : TEXT.moreWords;
  }

  private deliver(said: Said, thing: Thing, member: MemberId, hint: string, by?: MemberId) {
    // The 前台 gets words only for the newest one.
    if (said.restOf === thing.source) said.spoke = thing.source.spoke;
    else if (thing.source !== said) this.nothingFor(thing.source);
    thing.source = said;
    thing.done = false;
    const atWork = this.members.atWork(member);
    const words = said.restOf && said.restOf.things.includes(thing) ? said.words.slice(said.restOf.words.length) : this.fullWords(said);
    const { video } = said;
    const before = said.restOf ? [] : said.before.map((line) => `${said.also.includes(line) ? TEXT.teacherAlso : isTeacher(line) ? TEXT.teacherBefore : "前台"}：${line.text}`);
    this.members.give(member, {
      source: said,
      text: [
        ...(atWork ? [] : [this.newsFor(member)]),
        TEXT.membersNow(MEMBER_IDS.map((id) => this.memberNow(id, member, hint === TEXT.withoutJev))),
        ...(by === undefined ? [] : [TEXT.passedBy(by)]),
        ...before,
        `老師：${words}`,
        ...(video ? [TEXT.memberVideo(video.name, video.place)] : []),
        hint,
      ].filter(Boolean).join("\n"),
    });
    this.addNews(member, `老師對 ${member}：${words}`);
  }

  /** `all`: with all that the 登記表 has. */
  private memberNow(id: MemberId, reader: MemberId, all: boolean): string {
    const thing = this.things.of(id);
    if (thing && all && id !== reader) return `${id}：${TEXT.memberThing(thing.name, this.things.stepOf(thing), thing.words, this.questions.openOf(id))}`;
    const now = !thing ? "有空" : `「${thing.name}」${thing.done ? "剛做完" : this.things.waits(thing) ? "在等老師回答" : "在做"}`;
    return `${id}${id === reader ? "（你）" : ""}：${now}`;
  }

  private addNews(of: MemberId, text: string) {
    this.news.push({ of, text });
    if (of) this.seen.set(of, this.seen.get(of) ?? 0);
  }
  /** What the others did since this 組員 got its last words. */
  private newsFor(member: MemberId): string {
    const lines = this.news.slice(this.seen.get(member) ?? 0).filter(({ of }) => of !== member).slice(-NEWS_LINES);
    this.seen.set(member, this.news.length);
    return lines.length ? `${TEXT.newsTitle}\n${lines.map(({ text }) => text).join("\n")}` : "";
  }

  /** What a 組員 must know before the first words of a turn. */
  private beforeTurn(member: MemberId): string {
    const lost = this.lostMembers.get(member);
    const stopped = this.stoppedThing.get(member);
    this.lostMembers.delete(member);
    this.stoppedThing.delete(member);
    return [lost ? TEXT.memberIsNew(lost) : "", stopped !== undefined ? TEXT.yourThingStopped(stopped) : ""].filter(Boolean).join("\n");
  }

  /** A turn of a 組員 is over: its thing is done, or it waits for the teacher. */
  private turnOver(member: MemberId, given: Letter<Said>[], { error, stopped }: { error?: string; stopped: boolean }) {
    this.toolGate.turnOver(member);
    if (this.grants.get(member)?.agreed) this.grants.delete(member);
    const steps = this.turnSteps.get(member) ?? 0;
    this.turnSteps.delete(member);
    const thing = this.things.of(member);
    const goesOn = this.members.atWork(member);
    if (thing && !thing.done && !stopped && !goesOn) {
      // It used the answer without words: the question was no question for a 同意.
      if (steps && this.questions.isRead(member)) this.questionOver(member);
      else this.questions.waitsAgain(member);
      if (error !== undefined) this.tellResult(thing, { ok: false, text: error });
      else if (!this.questions.has(member)) {
        if (thing.asked) this.tellResult(thing, { ok: true, text: TEXT.overWithoutResult });
        else this.finish(thing);
      }
    }
    const sources = given.flatMap(({ source }) => source ?? []);
    if (!stopped && error === undefined) this.countExtra(sources, steps);
    for (const said of sources) if (said.things.every((one) => one.done || !this.things.all.includes(one))) this.nothingFor(said);
    this.nextQueued();
    this.changed();
  }

  /** The 組員 told no result, for example because the teacher sees it: the mouse moved. Without any step, the words were not for the 夥伴. */
  private finish(thing: Thing) {
    if (!thing.steps && !thing.spoke) {
      this.things.remove(thing);
      this.records.remove(thing.record);
      return;
    }
    thing.asks = false;
    thing.done = true;
    if (thing.record.finishedAt === undefined) this.endRecord(thing.record, { ok: true, text: TEXT.emptyResult });
  }

  private nextQueued() {
    for (const thing of this.things.queued) {
      const member = this.freeMember();
      if (member === null) return;
      const words = this.waitingWords.get(thing) ?? [];
      this.waitingWords.delete(thing);
      this.assign(thing, member, words, TEXT.newThing);
    }
  }

  /**
   * Words that are not for the 夥伴, such as a lecture, can go to a 組員 with the others (ADR 0012). The teacher wants to know how often,
   * so buddy.log gets a number and never the words. It is an estimate: a command with a break in it counts too.
   */
  private countExtra(sources: Said[], steps: number) {
    for (const said of sources) {
      const sentences = said.before.filter(isTeacher).length + 1;
      const ignored = !steps && !said.spoke;
      if (sentences > 1 || ignored) this.ports.log?.(`maybe extra words to a 組員: ${++this.extraWords} times (${sentences} sentences${ignored ? ", nothing done" : ""})`);
    }
  }

  /** Something in the 登記表 changed. */
  private changed() {
    this.toolGate.check();
    if (!this.things.working.length) this.look.workIsOver();
    else this.look.render();
    this.tellStatus();
  }

  /** The 前台 answers 「做到哪了」 itself, so it gets the 登記表 in silence. */
  private tellStatus() {
    this.ports.clock.clearTimeout(this.statusTimer);
    const { talk } = this;
    if (!talk?.connected) return;
    const now = this.ports.clock.now();
    const known = this.status?.talk === talk ? this.status : null;
    const text = this.things.status(this.look.privacyMode);
    if (text === (known?.text ?? "")) return;
    const wait = known ? known.at + STATUS_MS - now : 0;
    if (wait > 0) return void (this.statusTimer = this.ports.clock.setTimeout(() => this.tellStatus(), wait));
    this.status = { talk, text, at: now };
    talk.call.tell(forFront.status(text));
  }

  // ---- the steps of a 組員 ----

  /** The rules for the steps that the gate alone does not know. */
  private refuse(tool: string, member: MemberId, input: StepInput): string | null {
    this.members.reads(member);
    // The 夥伴 does not hear of it, so it could not stop it.
    if (tool === "Agent" || tool === "Task" || tool === "SendMessage") return TEXT.memberCannotStart;
    // It goes on after the turn is over, and then the 夥伴 cannot stop it.
    if (tool === "Monitor" || ((tool === "Bash" || tool === "PowerShell") && input.run_in_background === true)) return TEXT.memberWorksInFront;
    const thing = this.things.of(member);
    if (thing && !QUIET_TOOLS.has(tool)) thing.step = stepName(tool);
    const name = switchForTool(tool);
    if (name === null || this.switches[name]) return null;
    const grant = this.grants.get(member);
    // To read the window again belongs to the step that the teacher agreed to.
    if (grant?.agreed && (grant.tool === tool || looksAgain(tool))) return null;
    this.grants.set(member, { tool, agreed: false });
    return TEXT.switchedOff(TEXT.permissionLabels[name].replace(/（.*）$/, ""));
  }

  private stepOver(tool: string, member: MemberId, ok: boolean) {
    if (QUIET_TOOLS.has(tool)) return;
    this.turnSteps.set(member, (this.turnSteps.get(member) ?? 0) + 1);
    const thing = this.things.of(member);
    if (thing) {
      thing.steps++;
      if (thing.record.finishedAt !== undefined && !thing.done) this.reopenRecord(thing.record);
    }
    const grant = this.grants.get(member);
    if (ok && grant?.agreed && grant.tool === tool) this.grants.delete(member);
    this.tellStatus();
  }

  /** The connection to Claude Code tells it: this 組員 takes a step. */
  memberStep(member: MemberId, title: string, tool = title): void {
    if (!QUIET_TOOLS.has(tool)) this.things.of(member)?.record.entries.push({ kind: "step", title, at: this.ports.clock.now() });
  }

  /** The 工具關卡 tells it: this 組員 did all steps of a batch. It goes on when this resolves. */
  batchOver(member: MemberId): Promise<void> {
    return this.members.batchOver(member);
  }

  /**
   * The connection to Claude Code tells it: Claude Code of these 組員 ended by itself. Nobody knows how far they were, so the teacher must look.
   * Nothing is done again by itself.
   */
  membersEnded(ids: readonly MemberId[]): void {
    this.ended = true;
    // 開新對話 forgot everything already.
    if (this.renewing) return;
    const lost: Thing[] = [];
    for (const id of ids) {
      const thing = this.things.of(id);
      const names: string[] = [];
      // These words did not reach it. The new one gets them.
      const fresh = this.members.isUnsent(id) && thing?.steps === 0 && !thing.asks;
      this.toolGate.turnOver(id);
      if (!fresh) {
        this.questions.end(id);
        this.members.stop(id, false);
        if (thing && !thing.done) {
          lost.push(thing);
          names.push(thing.name);
          this.things.remove(thing);
        }
      }
      this.stoppedThing.delete(id);
      this.lostMembers.set(id, names);
    }
    // That something starts is old now.
    this.unsaid = this.unsaid.filter(({ until }) => until !== "newer");
    const end: CommandEnd = { ok: false, interrupted: true, text: TEXT.interrupted };
    for (const { record } of lost) this.endRecord(record, end);
    if (lost.length) this.tellEnd(lost.at(-1)!.source, lost.map(({ name }) => name).join("、"), end);
    this.nextQueued();
    this.changed();
  }

  history(): CommandRecord[] {
    return this.records.list();
  }
  private reopenRecord(record: CommandRecord) {
    for (const field of ["finishedAt", "result", "error"] as const) delete record[field];
  }
  private endRecord(record: CommandRecord, end: CommandEnd) {
    this.reopenRecord(record);
    record.finishedAt = this.ports.clock.now();
    if (end.ok) record.result = end.text;
    else record.error = end.stopped ? TEXT.cancelled : end.text;
  }

  // ---- the tools of a 組員 ----

  /** A 組員 speaks to the teacher. Only these words go to the 前台. Returns what it must know. */
  say(member: MemberId, { text, kind, thing: name, failed }: MemberSays): string {
    if (this.renewing) return TEXT.oldConversation;
    const thing = this.things.of(member);
    if (!thing) return TEXT.nothingToSay;
    if (name) thing.name = name;
    if (kind === "question") return this.ask(member, thing, text, name);
    if (kind === "done") return this.tellResult(thing, { ok: !failed, text });
    const { talk } = this;
    const said = thing.source;
    if (kind === "start") {
      if (thing.started) return TEXT.startSaidBefore;
      thing.started = true;
      this.changed();
    }
    if (!talk?.connected) return TEXT.callIsOver;
    const own = kind === "other" && talk === said.talk && !said.spoke ? answerOfFront(said) : "";
    if (own) {
      // One time only: the 組員 can still speak when the 前台 was wrong.
      said.spoke = true;
      return TEXT.frontAnswered(own);
    }
    thing.spoke = true;
    // 隱私模式 leaves nothing of it. Then the 前台 must not wait for more words about its 派工.
    said.spoke ||= !this.look.privacyMode;
    if (kind === "start") {
      this.sayTo(talk, secret(forFront.narration(text)), said, "newer");
      this.look.starts(secret(text));
    } else this.sayTo(talk, secret(text), said, "call");
    return TEXT.saidIt;
  }

  /** Without a connected 通話, the question waits for the next one. */
  private ask(member: MemberId, thing: Thing, text: string, name?: string): string {
    if (!name) return TEXT.questionNeedsThing;
    // The teacher can say no now. So nothing that the teacher agreed to before counts any more.
    this.toolGate.dropConsent(member);
    thing.asks = true;
    thing.asked = true;
    thing.done = false;
    thing.spoke = true;
    const how = this.questions.ask(member, text, TEXT.questionAbout(name, text, this.spoken));
    // The 前台 must not wait for the question of another one.
    if (how === "queued") this.nothingFor(thing.source);
    thing.source.spoke = true;
    if (how === "kept") {
      this.look.clearNotice();
      this.look.ring("question");
    }
    this.changed();
    return { asked: TEXT.questionAsked, kept: TEXT.questionKept, queued: TEXT.questionQueued }[how];
  }

  private questionOver(member: MemberId) {
    const thing = this.things.of(member);
    if (thing) thing.asks = false;
    this.questions.end(member);
  }

  /** The 組員 read that the teacher agreed. Returns what it must know. */
  registerConsent(member: MemberId, actions: readonly Agreed[]): string {
    const why = this.questions.cannotRegister(member);
    if (why !== null) return TEXT.cannotRegister(why);
    const grant = this.grants.get(member);
    if (actions.includes("permission") && !grant) return TEXT.noSwitchedOff;
    this.questionOver(member);
    this.toolGate.registerConsent(member, actions.filter((action): action is ConfirmedAction => action !== "permission"));
    if (actions.includes("permission") && grant) this.grants.set(member, { tool: grant.tool, agreed: true });
    this.changed();
    return TEXT.consentRegistered(actions);
  }

  /** The words are not about the thing of this 組員. `to`: another one, or "new" for a new thing. Returns what it must know. */
  passOn(member: MemberId, to: MemberId | "new"): string {
    const thing = this.things.of(member);
    if (!thing) return TEXT.nothingToPass;
    if (to === member) return TEXT.passToYourself;
    const said = thing.source;
    const target = to === "new" ? null : this.things.of(to);
    if (target === undefined) return TEXT.passToNobody(to);
    if (target && said.passedBy.has(to as MemberId)) return TEXT.passedBefore;
    said.passedBy.add(member);
    this.leave(said, thing);
    if (target) {
      said.things.push(target);
      this.deliver(said, target, to as MemberId, this.hintFor(said, target, to as MemberId), member);
    } else if (!this.hasBegun(said, thing)) this.begin(said);
    this.changed();
    return TEXT.passedOn;
  }

  /** These words were not for this thing. When nothing else started it, it is no thing. */
  private leave(said: Said, thing: Thing) {
    said.things.splice(said.things.indexOf(thing), 1);
    const { record } = thing;
    if (record.additions?.at(-1)?.text === said.words) record.additions.pop();
    if (thing.steps || thing.spoke || thing.asks || record.text !== said.words) return;
    this.things.remove(thing);
    this.records.remove(record);
  }

  /** The teacher does not want the thing of this 組員 any more. Its turn ends by itself. */
  stopMine(member: MemberId): string {
    const thing = this.things.of(member);
    if (!thing || thing.done) return TEXT.nothingToStop;
    this.stopThings([thing], member);
    return TEXT.stoppedMine;
  }

  resizePreview(step: "larger" | "smaller"): string {
    const width = this.talk?.video.resizePreview(step);
    return width ? `鏡頭預覽的目標寬度為 ${width}。` : "沒有鏡頭預覽。不要開啟或切換視訊。";
  }

  /** A 組員 understood that the teacher does not want the 前台 to see the video any more. Returns what the 組員 must know. */
  stopVideo(): string {
    const active = this.video.chosen !== null;
    this.video.stop();
    return active ? TEXT.videoStopped : TEXT.videoIsOff;
  }

  /**
   * A 組員 understood that the teacher wants the 前台 to see a screen or camera. Without a name or number, only a unique source of that kind opens.
   * Resolves with what the 組員 must know, after the images go out.
   */
  async sendVideo(screen?: number, camera?: true | string): Promise<string> {
    const { talk } = this;
    if (!talk?.connected) return TEXT.noCallForVideo;
    if (this.look.privacyMode) {
      // 隱私模式 hides the words of the 組員, so the 夥伴 tells the reason itself.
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

  /** The 組員 understood that the teacher wants to end the 通話. The things go on. Returns what it must know. */
  hangUp(): string {
    if (!this.talk) return TEXT.noCall;
    this.endCall(undefined, "a 組員 hung up");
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
    this.tellStatus();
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

  /** 「開新對話」, from the menu or said: the 通話 ends, everything stops, and each 組員 is a new one. Nobody hears of what was before. */
  newConversation(): Promise<void> {
    this.forget();
    // Nothing went to the sessions that come, so they are still new.
    if (this.renewing) return this.renewing;
    if (this.ended) this.startAgain();
    const { ready } = this;
    this.renewing = this.renew(ready);
    this.ready = this.renewing.then(() => ready);
    this.ready.catch(() => {}); // Each 派工 tells it.
    return this.renewing;
  }

  private async renew(ready: Promise<void>) {
    let problem: string | null = null;
    // Before Claude Code is ready, nothing went to its first sessions, so they are still new.
    const unused = this.preparing;
    try {
      await ready;
      if (!unused) await this.ports.agent.newConversation();
    } catch (err) {
      problem = reasonOf(err);
    }
    this.renewing = null;
    if (problem === null) this.stoppedThing.clear();
    // When Claude Code ended during this, the next text starts new ones anyway.
    if (problem === null || (this.ended && !unused)) return this.look.show(fixed(TEXT.newConversationDone));
    // The old ones go on, and each must know that its thing was stopped.
    this.look.show(failure(TEXT.newConversationFailed(problem)), true);
  }

  /** Stop everything, and forget it. */
  private forget() {
    for (const thing of this.things.live) {
      this.endRecord(thing.record, { ok: false, stopped: true, text: "" });
      if (thing.member !== null) this.stoppedThing.set(thing.member, thing.name);
    }
    for (const id of MEMBER_IDS) {
      if (this.members.atWork(id)) this.ports.agent.cancel(id);
      this.toolGate.turnOver(id);
    }
    this.members.clear();
    this.line.drop(() => true);
    this.dropHeld();
    this.things.clear();
    this.waitingWords.clear();
    this.grants.clear();
    this.turnSteps.clear();
    this.news = [];
    this.seen.clear();
    this.which = null;
    this.lastSaid = null;
    this.questions.clear();
    this.reports.clear();
    this.talk?.connected?.messages.drop(Infinity);
    this.endCall(undefined, "new conversation");
    this.look.silence();
    this.conversation = new Conversation();
    this.changed();
  }

  /** A thing is over. The teacher hears it now or in the next 通話. Returns what the 組員 must know. */
  private tellResult(thing: Thing, end: CommandEnd): string {
    thing.spoke = true;
    thing.asked = false;
    if (thing.member !== null) {
      this.questionOver(thing.member);
      this.grants.delete(thing.member);
    }
    thing.done = true;
    this.endRecord(thing.record, end);
    if (thing.member !== null) this.addNews(thing.member, `${thing.member} 的結果（${thing.name}）：${end.text}`);
    const told = this.tellEnd(thing.source, thing.name, end);
    this.changed();
    return told;
  }

  private tellEnd(said: Said, name: string, end: CommandEnd): string {
    name ||= this.spoken === "en" ? TEXT.someThingEnglish : TEXT.someThing;
    this.reports.add(said, name, end, this.dictation, this.spoken);
    this.conversation.ended(name, end, this.ports.clock.now());
    said.spoke = true;
    const { talk } = this;
    if (talk?.connected) {
      // It can be about several things.
      const words = end.interrupted ? { ...end, text: TEXT.questionAbout(name, end.text, this.spoken) } : end;
      this.sayTo(talk, endForFront(words), said, "said");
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
  private sayTo(talk: Talk, words: Output, about: Pick<Said, "talk" | "delegation"> | undefined, until: Unsaid["until"]) {
    if (!this.dictation) return this.sayNow(talk, words, about);
    this.unsaid = this.unsaid.filter((one) => one.until !== "newer" || !about || one.about !== about);
    this.unsaid.push({ words, about, until });
  }

  /** The only way for words to the 前台. Only its own 通話 knows a 派工. */
  private sayNow(talk: Talk, words: Output, about?: Pick<Said, "talk" | "delegation">) {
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
      if (until === "said" && about) this.reports.told(about as Said);
      this.sayNow(talk, words, about);
    }
    this.questions.speakAgain();
  }

  /** Nobody knows if the teacher said 「不要」, so no 同意 counts any more. */
  private maybeSaidNo() {
    this.agreedNoMore();
    const asker = this.things.live.find((thing) => this.questions.openOf(thing.member) !== null)?.member;
    if (asker) this.members.give(asker, { text: TEXT.maybeEcho });
  }

  /** The teacher must say something new before a 組員 can register a 同意. */
  private agreedNoMore() {
    this.toolGate.dropConsent();
    for (const [member, { tool }] of this.grants) this.grants.set(member, { tool, agreed: false });
    this.questions.forgetAnswers();
  }

  private callEvent(talk: Talk, event: CallEvent) {
    if (event.type === "connected") {
      const connectedAt = this.ports.clock.now();
      const now = () => this.ports.clock.now() - connectedAt;
      const messages = new TeamMessages(this.ports.clock, talk.transcript, now, {
        onMessage: (message) => {
          this.hear(talk, message, now());
          // The steps that waited for it.
          this.toolGate.check();
        },
        onReplaced: (delegation) => talk.call.say("", delegation),
        onMaybeEcho: () => this.maybeSaidNo(),
        watches: () => this.things.live.length > 0,
        awaitsAnswer: (startMs) => this.questions.awaitsAnswer(talk, startMs),
      });
      talk.connected = { messages, now, at: connectedAt };
      // The sound tells the teacher that the 前台 hears now.
      this.look.connected();
      talk.guard = new CallGuard(this.ports.clock, talk.call, event.expiresAt, (problem) => this.endCall(problem));
      const connected = { transcript: talk.transcript, now, frontSpeaks: () => talk.frontSpeaks };
      this.questions.connected(talk, connected);
      this.reports.connected(connected);
      this.tellStatus();
    } else if (event.type === "words") {
      if (!event.text.trim()) return;
      talk.transcript.hear(event);
      talk.connected?.messages.heard(event.who);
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

  /** 「下一頁」 and 「上一頁」: a 快速動作. When PowerPoint shows no slides, the teacher can mean another program, and that is for a 組員. */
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
    talk.lastStop = { untilMs: sentence.endMs, all, words: sentence.text, startMs: sentence.startMs };
    if (sentence.startMs <= untilMs && (wasAll || !all)) return;
    this.stop(all, sentence.startMs);
  }

  /**
   * `all` false: the teacher did not say which one. The 夥伴 stops one and says which one it was. It never asks.
   * `saidMs`: when the teacher said it, in the 通話. What the teacher wanted before that and nobody has yet stops too.
   */
  private stop(all: boolean, saidMs?: number, one: Thing | null = this.things.toStop() ?? null) {
    const { talk } = this;
    this.which = null;
    this.dropHeld();
    // The teacher wanted something, and no 組員 has it yet.
    let some = false;
    if (saidMs !== undefined && talk) {
      const dropped = this.line.drop((said) => said.talk === talk && said.startMs < saidMs);
      for (const said of dropped) this.nothingFor(said);
      some = dropped.length > 0;
      if (talk.connected?.messages.drop(saidMs)) some = true;
    }
    // The newest words are what the teacher gave last, so they go before a thing that the teacher does not see.
    const stops = all ? this.things.live : one && !(some && (one.member === null || one.member !== this.screen.user)) ? [one] : [];
    // Maybe the teacher meant the others.
    if (!all && this.things.live.length > 1) this.agreedNoMore();
    if (stops.length) return this.stopThings(stops);
    if (some) return this.sayStopped([], TEXT.stoppedBeforeStart);
    // The teacher means the words of the 前台.
    this.reports.hush();
  }

  /** From now on, nothing of these things runs. Their 組員 stay, and each takes its next thing when its turn is over. `by`: this 組員 ends its turn itself. */
  private stopThings(things: readonly Thing[], by?: MemberId) {
    const stopped = things.filter((thing) => this.things.live.includes(thing));
    const far = stopped.map((thing) => ({ name: thing.name, far: this.things.howFar(thing) }));
    // First hold back all steps, then stop: so no step comes between.
    for (const { member } of stopped) if (member !== null && this.members.atWork(member)) this.toolGate.stop(member);
    for (const thing of stopped) {
      const { member, record } = thing;
      this.things.remove(thing);
      this.waitingWords.delete(thing);
      this.endRecord(record, { ok: false, stopped: true, text: "" });
      thing.source.spoke = true;
      if (member === null) continue;
      this.addNews(member, `${member} 的「${thing.name}」被老師停掉了`);
      this.questions.end(member);
      this.grants.delete(member);
      if (member !== by) this.stoppedThing.set(member, thing.name);
      this.members.stop(member, member !== by);
    }
    for (const { member } of stopped) if (member !== null) this.screen.release(member, true);
    if (stopped.length) this.sayStopped(far);
    this.nextQueued();
    this.changed();
  }

  /** The teacher hears what stopped and how far it was. `nothing`: what to say when no thing was there yet. */
  private sayStopped(stopped: readonly { name: string; far: string }[], nothing = "") {
    for (const { name, far } of stopped) this.conversation.ended(name, { ok: false, stopped: true, text: TEXT.stopped + far }, this.ports.clock.now());
    const { talk } = this;
    if (!talk?.connected) return;
    const goOn = this.things.working.map(({ name }) => name);
    const where = stopped.map(({ name, far }) => TEXT.stoppedThing(name, far)).join("") || nothing;
    const words = { full: TEXT.stopped + where + (goOn.length ? TEXT.othersGoOn(goOn) : ""), hidden: TEXT.stopped };
    // What starts or waits is old now.
    this.unsaid = this.unsaid.filter(({ until }) => until !== "newer");
    this.sayTo(talk, around(words, forFront.stopped), undefined, "newer");
    this.look.show(words);
  }

  /** The only way out of a 通話. A lost connection is the same as 掛斷: the things go on. `problem`: what the teacher must know. `why`: for buddy.log. */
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
    this.checkHeld();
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

  /** Somebody did not read words of a 通話 that is over. They can be 「不要」 or 「停」, and nobody can say it again. So until then, no step starts. */
  private lastWordsWait(member: MemberId): boolean {
    const old = (said: Said) => said.talk !== this.talk;
    return this.line.waits(old) || this.members.isUnread(old, member);
  }
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const isFixed = (text: string) => [HANG_UP, NEW_CONVERSATION, NEXT_PAGE, PREVIOUS_PAGE, STOP, STOP_ALL].some((command) => command.find(text) !== null);

/**
 * The sentences that the teacher said right before `last`, without a long pause. The 夥伴 does the fixed ones itself. `usedMs`: it did what the
 * sentences until then say.
 */
function saidJustBefore(lines: readonly Line[], last: Line, usedMs: number): Line[] {
  const near: Line[] = [];
  let { startMs } = last;
  for (const line of lines.filter((one) => isTeacher(one) && one.startMs < last.startMs).reverse()) {
    if (near.length === JOINED_BEFORE || line.startMs < usedMs || startMs - line.endMs > SAME_BREATH_MS) break;
    ({ startMs } = line);
    if (!isFixed(line.text)) near.unshift(line);
  }
  return near;
}

/** What the 前台 answered by itself to these words, or "". After a 組員 spoke, the 前台 can only pass on its words. */
function answerOfFront({ talk, startMs }: Said): string {
  const untilMs = talk.saidAt.find((ms) => ms >= startMs) ?? Infinity;
  const said = talk.transcript.front(startMs).filter((line) => line.startMs < untilMs && !isShortAnswer(line.text));
  return said.map((line) => line.text).join("");
}
