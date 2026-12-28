// ask_teacher on the 夥伴 MCP: a 確認點 or a 反問. The call waits until the teacher answers (or the time is over).
// register_consent: the 組長 read the answer of the teacher itself, and tells the 工具關卡 what the teacher agreed to.
import { z } from "zod";
import { CALL_ANSWER_LIMIT_MS } from "../core/call-questions";
import { SAY_KINDS, type LeadSays } from "../core/team-buddy";
import { answerForAgent, type ConfirmedAction, type TeacherAnswer, type TeacherQuestion } from "../core/teacher-question";
import { TEXT } from "../core/text";
import { defineTool, type BuddyTool } from "./buddy-mcp";

/** The part of the 夥伴核心 that asks the teacher. `Buddy` implements it. */
export interface TeacherAsker {
  askTeacher(question: TeacherQuestion): Promise<TeacherAnswer>;
}

/**
 * Claude Code stops a tool that is silent for 5 minutes. In the 新版 a question waits CALL_ANSWER_LIMIT_MS, and a second one waits for
 * the first. So give it 1 hour: the 夥伴核心 has the real limit.
 */
export const TEACHER_WAIT_ENV = { CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(60 * 60_000) };

const ACTION = z.enum(["pay", "send", "delete", "close"]);
const CALL_ANSWER_MINUTES = CALL_ANSWER_LIMIT_MS / 60_000;

/**
 * ask_teacher of the 新版. The 夥伴 reads the answer to a 確認點, not Claude Code, and the 同意 opens the 工具關卡 for the agent that asked and for `action` (ADR 0012).
 */
function askTeacherInCall(teacher: TeacherAsker): BuddyTool {
  const limit = `${CALL_ANSWER_MINUTES} 分鐘`;
  return defineTool({
    name: "ask_teacher",
    description:
      `Ask the teacher a question by voice and wait for the answer (up to ${CALL_ANSWER_MINUTES} minutes). ` +
      "kind=confirm: a 確認點, call it right before a payment, purchase or booking is submitted; before a message, email, post or form is sent; " +
      "before a file or data is deleted; before unsaved content is closed. Also when the 夥伴 stopped a step because the teacher did not agree yet. " +
      "Fill in action, and say the action and the name of each thing that it is about in the question. " +
      "The 夥伴 reads the answer and tells you if the teacher agrees. Ask one time for the whole job. After an agreement, do all of it. " +
      "Ask again only when the things or the content are not what the teacher heard. An agreement is only for you. " +
      "kind=ask_back: a 反問, when you are not sure what the teacher wants. The answer is the teacher's words, and it is never an agreement. " +
      "Write the question as one short sentence in the 夥伴語言 of the command (Traditional Chinese by default).",
    inputSchema: {
      question: z.string().min(1).describe("One short sentence, spoken to the teacher. For confirm, for example 「要刪除舊報告和名單嗎？」"),
      kind: z.enum(["confirm", "ask_back"]).default("confirm").describe("confirm = 確認點 (yes/no), ask_back = 反問 (free answer)"),
      action: ACTION.optional().describe("For confirm: what the step does"),
      asker: z.string().optional().describe("Leave it out. The 夥伴 fills it in."),
    },
    run: async ({ question, kind, action, asker }, { signal }) => {
      if (kind === "ask_back") return answerForAgent(await teacher.askTeacher({ question, kind, signal }), limit);
      if (!action) throw new Error(TEXT.questionNotAsked);
      return answerForAgent(await teacher.askTeacher({ question, kind, signal, action, asker }), limit);
    },
  });
}

/**
 * For the 組長 only: the 工具關卡 stops it for each 組員. The 新版 of now must not have it, because there Claude Code does the work itself.
 * `gate`: its ToolGate.
 */
export function registerConsentTool(gate: () => { registerConsent(agent: string, actions: readonly ConfirmedAction[]): void }): BuddyTool {
  return defineTool({
    name: "register_consent",
    description:
      "Register that the teacher agreed, so that the 夥伴 lets one 組員 do these kinds of steps until its work is done. " +
      "Call it only after you asked the teacher and the answer clearly agrees. An order that the teacher gave before the question is not an agreement.",
    inputSchema: {
      member: z.string().trim().min(1).describe("The agentId of the 組員, as the Agent tool gave it"),
      actions: z.array(ACTION).min(1).describe("What the teacher agreed to: pay = 付款, send = 送出, delete = 刪除, close = 關閉未存檔的內容"),
    },
    run: ({ member, actions }) => {
      gate().registerConsent(member, actions);
      return TEXT.consentRegistered(actions);
    },
  });
}

