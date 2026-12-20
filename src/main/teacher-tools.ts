// ask_teacher on the 夥伴 MCP: a 確認點 or a 反問. The call waits until the teacher answers (or the time is over).
import { z } from "zod";
import { answerForAgent, type TeacherAnswer, type TeacherQuestion } from "../core/teacher-question";
import { defineTool, type BuddyTool } from "./buddy-mcp";

/** The part of the 夥伴核心 that asks the teacher. `Buddy` implements it. */
export interface TeacherAsker {
  askTeacher(question: TeacherQuestion): Promise<TeacherAnswer>;
}

/**
 * Claude Code stops a tool that is silent for 5 minutes. In the 新版 a question waits 10 minutes, and a second one waits for
 * the first. So give it 1 hour: the 夥伴核心 has the real limit.
 */
export const TEACHER_WAIT_ENV = { CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(60 * 60_000) };

/** `newVersion`: the teacher has 10 minutes in place of 60 seconds. */
export function askTeacherTool(teacher: TeacherAsker, newVersion = false): BuddyTool {
  return defineTool({
    name: "ask_teacher",
    description:
      `Ask the teacher a question by voice and wait for the answer (up to ${newVersion ? "10 minutes" : "60 s"}). ` +
      "kind=confirm: a 確認點, call it right before a payment, purchase or booking is submitted; before a message, email, post or form is sent; " +
      "before a file or data is deleted; before unsaved content is closed. " +
      "The answer is the teacher's words as transcribed. Do the step only on a clear yes; ask again when the answer is not clear. " +
      "kind=ask_back: a 反問, when you are not sure what the teacher wants. The answer is the teacher's words. " +
      "Write the question as one short sentence in Traditional Chinese.",
    inputSchema: {
      question: z.string().min(1).describe("One short sentence in Traditional Chinese, spoken to the teacher"),
      kind: z.enum(["confirm", "ask_back"]).default("confirm").describe("confirm = 確認點 (yes/no), ask_back = 反問 (free answer)"),
    },
    run: async ({ question, kind }, { signal }) => answerForAgent(await teacher.askTeacher({ question, kind, signal }), newVersion ? "10 分鐘" : undefined),
  });
}
