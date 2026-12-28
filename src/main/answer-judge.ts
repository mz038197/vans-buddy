import type { Verdict } from "../core/teacher-question";
import { TEXT } from "../core/text";
import { RouterClient, type RouterOptions } from "./router";

/** The longest wait for a judgment. The teacher waits for it. On a timeout, the old version uses its word list and the new version asks again. */
export const JUDGE_TIMEOUT_MS = 8_000;

const RULES =
  "The user message has a yes/no question that a voice assistant asked a teacher, and the teacher's spoken answer." +
  " The answer comes from speech transcription: it can have errors, and it can be in Simplified Chinese or English." +
  " Decide if the teacher allows the action. Reply with one word only: agree, disagree or unclear." +
  " Reply agree only when the answer clearly allows it." +
  " Reply disagree when the answer says no, or when it mixes yes and no." +
  " Reply unclear when the answer does not say yes or no.";

const VERDICTS: readonly Verdict[] = ["agree", "disagree", "unclear"];

/** Only for the old version: reads the answer to a 確認點 of the 夥伴's own, through the chat endpoint of vans_coding_router. In the 新版 the 組長 reads all answers. */
export class RouterAnswerJudge {
  private readonly router: RouterClient;

  /** `timeoutMs` defaults to JUDGE_TIMEOUT_MS. */
  constructor(options: RouterOptions) {
    this.router = new RouterClient(options, JUDGE_TIMEOUT_MS);
  }

  async judge(question: string, answer: string): Promise<Verdict> {
    const reply = await this.router.chat(RULES, `Question: ${question}\nAnswer: ${answer}`, TEXT.judgmentNotJson);
    const word = reply.toLowerCase().replace(/[.!。]+$/, "");
    const verdict = VERDICTS.find((v) => v === word);
    if (!verdict) throw new Error(TEXT.noVerdict);
    return verdict;
  }
}