/** For the 組長 only, like register_consent: the one way for its words to the teacher (ADR 0012). `buddy`: the 夥伴核心, a TeamBuddy. */
export function sayTool(buddy: () => { say(words: LeadSays): string }): BuddyTool {
  return defineTool({
    name: "say",
    description: "Only for the 組長: say one short sentence to the teacher. The teacher hears only `text`, through the 前台, and nothing else that you write.",
    inputSchema: {
      text: z.string().trim().min(1).describe("One short sentence in the 夥伴語言, for example 「正在打開講義」"),
      about: z.number().int().describe("The number N of the message (第 N 則) in which the teacher asked for this thing"),
      thing: z.string().trim().optional().describe("Only for a question, and a question must have it: a short name for the thing that it is about, for example 「寄成績單」. The teacher hears it before the question"),
      read: z.number().int().optional().describe("Only for a question, and a question must have it: the number N of the newest message (第 N 則) that you read. A 夥伴通知 has no number and does not count"),
      member: z.string().trim().optional().describe("The agentId of the 組員 that needs the answer, or whose thing this sentence is about. Leave it out only when no 組員 has the thing. When that 組員 is stopped, its question ends too"),
      kind: z.enum(SAY_KINDS).describe("start = the work starts, question = ask the teacher, done = the work is done or cannot be done, other = anything else"),
      failed: z.boolean().optional().describe("Only for done: true when the thing was not done, for any reason. With 隱私模式 the teacher hears only this"),
    },
    run: (words) => buddy().say(words),
  });
}

/** For the 組長 only: its answer to a permission request of a 組員, after it asked the teacher (ADR 0012). `buddy`: the 夥伴核心, a TeamBuddy. */
export function answerPermissionTool(buddy: () => { answerPermission(request: number, agree: boolean): string }): BuddyTool {
  return defineTool({
    name: "answer_permission",
    description:
      "Only for the 組長: answer a permission request (權限請求 N) of a 組員. First ask the teacher with say (kind=question) and read the answer. " +
      "agree=true only when that answer clearly agrees. It allows this one step.",
    inputSchema: {
      request: z.number().int().describe("The number N of the 權限請求"),
      agree: z.boolean().describe("true = the teacher agreed, false = the teacher did not agree"),
    },
    run: ({ request, agree }) => buddy().answerPermission(request, agree),
  });
}

/** For the 組長 only: stop one 組員 (ADR 0012). `buddy`: the 夥伴核心, a TeamBuddy. */
export function stopMemberTool(buddy: () => { stopMember(member: string): string }): BuddyTool {
  return defineTool({
    name: "stop_member",
    description:
      "Only for the 組長: stop one 組員, because the teacher does not want its work any more. Use it in place of TaskStop. " +
      "It also works for a 組員 that stopped to ask something. Steps that are done stay done. The 夥伴 tells the teacher where it stopped.",
    inputSchema: { member: z.string().trim().min(1).describe("The agentId of the 組員, as the Agent tool gave it") },
    run: ({ member }) => buddy().stopMember(member),
  });
}

/** `newVersion`: with a 工具關卡, and the teacher has CALL_ANSWER_LIMIT_MS in place of 60 seconds. */
export function askTeacherTool(teacher: TeacherAsker, newVersion = false): BuddyTool {
  if (newVersion) return askTeacherInCall(teacher);
  return defineTool({
    name: "ask_teacher",
    description:
      "Ask the teacher a question by voice and wait for the answer (up to 60 s). " +
      "kind=confirm: a 確認點, call it right before a payment, purchase or booking is submitted; before a message, email, post or form is sent; " +
      "before a file or data is deleted; before unsaved content is closed. " +
      "The answer is the teacher's words as transcribed. Do the step only on a clear yes; ask again when the answer is not clear. " +
      "kind=ask_back: a 反問, when you are not sure what the teacher wants. The answer is the teacher's words. " +
      "Write the question as one short sentence in Traditional Chinese.",
    inputSchema: {
      question: z.string().min(1).describe("One short sentence in Traditional Chinese, spoken to the teacher"),
      kind: z.enum(["confirm", "ask_back"]).default("confirm").describe("confirm = 確認點 (yes/no), ask_back = 反問 (free answer)"),
    },
    run: async ({ question, kind }, { signal }) => answerForAgent(await teacher.askTeacher({ question, kind, signal })),
  });
}
