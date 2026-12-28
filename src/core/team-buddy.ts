// The 夥伴核心 with a 組長 and its 組員 (ADR 0012). It stands beside CallBuddy, and no setting starts it yet.
// VC-652 has the way of one thing: the teacher says it, the 組長 gives it to one 組員, and the teacher hears the result.
// VC-653 adds the questions of the 組長, VC-654 「停」, and VC-655 three things at a time with one 畫面. 掛斷 and the other things of CallBuddy come with VC-656 and VC-657.
import { reasonOf } from "./call-commands";
import { STOP, STOP_ALL } from "./fixed-phrases";
import { forFront, teamFrontInstructions } from "./front";
import { DEFAULT_LANGUAGE } from "./language";
import type { PermissionAsk } from "./permissions";
import type { AgentPort, Call, CallBuddyPorts, CallEvent } from "./ports";
import { needsRead, readsWindow, ScreenTurn } from "./screen-turn";
import type { StepInput } from "./step-check";
import { isTeacher, TeamMessages, type TeamMessage } from "./team-messages";
import { TeamQuestions } from "./team-questions";
import { TEXT } from "./text";
import { ToolGate, usesScreen } from "./tool-gate";
import { isShortAnswer, Transcript, type Line, type TeacherSentence } from "./transcript";

export interface TeamPorts extends Pick<CallBuddyPorts, "clock" | "call" | "log"> {
  /** stopMember(): stop the work of one 組員, by its agentId. It does nothing when that one does not work. */
  agent: AgentPort & { stopMember(member: string): void };
}
export const SAY_KINDS = ["start", "question", "done", "other"] as const;
/**
 * One sentence of the 組長 for the teacher. `about`: the number of the message in which the teacher asked for this thing.
 * `thing`: a short name for it. A question must have it, because one message can have two things.
 * `read`: the number of the newest message that the 組長 read. For a question.
 * `member`: the agentId of the 組員 that needs the answer, or that has the thing. Without it, no 組員 has the thing.
 */
export interface LeadSays { text: string; about: number; kind: (typeof SAY_KINDS)[number]; thing?: string; read?: number; member?: string }

const ANSWER_PERMISSION = "mcp__vans__answer_permission";
const REGISTER_CONSENT = "mcp__vans__register_consent";
const STOP_MEMBER = "mcp__vans__stop_member";
/** The only tools of the 組長: it does not work on the computer itself. */
const LEAD_TOOLS = new Set(["Agent", "SendMessage", "ToolSearch", "mcp__vans__say", REGISTER_CONSENT, ANSWER_PERMISSION, STOP_MEMBER]);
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
  readonly transcript: Transcript;
  /** null: not connected yet. */
  connected: { messages: TeamMessages; now(): number } | null;
  /** When the 前台 got words to say: from the 組長, or why Claude Code failed. */
  readonly saidAt: number[];
  /** The last 「停」 or 「全部停」. */
  lastStop: { untilMs: number; all: boolean };
}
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
}
/**
 * A text that the 組長 did not finish yet. `kind`: words of a 通話, a notice, or the notice that everything stopped.
 * `tells`: what it says that was stopped. `stopped`: the teacher does not want it any more.
 */
interface Prompt { readonly kind: "message" | "notice" | "allStopped"; readonly tells: Stopped[]; stopped: boolean }
/** What was stopped, for the 組長 and for the teacher. `member`: null when it did not start yet. */
interface Stopped { member: string | null; thing: string; steps: number; tools: string[] }
/** A message that the 組長 got. */
interface Sent {
  readonly talk: Talk;
  readonly delegation?: string;
  /** When the teacher said its last sentence, in `talk`. */
  readonly teacherMs: number;
  /** The number of the message that started this matter. The late rest of a sentence belongs to the matter of the message before it. */
  readonly matter: number;
  /** The 組長 said something about it. */
  spoke: boolean;
  started: boolean;
  /** The 組長 knows already that the 前台 answered it. */
  frontAnswered: boolean;
}

