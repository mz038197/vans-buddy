// ask_teacher on the 夥伴 MCP: a 確認點 or a 反問. The call waits until the teacher answers (or the time is over).
import { z } from "zod";
import { CALL_ANSWER_LIMIT_MS } from "../core/call-questions";
import { unclearQuestion } from "../core/consent";
import { answerForAgent, type TeacherAnswer, type TeacherQuestion } from "../core/teacher-question";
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

const CALL_ANSWER_MINUTES = CALL_ANSWER_LIMIT_MS / 60_000;

/**
 * ask_teacher of the 新版. The 夥伴 reads the answer to a 確認點, not Claude Code, and the 同意 opens the 工具關卡 only for `targets` (ADR 0012).
 */
function askTeacherInCall(teacher: TeacherAsker): BuddyTool {
  const limit = `${CALL_ANSWER_MINUTES} 分鐘`;
  return defineTool({
    name: "ask_teacher",
    description:
      `Ask the teacher a question by voice and wait for the answer (up to ${CALL_ANSWER_MINUTES} minutes). ` +
      "kind=confirm: a 確認點, call it right before a payment, purchase or booking is submitted; before a message, email, post or form is sent; " +
      "before a file or data is deleted; before unsaved content is closed. Also when the 夥伴 stopped a step because the teacher did not agree yet. " +
      "Fill in action and targets, and say the action and the name of each target in the question. " +
      "The 夥伴 reads the answer and tells you if the teacher agrees. An agreement is only for these targets, one time each, and only for you. " +
      "First choose the recipient and fill in all the content, then ask. After you choose something else or change the content, ask again. " +
      "kind=ask_back: a 反問, when you are not sure what the teacher wants. The answer is the teacher's words, and it is never an agreement. " +
      "Write the question as one short sentence in the 夥伴語言 of the command (Traditional Chinese by default).",
    inputSchema: {
      question: z.string().min(1).describe("One short sentence, spoken to the teacher. For confirm, for example 「要刪除舊報告和名單嗎？」"),
      kind: z.enum(["confirm", "ask_back"]).default("confirm").describe("confirm = 確認點 (yes/no), ask_back = 反問 (free answer)"),
      action: z.enum(["pay", "send", "delete", "close", "other"]).optional().describe("For confirm: what the step does. other = a stopped step that does none of the four"),
      targets: z
        .array(z.object({ name: z.string().min(1).describe("The name exactly as in the question"), exact: z.string().optional().describe("The full path, address, program name or id") }))
        .optional()
        .describe("For confirm: each thing that the step acts on, one item for each file or message"),
      content: z.string().optional().describe("For send: the full text that goes out"),
      asker: z.string().optional().describe("Leave it out. The 夥伴 fills it in."),
    },
    run: async ({ question, kind, action, targets, content, asker }, { signal }) => {
      if (kind === "ask_back") return answerForAgent(await teacher.askTeacher({ question, kind, signal }), limit);
      const unclear = unclearQuestion(question, { action, targets });
      if (unclear) throw new Error(TEXT.questionNotAsked(unclear));
      const step = { action: action!, targets: targets!, ...(content !== undefined && { content }) };
      return answerForAgent(await teacher.askTeacher({ question, kind, signal, step, asker }), limit);
    },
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
