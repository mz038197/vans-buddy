// Jev (ADR 0014): a small fast model that reads the 登記表 and tells which thing a sentence of the teacher is about.
// The question texts, the options and the rules are those of the exam of VC-794. Change them only together with a new exam.
import { TEXT } from "./text";

/** One row of the 登記表 for Jev, in the order in which the teacher gave the things. */
export interface JevRow {
  name: string;
  /** What the teacher said when the thing started. */
  words: string;
  /** How far it is. */
  step: string;
  /** Its 組員 waits for an answer of the teacher. */
  waiting: boolean;
  question?: string;
  /** It has the 畫面. */
  screen: boolean;
  done: boolean;
}

export interface JevAnswers {
  which: { choice: string; probabilities: Record<string, number> };
  /** For each row: does the sentence speak of it? 0 to 1. */
  mentioned: number[];
  /** Does the teacher also want something that is not in the 登記表? */
  newThing: number;
  /** Must everything stop? */
  all: number;
}

/** What to do with a sentence. The numbers are places in the 登記表. */
export type Decision =
  /** It is not for the 夥伴. */
  | { act: "not" }
  /** Nobody knows which thing it is about. */
  | { act: "ask" }
  /** The words go to the 組員 of `rows`. `isNew`: they also ask for a new thing. */
  | { act: "give"; rows: number[]; isNew: boolean }
  /** `rows` empty: the teacher did not say which one. */
  | { act: "stop"; rows: number[]; all: boolean; isNew: boolean };

/** Asks Jev. Rejects when it does not answer in time, or cannot. The error never has the words of the teacher. */
export interface JevPort { ask(body: object): Promise<unknown> }

export const JEV_MODEL = "openrouter@typesafe/jev-1.16";
/** An option below this probability is not sure enough. */
const SURE = 0.5;
/** An answer to a yes-no question is yes from this number on. */
const YES = 0.5;
/**
 * When the sentence speaks of a known thing, a new thing is yes only from this number on. In the exam, a second order had 0.95 or more.
 * 「把植物的那個網頁關掉」 had up to 0.68, when the name of its thing did not have 「植物」.
 */
const YES_TOO = 0.8;
/** 200 is an estimate. */
const WORDS_LIMIT = 200;

const VALUE = { new: "新的事", stop: "要停", ask: "分不出來", not: "不是對夥伴說的" };
const INSTRUCTIONS =
  "老師正在教室上課，電腦上有一個語音助理叫「夥伴」。「登記表」是夥伴手上的事，照老師交代的先後排。「老師剛說的話」是語音轉的文字，可能有同音的錯字。這句話是關於哪一件事？老師說「第幾個」時，看交代的順序。說「剛剛那個」時，是最近交代的那一件；但是有剛做完的事時，先看老師說的是不是那一件，分不出來就選「分不出來」。有一件在等老師回答時，老師的回答（例如「好」「不要」「可以」）是關於那一件。只有一件合得上時，選那一件。有兩件以上合得上，而且話裡沒有說是哪一件時，選「分不出來」，不要猜。老師叫夥伴停下來、等一下、不要再弄，而沒有指哪一件時，選「要停」。叫學生停下來，不是「要停」，是「不是對夥伴說的」。";
const CRITERIA = {
  thing: "這句話是要補充、修改、取消、停掉或回答這一件事。",
  new: "老師要夥伴做一件登記表裡沒有的事。",
  stop: "老師叫夥伴現在停下來、等一下或不要再弄，沒有指出哪一件，或是要全部都停。",
  ask: "是對夥伴說的，老師指的是其中一件（例如「那個」），但是有兩件以上合得上，不知道是哪一件，要問老師。",
  not: "對學生說的話（也包含叫學生停下來或等一下）、講課，或沒有要夥伴做什麼。",
};
const mentioned = (value: string) =>
  `「老師剛說的話」有沒有講到登記表的「${value}」？從話裡看得出來就是這一件時，才算有。話裡沒有說清楚，也可能是登記表裡的別件時，算沒有。登記表只有這一件合得上時，算有。老師說「第幾個」時，看交代的順序。說「剛剛那個」時，是最近交代的那一件；但是有剛做完的事時，先看老師說的是不是那一件，分不出來就算沒有。這句話是語音轉的文字，可能有同音的錯字。`;