export class TeamBuddy {
  private talk: Talk | null = null;
  /** Message 1 is the first one. The numbers go on over many 通話. */
  private readonly sent: Sent[] = [];
  /** By agentId. */
  private readonly members = new Map<string, Member>();
  /**
   * The 組長 starts these 組員, and nothing told of them yet. `id`: the step that starts it. `stopped`: 「停」 came before that.
   * Claude Code tells of them in this order, because the 工具關卡 lets the next start run only after the one before it (checked with the real one, VC-655).
   */
  private starting: { readonly id: string; readonly thing: string; stopped: boolean }[] = [];
  /** The teacher answered these while MAX_MEMBERS others worked. Their steps wait until one of the others is over, and no new 組員 goes before them. */
  private held: string[] = [];
  /**
   * The teacher agreed to one step with each of these tools, by 組員. They did not run yet.
   * `ends`: after so many ends of its work the 同意 is gone. null: the 組長 did not tell the 組員 yet.
   */
  private readonly grants = new Map<string, { readonly tools: Set<string>; ends: number | null }>();
  /** 「停」 came, and the 組長 must ask which one. That question does not wait for another one. */
  private asksWhich = false;
  /** The teacher heard that these things wait, by the name that the 組長 gave. It can start one with another name, so an old name can stay here. */
  private readonly waitingThings = new Set<string>();
  private readonly prompts = new Set<Prompt>();
  /** The 組長 read the notice that everything stopped. New texts wait for it. */
  private stopRead: Promise<void> = Promise.resolve();
  /** How many times the work of a 組員 was over. After each, the 組長 starts a turn without a prompt, and nothing tells of that turn. */
  private ends = 0;
  /** So many of `ends` came before a prompt that is over now. The turns of these are over too. */
  private endsRead = 0;
  private readonly questions: TeamQuestions<Talk>;
  /** How many times in a row a question waited, by its matter. */
  private readonly holds = new Map<number, number>();
  private ready: Promise<void> = Promise.resolve();
  readonly toolGate: ToolGate;
  private readonly screen: ScreenTurn;
  private dictation = false;

  constructor(private readonly ports: TeamPorts) {
    this.questions = new TeamQuestions(ports.clock, (text, noAnswer) => {
      this.asksNoMore(noAnswer);
      void this.notify(text);
    });
    this.screen = new ScreenTurn(ports.clock, () => this.toolGate.check());
    // The 組員 work on after the turn of the 組長, so the gate never hears of the end of a turn here.
    this.toolGate = new ToolGate(ports.clock, {
      // The step can come before the news of the start of its 組員.
      working: (by) => by === "" || this.members.has(by) || !this.starting[0]?.stopped,
      dictating: () => this.dictation,
      waits: (by) => this.held.includes(by),
      screen: this.screen,
      refuse: (tool, by, input, id) => this.refuse(tool, by, input, id),
      over: (tool, by, ok, id, input) => {
        const member = this.members.get(by);
        if (member) member.steps++;
        if (tool === START_MEMBER && !ok) this.starting = this.starting.filter((one) => one.id !== id);
        if (tool === CALL_MEMBER && !ok) for (const one of this.members.values()) if (one.state === "called" && one.calledBy === id) one.state = "rests";
        if ((tool === START_MEMBER || tool === CALL_MEMBER) && !ok) this.placeChanged();
        // It gave the answer to a 組員, or it registered the 同意.
        if (by === "" && ok && (tool === CALL_MEMBER || tool === REGISTER_CONSENT)) {
          const to = tool === CALL_MEMBER ? input.to : input.member;
          this.questions.goesOn({ member: to === undefined ? undefined : String(to) });
        }
      },
    }, ports.log);
  }

  /** Start Claude Code. Messages of a 通話 before this is over wait for it. */
  start(): Promise<void> {
    return (this.ready = this.ports.agent.start());
  }

  /** Start a 通話, or end the one that is on. */
  click(): void {
    if (this.talk) return this.endCall();
    const call = this.ports.call.start((event) => {
      if (this.talk === talk) this.callEvent(talk, event);
    }, { instructions: teamFrontInstructions(DEFAULT_LANGUAGE) });
    const talk: Talk = { call, transcript: new Transcript(this.ports.clock, (sentence) => this.stopWhenSaid(talk, sentence)), connected: null, saidAt: [], lastStop: { untilMs: -Infinity, all: false } };
    this.talk = talk;
  }

