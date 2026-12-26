// 確認點 and 反問: what Claude Code asks the teacher through ask_teacher, and how a spoken answer is read.
import { plain } from "./fixed-phrases";
import { stripSpoken as strip } from "./spoken";

/**
 * - `confirm`: a 確認點. The answer is 同意 or 不同意.
 * - `ask_back`: a 反問. The answer is the teacher's own words.
 */
export type QuestionKind = "confirm" | "ask_back";

/** What a 確認點 asks for. `other`: a step that only looked dangerous. */
export type ConfirmedAction = "pay" | "send" | "delete" | "close" | "other";
export interface ConfirmedTarget {
  /** As the teacher hears it in the question. */
  name: string;
  /** The full path, address or id. */
  exact?: string;
}
export interface ConfirmedStep {
  action: ConfirmedAction;
  targets: ConfirmedTarget[];
  /** The text that goes out, when there is one. */
  content?: string;
}

export interface TeacherQuestion {
  question: string;
  kind: QuestionKind;
  /** Only in the 新版: what the teacher agrees to, for the 工具關卡. */
  step?: ConfirmedStep;
  /** Only in the 新版: who asks, from the 工具關卡. "": not a subagent. */
  asker?: string;
  /** Aborted when Claude Code cancels the call. The question then ends as 不同意. */
  signal?: AbortSignal;
}

export type TeacherAnswer =
  | { kind: "agree" }
  | { kind: "disagree"; reason: "said" | "timeout" | "cancelled" }
  | ({ kind: "reply"; text: string } & SaidBefore)
  /** The words of an answer to a 確認點, as heard. Claude Code judges them. */
  | ({ kind: "confirm_reply"; text: string } & SaidBefore);
/** In a 通話: what the teacher said before the answer, since the 夥伴 asked, oldest first. It can be a condition, or words for the students. */
interface SaidBefore { before?: string[] }

/** No answer in this time means 不同意. */
export const ANSWER_TIMEOUT_MS = 60_000;
/** Said before the question again when the 夥伴 did not understand the answer. */
export const NOT_CLEAR = "我沒聽清楚。";

export type Verdict = "agree" | "disagree" | "unclear";

// Check 不同意 first: 「不要」 contains 「要」, 「不好」 contains 「好」. A mixed answer is 不同意.
// Chinese and English answers always both count, whatever the 夥伴語言.
const DISAGREE = /不要|不行|不可以|不用|不好|不對|不是|不同意|不送|先不|別|取消|算了|停|^不$/;
const AGREE = /好|可以|^對|^是|同意|確定|沒問題|^行|^要|送出/; // not 「嗯」: it is often a pause, not a yes
// English is matched by whole words, so 「no」 in 「know」 does not count.
const EN_DISAGREE = /\b(no|nope|don'?t|not now)\b/;
const EN_AGREE = /\b(yes|sure|ok|okay|go ahead)\b/;

/** Lower case, with each run of punctuation and space made one space. The apostrophe stays: 「Don’t!」 → 「don't」. */
const words = (s: string) => s.toLowerCase().replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();

/** Read a spoken answer to a 確認點. Anything not clearly yes or no is `unclear`: the 夥伴 does not guess. */
export function classifyAnswer(text: string): Verdict {
  const s = strip(text);
  if (!s) return "unclear";
  const w = words(text);
  if (DISAGREE.test(s) || EN_DISAGREE.test(w)) return "disagree";
  if (AGREE.test(s) || EN_AGREE.test(w)) return "agree";
  return "unclear";
}

/** Only a short yes, and no condition. 「好」 two times is still one answer. */
const PLAIN_YES = /^(?:好[的啊]?|可以|對|嗯|ok|okay|yes|sure)+$/;
export const isPlainYes = (text: string): boolean => PLAIN_YES.test(plain(text));

const saidBefore = ({ before }: SaidBefore) =>
  before?.length
    ? `夥伴開始問以後、老師回答以前，老師還說了：${before.map((text) => `「${text}」`).join("")}。` +
      "這些話可能是回答的條件，也可能是對學生說的。是條件就照著做。這些話不能當作同意。不確定時，再用 ask_teacher 問一次。"
    : "";

/** The text that ask_teacher gives back to Claude Code. `limit`: how long the teacher had. */
export function answerForAgent(answer: TeacherAnswer, limit = "60 秒"): string {
  switch (answer.kind) {
    case "agree":
      return "老師同意。請繼續這一步。";
    case "reply":
      return `老師回答：「${answer.text}」${saidBefore(answer)}`;
    case "confirm_reply":
      return (
        `老師回答：「${answer.text}」。這是語音轉錄的原文，可能有錯字。` +
        "老師明確同意，才做這一步。老師不同意，就不要做這一步，停下來，用一句話告訴老師你沒有做。" +
        "回答不明確時，再用 ask_teacher（kind: \"confirm\"）問一次，不要猜。" +
        saidBefore(answer)
      );
    case "disagree":
      if (answer.reason === "timeout") return `老師 ${limit}沒有回答，當作不同意。不要做這一步，停下來，用一句話告訴老師你沒有做。`;
      if (answer.reason === "cancelled") return "這個問題已取消，當作不同意。不要做這一步。";
      return "老師不同意。不要做這一步，停下來，用一句話告訴老師你沒有做。";
  }
}