const NEW_THING = "老師這句話有沒有要夥伴做一件登記表裡沒有的事？補充、修改、取消、停掉或回答登記表裡的事，不算。";
const ALL = "老師這句話是不是要夥伴把手上的事全部都停掉？只是叫夥伴停下來或等一下，沒有說「全部」「都」這一類的話時，不算。";

const short = (text: string) => [...text].slice(0, WORDS_LIMIT).join("");
/** Several sentences can be one text, and a stop is often the last one. */
const newest = (text: string) => [...text].slice(-WORDS_LIMIT).join("");
const valueOf = ({ name }: JevRow, i: number) => `第${i + 1}件：${short(name)}`;
const yesNo = (instructions: string) => ({ type: "noul", instructions });

/** The body for POST /v1/decisions. Only the sentence and the 登記表 are in it. */
export function jevRequest(table: readonly JevRow[], said: string): object {
  const rows = table.map((row, i) => ({
    交代的順序: i + 1,
    名稱: short(row.name),
    老師的原話: short(row.words),
    現在做到哪一步: row.done ? TEXT.stepDone : row.step,
    在等老師回答: row.waiting,
    ...(row.question && { 夥伴問老師的問題: short(row.question) }),
    正在用畫面: row.screen,
  }));
  const values = table.map(valueOf);
  return {
    model: JEV_MODEL,
    state: { 登記表: rows, 老師剛說的話: newest(said) },
    questions: {
      which: {
        type: "choice",
        instructions: INSTRUCTIONS,
        criteria: Object.fromEntries([...values.map((value) => [value, CRITERIA.thing]), ...(["new", "stop", "ask", "not"] as const).map((key) => [VALUE[key], CRITERIA[key]])]),
      },
      ...Object.fromEntries(values.map((value, i) => [`t${i + 1}`, yesNo(mentioned(value))])),
      new_thing: yesNo(NEW_THING),
      all: yesNo(ALL),
    },
  };
}

/** Read the answer of the router, or throw when something is missing. `rows`: how many things the 登記表 had. */
export function jevAnswers(reply: unknown, rows: number): JevAnswers {
  const answers = (reply as { answers?: Record<string, { choice?: unknown; probabilities?: unknown; noul?: unknown }> } | null)?.answers;
  const number = (key: string) => {
    const value = answers?.[key]?.noul;
    if (typeof value !== "number") throw new Error(TEXT.jevBadAnswer);
    return value;
  };
  const which = answers?.which;
  const probabilities = which?.probabilities as Record<string, number> | undefined;
  if (typeof which?.choice !== "string" || typeof probabilities?.[which.choice] !== "number") throw new Error(TEXT.jevBadAnswer);
  return { which: { choice: which.choice, probabilities }, mentioned: Array.from({ length: rows }, (_, i) => number(`t${i + 1}`)), newThing: number("new_thing"), all: number("all") };
}

export function decide(table: readonly JevRow[], answers: JevAnswers): Decision {
  const { choice, probabilities } = answers.which;
  const sure = probabilities[choice]! >= SURE;
  const rows = table.flatMap((_, i) => (answers.mentioned[i]! >= YES ? [i] : []));
  const isNew = answers.newThing >= (rows.length ? YES_TOO : YES);
  if (choice === VALUE.not && sure) return { act: "not" };
  if (choice === VALUE.stop && answers.all >= YES) return { act: "stop", rows: [], all: true, isNew };
  // Each 組員 reads its own part, also a stop.
  if (rows.length + Number(isNew) >= 2) return { act: "give", rows, isNew };
  if (choice === VALUE.stop && sure) return { act: "stop", rows, all: false, isNew };
  if (!sure || choice === VALUE.ask) return { act: "ask" };
  const row = table.findIndex((one, i) => valueOf(one, i) === choice);
  return { act: "give", rows: row < 0 ? [] : [row], isNew: row < 0 };
}