  /** The connection to Claude Code tells it: a 組員 starts to work, also when the 組長 called it again, or its work is over. `stopped`: somebody stopped it. */
  memberChanged(id: string, working: boolean, stopped = false): void {
    const known = this.members.get(id);
    if (!working) {
      if (known) this.ends++;
      // Not by the 夥伴: Claude Code itself stopped it.
      if (stopped && known?.state === "works") {
        this.screen.release(id, true);
        this.tellStopped("other", this.block([id, known]));
      }
      if (known?.state === "works") known.state = "rests";
      this.toolGate.dropConsent(id);
      this.screen.release(id);
      const grant = this.grants.get(id);
      if (grant?.ends && --grant.ends === 0) this.grants.delete(id);
      this.held = this.held.filter((one) => one !== id);
      this.placeChanged();
    } else if (known?.state === "stopped") this.ports.agent.stopMember(id);
    else if (known?.state !== "works") {
      const starting = known ? undefined : this.starting.shift();
      const member: Member = { state: "works", thing: (known ?? starting)?.thing ?? "", steps: known?.steps ?? 0, since: known?.since ?? this.ports.clock.now() };
      this.members.set(id, member);
      // The message of the 組長 came after its end, so nobody made a place for it.
      if (known?.state === "rests") this.worksAgain(id);
      if (!starting?.stopped) return;
      this.block([id, member]);
      this.ports.agent.stopMember(id);
    }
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

  /** A 聽寫 of the teacher starts or is over. Steps that use the 畫面 wait for it. */
  dictating(on: boolean): void {
    this.dictation = on;
    this.toolGate.check();
  }

  /** 「全部停止」 in the menu. It needs no 通話 and no network. It also stops what the teacher said just before. */
  stopAll(): void {
    this.stop(true, this.talk?.connected?.now());
  }

  /** The 組長 speaks to the teacher. Only these words go to the 前台. Returns what the 組長 must know. */
  say({ text, about, kind, thing, read, member }: LeadSays): string {
    const message = this.sent[about - 1];
    if (!message) return TEXT.noSuchMessage(about, this.sent.length);
    // The teacher can say no now. So what the teacher agreed to before does not count any more.
    const gone = kind === "question" && this.dropAgreed(member, true) ? TEXT.consentsGone : "";
    if (kind !== "question") {
      this.questions.toldAbout(about, member, this.members.get(member ?? "")?.since);
      if (kind === "done" && member !== undefined && !this.questions.isOpenFor(member)) this.asksNoMore({ member });
      this.holds.delete(message.matter);
    }
    if (kind === "start" && message.started) return TEXT.startSaidBefore;
    const { talk } = this;
    if (!talk?.connected) return TEXT.callIsOver;
    const own = kind === "other" && talk === message.talk && !message.frontAnswered ? answerOfFront(message) : "";
    if (own) {
      // One time only: the 組長 can still speak when the 前台 was wrong.
      message.frontAnswered = true;
      return TEXT.frontAnswered(own);
    }
    const now = talk.connected.now();
    let putOff: { text: string; about: number } | null = null;
    if (kind === "question") {
      if (!thing) return TEXT.questionNeedsThing;
      // Also when the question must wait: its work is not done.
      const asker = this.members.get(member ?? "");
      if (asker) asker.asks = true;
      const wait = this.asksWhich ? null : this.questions.refuse(talk, about, member);
      if (wait !== null) return wait + gone;
      const newest = this.sent.length;
      const unread = talk.connected.messages.waiting ? TEXT.questionHeld : read !== newest ? TEXT.questionUnread(newest) : null;
      const holds = this.holds.get(message.matter) ?? 0;
      if (unread !== null && holds < MAX_HOLDS) {
        this.holds.set(message.matter, holds + 1);
        return unread + gone;
      }
      this.holds.clear();
      this.asksWhich = false;
      putOff = this.questions.asked(talk, about, text, now, member);
    }
    message.spoke = true;
    if (kind === "start") message.started = true;
    talk.saidAt.push(now);
    const ask = (question: string) => forFront.question(thing ? TEXT.questionAbout(thing, question) : question);
    const words = { start: forFront.narration, question: ask, done: forFront.result, other: (other: string) => other }[kind](text);
    talk.call.say(words, talk === message.talk ? message.delegation : undefined);
    if (kind !== "question") return TEXT.saidIt;
    return TEXT.questionAsked + gone + (putOff ? TEXT.questionPutOff(putOff.text, putOff.about) : "");
  }

  /** A 權限開關 is off, and a 組員 needs it. The 組長 asks the teacher. `member`: its agentId. Resolves with the optionId of the answer. */
  async permissionRequest(ask: PermissionAsk, member: string): Promise<string | null> {
    const allow = ask.options.find((o) => o.kind === "allow_once")?.optionId ?? null;
    // The teacher agreed to this step before. To read the window again belongs to it.
    if (ask.tool !== undefined && (this.useGrant(member, ask.tool) || (this.grants.has(member) && readsWindow(ask.tool)))) return allow;
    // A step with another tool, for example to focus the window, does not change what the teacher agreed to before. A "no" to it does.
    const answer = this.questions.permission(ask, member, () => {
      this.placeChanged();
      return this.placeFree();
    });
    this.screen.waitsForTeacher(member);
    const optionId = await answer;
    this.worksAgain(member);
    // The teacher agreed, but the step must come again.
    if (this.grants.get(member)?.tools.has(ask.tool ?? "")) return optionId;
    // The "no" can be about all that this 組員 wants to do.
    if (optionId === null || optionId !== allow) this.dropAgreed(member);
    if (!this.grants.has(member)) this.asksNoMore({ member });
    return optionId;
  }

  /** Was there a grant for a step with this tool? It counts one time. */
  private useGrant(member: string, tool: string): boolean {
    const tools = this.grants.get(member)?.tools;
    if (!tools?.delete(tool)) return false;
    if (!tools.size) this.grants.delete(member);
    return true;
  }

  /**
   * Forget what the teacher agreed to for this 組員. Without `member`, nobody knows whom it is about, so for all of them.
   * `question`: for a new question, which can be only about the permission request that waits now. Then the grants stay. Returns if a registered 同意 was there.
   */
  private dropAgreed(member?: string, question = false): boolean {
    let dropped = false;
    const keeps = question && member !== undefined && this.questions.asksPermission(member);
    for (const id of member === undefined ? [...this.members.keys()] : [member]) {
      if (!keeps) this.grants.delete(id);
      if (this.toolGate.dropConsent(id)) dropped = true;
    }
    return dropped;
  }

  /** The teacher answered this 組員, or the time for it is over. It goes on, before all that did not start yet. */
  private worksAgain(id: string) {
    if (this.members.get(id)?.state === "stopped") return;
    this.screen.answeredFor(id);
    if (this.atWork > MAX_MEMBERS && !this.held.includes(id)) this.held.push(id);
  }

  /** The teacher agreed to a step of this 組員. Must it come again, so that the 組員 reads the window first? */
  private mustComeAgain(id: string, tool = ""): boolean {
    this.worksAgain(id);
    if (!this.held.includes(id) && (!usesScreen(tool) || (!needsRead(tool) && !this.dictation && this.screen.takeFree(id)))) return false;
    this.grants.set(id, { tools: new Set(this.grants.get(id)?.tools).add(tool), ends: null });
    const member = this.members.get(id);
    if (member) member.asks = true;
    return true;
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
        onMessage: (message) => void this.send(talk, message, now()),
        onReplaced: (delegation) => talk.call.say("", delegation),
      });
      talk.connected = { messages, now };
    } else if (event.type === "words") {
      if (!event.text.trim()) return;
      talk.transcript.hear(event);
      talk.connected?.messages.heard();
    } else if (event.type === "delegation") talk.connected?.messages.dispatched(event.id);
    else if (event.type === "ended") this.endCall();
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
    for (const one of starts) one.stopped = true;
    // First hold back all steps, then stop: so no step comes between.
    const stopped = this.block(...atWork);
    for (const { thing } of starts) stopped.push({ member: null, thing, steps: 0, tools: [] });
    const rest = all || !stopped.length;
    if (rest) this.waitingThings.clear();
    let some = stopped.length > 0;
    let ownTurn = false;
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
        unread.push(...prompt.tells);
        prompt.stopped = true;
      }
      ownTurn = this.ends > this.endsRead;
      this.ports.agent.cancel();
    }
    for (const [id] of atWork) this.ports.agent.stopMember(id);
    // Nobody knows if a turn of its own is on, or what it is about. So say only that it stopped.
    if (some || ownTurn || unread.length) this.tellStopped(rest ? "all" : "one", stopped, unread, some && !unread.length ? TEXT.stoppedBeforeStart : "");
  }

  /** `waiting`: none works, and these wait for an answer. */
  private askWhich(waiting?: [id: string, member: Member][]) {
    this.asksWhich = true;
    const things = [...(waiting ?? this.busy).map(([id, { thing }]) => TEXT.memberAtWork(thing, id)), ...this.starting.map(({ thing }) => TEXT.memberAtWork(thing, null))];
    void this.notify(TEXT.stopWhich(things, this.sent.length, waiting !== undefined));
  }

  /** From now on, nothing of these 組員 runs, and nobody asks or agrees for them. */
  private block(...members: [id: string, member: Member][]): Stopped[] {
    const stopped = members.map(([id, member]) => {
      member.state = "stopped";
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
    const { talk } = this;
    if (!talk?.connected) return;
    talk.saidAt.push(talk.connected.now());
    const goOn = [...this.busy.map(([, one]) => one), ...this.starting.filter((one) => !one.stopped)].map(({ thing }) => thing).filter(Boolean);
    const where = stopped.map((one) => TEXT.stoppedThing(one.thing, howFar(one))).join("") || noMember;
    talk.call.say(forFront.stopped(TEXT.stopped + where + (goOn.length ? TEXT.othersGoOn(goOn) : "")));
  }

  private endCall() {
    const { talk } = this;
    // No more words come, so a last 「停」 does not wait for them.
    const last = talk?.transcript.between(0, Infinity).at(-1);
    if (talk && last && !last.complete) this.stopWhenSaid(talk, last);
    this.talk = null;
    talk?.connected?.messages.close();
    talk?.transcript.close();
    void talk?.call.end();
  }

  /** What the 組長 writes in its turn goes nowhere: it speaks only with say(). */
  private async send(talk: Talk, { reason, lines, delegation }: TeamMessage, nowMs: number) {
    const teacher = lines.filter(isTeacher).at(-1);
    // Without new words, the 派工 is about the sentence before it.
    const before = this.sent.filter((m) => m.talk === talk).at(-1);
    const teacherMs = teacher?.startMs ?? before?.teacherMs ?? nowMs;
    // The order of the lines does not show it: a line stands where it starts.
    const askedMs = this.questions.askedMs(talk);
    const front = askedMs === null ? [] : talk.transcript.front(askedMs);
    const early = (line: Line) => front.some((f) => f.startMs <= line.startMs && line.startMs < f.endMs);
    if (teacher) this.questions.told(talk, teacher.startMs);
    const matter = reason === "rest" && before ? before.matter : this.sent.length + 1;
    const message: Sent = { talk, delegation, teacherMs, matter, spoke: false, started: false, frontAnswered: false };
    const about = TEXT.messageAbout(this.sent.push(message), reason, teacher !== undefined);
    const text = [...lines.map((line) => `${!isTeacher(line) ? "前台" : early(line) ? TEXT.teacherTooEarly : "老師"}：${line.text}`), about].join("\n");
    let answer = "";
    try {
      await this.prompt(text, "message");
    } catch (err) {
      answer = forFront.failure(reasonOf(err));
    }
    // The 前台 must not wait for words about a 派工 that has nothing to do.
    if (delegation === undefined || this.talk !== talk || (!answer && message.spoke)) return;
    if (answer && talk.connected) talk.saidAt.push(talk.connected.now());
    talk.call.say(answer, delegation);
  }

  /** The 組長 reads a text of the 夥伴. */
  private notify(text: string, kind: "notice" | "allStopped" = "notice", tells: Stopped[] = []): Promise<void> {
    return this.prompt(text, kind, tells).catch((err) => this.ports.log?.(`the 組長 did not get a notice: ${reasonOf(err)}`));
  }

  private async prompt(text: string, kind: Prompt["kind"], tells: Stopped[] = []) {
    const prompt: Prompt = { kind, tells, stopped: false };
    this.prompts.add(prompt);
    const { stopRead } = this;
    try {
      await this.ready;
      if (kind !== "allStopped") await stopRead;
      if (prompt.stopped) return;
      const { ends } = this;
      await this.ports.agent.prompt(text, { onStep: () => {}, onNarration: () => {} }, DEFAULT_LANGUAGE);
      // The 組長 does one turn after the other. A cancelled prompt can be over before the turns in front of it.
      if (!prompt.stopped) this.endsRead = ends;
    } finally {
      this.prompts.delete(prompt);
    }
  }

  /** The rules for the steps of the 組長 and of the 組員 that the gate alone does not know. */
  private refuse(tool: string, by: string, input: StepInput, id: string): string | null {
    if (by !== "") {
      return { [SAY]: TEXT.memberCannotSpeak, [ANSWER_PERMISSION]: TEXT.memberCannotPermit, [STOP_MEMBER]: TEXT.memberCannotStop }[tool] ?? null;
    }
    // Claude Code needs a moment to end a turn that was stopped, also one without a prompt. The end of the notice shows that it is over.
    if ([...this.prompts].some((prompt) => prompt.stopped || prompt.kind === "allStopped")) return TEXT.leaderStopped;
    if (tool === "TaskStop") return TEXT.useStopMember;
    if (!LEAD_TOOLS.has(tool)) return TEXT.onlyMembersWork;
    if (tool === CALL_MEMBER) {
      const member = this.members.get(String(input.to));
      if (member?.state === "stopped") return TEXT.memberStopped;
      const grant = this.grants.get(String(input.to));
      // It can end before it reads the message. Then Claude Code calls it again by itself (seen with the real one, VC-655).
      if (grant) grant.ends = member?.state === "works" ? 2 : 1;
      if (member?.state !== "rests") return null;
      // Without a name in the question, it is for the 組員 that gets a message after the answer.
      const answered = member.asks || this.questions.answeredForNobody;
      if (this.full && !answered) return this.waits(member.thing);
      member.state = "called";
      member.calledBy = id;
      if (answered) this.worksAgain(String(input.to));
      this.waitingThings.delete(member.thing);
      return null;
    }
    if (tool !== START_MEMBER) return null;
    const thing = typeof input.description === "string" ? input.description : "";
    if (this.full) return this.waits(thing);
    // Nothing was at work, so what waited before is started or not wanted any more.
    if (!this.atWork) this.waitingThings.clear();
    this.starting.push({ id, thing, stopped: false });
    this.waitingThings.delete(thing);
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
  }

  /** The teacher hears it one time. Returns what the 組長 must know. */
  private waits(thing: string): string {
    const { talk } = this;
    if (talk?.connected && !this.waitingThings.has(thing)) {
      this.waitingThings.add(thing);
      talk.saidAt.push(talk.connected.now());
      talk.call.say(forFront.waits(TEXT.thingWaits(thing)));
    }
    return TEXT.membersFull;
  }
}

const howFar = ({ steps }: Stopped) => (steps ? TEXT.stoppedAfterSteps(steps) : TEXT.stoppedBeforeStart);
/** For the 組長. */
const tellMember = (one: Stopped) => TEXT.stoppedMember(one.thing, one.member, howFar(one), one.tools);

/** What the 前台 answered by itself to this message, or "". After the 組長 spoke, the 前台 can only pass on its words. */
function answerOfFront({ talk, teacherMs }: Sent): string {
  const untilMs = talk.saidAt.find((ms) => ms >= teacherMs) ?? Infinity;
  const said = talk.transcript.front(teacherMs).filter((line) => line.startMs < untilMs && !isShortAnswer(line.text));
  return said.map((line) => line.text).join("");
}
