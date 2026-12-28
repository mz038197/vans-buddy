// The 夥伴核心 with a 組長 and its 組員 (ADR 0012). It stands beside CallBuddy, and no setting starts it yet.
// VC-652 has the way of one thing: the teacher says it, the 組長 gives it to one 組員, and the teacher hears the result.
// VC-653 adds the questions of the 組長. 「停」, 掛斷 and the other things of CallBuddy come with VC-654 to VC-657.
import { reasonOf } from "./call-commands";
import { forFront, teamFrontInstructions } from "./front";
import { DEFAULT_LANGUAGE } from "./language";
import type { PermissionAsk } from "./permissions";
import type { Call, CallBuddyPorts, CallEvent } from "./ports";
import { isTeacher, TeamMessages, type TeamMessage } from "./team-messages";
import { TeamQuestions } from "./team-questions";
import { TEXT } from "./text";
import { ToolGate } from "./tool-gate";
import { isShortAnswer, Transcript, type Line } from "./transcript";

export type TeamPorts = Pick<CallBuddyPorts, "clock" | "call" | "agent" | "log">;
export const SAY_KINDS = ["start", "question", "done", "other"] as const;
/**
 * One sentence of the 組長 for the teacher. `about`: the number of the message in which the teacher asked for this thing.
 * `thing`: a short name for it. A question must have it, because one message can have two things.
 * `read`: the number of the newest message that the 組長 read. For a question.
 */
export interface LeadSays { text: string; about: number; kind: (typeof SAY_KINDS)[number]; thing?: string; read?: number }

const ANSWER_PERMISSION = "mcp__vans__answer_permission";
/** The only tools of the 組長: it does not work on the computer itself. */
const LEAD_TOOLS = new Set(["Agent", "SendMessage", "TaskStop", "ToolSearch", "mcp__vans__say", "mcp__vans__register_consent", ANSWER_PERMISSION]);
const START_MEMBER = "Agent";
const SAY = "mcp__vans__say";

/** So many times in a row, a question about one matter waits because the teacher said something new. */
const MAX_HOLDS = 2;

/** One 通話. */
interface Talk {
  readonly call: Call;
  readonly transcript: Transcript;
  /** null: not connected yet. */
  connected: { messages: TeamMessages; now(): number } | null;
  /** When the 前台 got words to say: from the 組長, or why Claude Code failed. */
  readonly saidAt: number[];
}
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
  /** The 組員 that work now, by agentId. */
  private readonly working = new Set<string>();
  /** The 組長 starts a 組員, and nothing told of that 組員 yet. */
  private starting = false;
  private readonly questions: TeamQuestions<Talk>;
  /** How many times in a row a question waited, by its matter. */
  private readonly holds = new Map<number, number>();
  private ready: Promise<void> = Promise.resolve();
  readonly toolGate: ToolGate;

  constructor(private readonly ports: TeamPorts) {
    this.questions = new TeamQuestions(ports.clock, (text) => {
      this.prompt(text).catch((err) => ports.log?.(`the 組長 did not get a notice: ${reasonOf(err)}`));
    });
    // The 組員 work on after the turn of the 組長, so the gate never hears of the end of a turn here.
    this.toolGate = new ToolGate(ports.clock, {
      working: () => true,
      dictating: () => false,
      refuse: (tool, by) => this.refuse(tool, by),
      over: (tool, by, ok) => {
        if (tool === START_MEMBER && by === "" && !ok) this.starting = false;
        // It gave the answer to a 組員, or it registered the 同意.
        if ((tool === "SendMessage" || tool === "mcp__vans__register_consent") && by === "" && ok) this.questions.goesOn();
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
    const talk: Talk = { call, transcript: new Transcript(this.ports.clock, () => {}), connected: null, saidAt: [] };
    this.talk = talk;
  }

  /** The connection to Claude Code tells it: a 組員 starts to work, also when the 組長 called it again, or its work is over. */
  memberChanged(member: string, working: boolean): void {
    if (working) {
      this.starting = false;
      this.working.add(member);
    } else {
      this.working.delete(member);
      this.toolGate.dropConsent(member);
    }
  }

  /** The 組長 speaks to the teacher. Only these words go to the 前台. Returns what the 組長 must know. */
  say({ text, about, kind, thing, read }: LeadSays): string {
    const message = this.sent[about - 1];
    if (!message) return TEXT.noSuchMessage(about, this.sent.length);
    if (kind !== "question") {
      this.questions.goesOn(about);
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
    if (kind === "question") {
      if (!thing) return TEXT.questionNeedsThing;
      const wait = this.questions.refuse(talk, about);
      if (wait !== null) return wait;
      const newest = this.sent.length;
      const unread = talk.connected.messages.waiting ? TEXT.questionHeld : read !== newest ? TEXT.questionUnread(newest) : null;
      const holds = this.holds.get(message.matter) ?? 0;
      if (unread !== null && holds < MAX_HOLDS) {
        this.holds.set(message.matter, holds + 1);
        return unread;
      }
      this.holds.clear();
      this.questions.asked(talk, about, text, now);
    }
    message.spoke = true;
    if (kind === "start") message.started = true;
    talk.saidAt.push(now);
    const ask = (question: string) => forFront.question(thing ? TEXT.questionAbout(thing, question) : question);
    const words = { start: forFront.narration, question: ask, done: forFront.result, other: (other: string) => other }[kind](text);
    talk.call.say(words, talk === message.talk ? message.delegation : undefined);
    return kind === "question" ? TEXT.questionAsked : TEXT.saidIt;
  }

  /** A 權限開關 is off, and a 組員 needs it. The 組長 asks the teacher. `member`: its agentId. Resolves with the optionId of the answer. */
  permissionRequest(ask: PermissionAsk, member: string): Promise<string | null> {
    return this.questions.permission(ask, member);
  }

  /** The 組長 read the answer of the teacher to permission request number `request`. Returns what the 組長 must know. */
  answerPermission(request: number, agree: boolean): string {
    return this.questions.answerPermission(request, agree);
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

  private endCall() {
    const { talk } = this;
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
      await this.prompt(text);
    } catch (err) {
      answer = forFront.failure(reasonOf(err));
    }
    // The 前台 must not wait for words about a 派工 that has nothing to do.
    if (delegation === undefined || this.talk !== talk || (!answer && message.spoke)) return;
    if (answer && talk.connected) talk.saidAt.push(talk.connected.now());
    talk.call.say(answer, delegation);
  }

  private async prompt(text: string) {
    await this.ready;
    await this.ports.agent.prompt(text, { onStep: () => {}, onNarration: () => {} }, DEFAULT_LANGUAGE);
  }

  /** The rules for the steps of the 組長 and of the 組員 that the gate alone does not know. */
  private refuse(tool: string, by: string): string | null {
    if (by !== "") return tool === SAY ? TEXT.memberCannotSpeak : tool === ANSWER_PERMISSION ? TEXT.memberCannotPermit : null;
    if (!LEAD_TOOLS.has(tool)) return TEXT.onlyMembersWork;
    if (tool !== START_MEMBER) return null;
    if (this.starting || this.working.size) return TEXT.oneMemberOnly;
    this.starting = true;
    return null;
  }
}

/** What the 前台 answered by itself to this message, or "". After the 組長 spoke, the 前台 can only pass on its words. */
function answerOfFront({ talk, teacherMs }: Sent): string {
  const untilMs = talk.saidAt.find((ms) => ms >= teacherMs) ?? Infinity;
  const said = talk.transcript.front(teacherMs).filter((line) => line.startMs < untilMs && !isShortAnswer(line.text));
  return said.map((line) => line.text).join("");
}
