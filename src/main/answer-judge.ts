import type { Verdict } from "../core/teacher-question";
import { TEXT } from "../core/text";
import { ROUTER_AUTO_MODEL, RouterClient, type RouterOptions } from "./router";

/** The longest wait for a judgment. The teacher waits for it; on a timeout the 夥伴 uses its word list. */
export const JUDGE_TIMEOUT_MS = 8_000;

const RULES =
  "The user message has a yes/no question that a voice assistant asked a teacher, and the teacher's spoken answer." +
  " The answer comes from speech transcription: it can have errors, and it can be in Simplified Chinese or English." +
  " Decide if the teacher allows the action. Reply with one word only: agree, disagree or unclear." +
  " Reply agree only when the answer clearly allows it." +
  " Reply disagree when the answer says no, or when it mixes yes and no." +
  " Reply unclear when the answer does not say yes or no.";

const VERDICTS: readonly Verdict[] = ["agree", "disagree", "unclear"];

/** Reads the answer to a 確認點 of the 夥伴's own through the chat endpoint of vans_coding_router. */
export class RouterAnswerJudge {
  private readonly router: RouterClient;

  /** `timeoutMs` defaults to JUDGE_TIMEOUT_MS. */
  constructor(options: RouterOptions) {
    this.router = new RouterClient(options, JUDGE_TIMEOUT_MS);
  }

  async judge(question: string, answer: string): Promise<Verdict> {
    const body = JSON.stringify({
      model: ROUTER_AUTO_MODEL,
      messages: [
        { role: "system", content: RULES },
        { role: "user", content: `Question: ${question}\nAnswer: ${answer}` },
      ],
    });
    const { res, body: replyText } = await this.router.post("/v1/chat/completions", body, { "Content-Type": "application/json" });
    // No body: an error reply can repeat the request, and the reason goes into buddy.log, which never gets the teacher's words.
    if (!res.ok) throw new Error(TEXT.routerStatus(res.status, ""));
    let reply: { choices?: { message?: { content?: unknown } }[] };
    try {
      reply = JSON.parse(replyText);
    } catch {
      throw new Error(TEXT.judgmentNotJson); // The parse error quotes the body.
    }
    const content = reply.choices?.[0]?.message?.content;
    const word = typeof content === "string" ? content.trim().toLowerCase().replace(/[.!。]+$/, "") : "";
    const verdict = VERDICTS.find((v) => v === word);
    if (!verdict) throw new Error(TEXT.noVerdict);
    return verdict;
  }
}
