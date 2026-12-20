// The criteria of VC-329, phase 2, as numbers. The input is what scripts.ts saw. `null`: it cannot say yet.
import type { TrialResult } from "../result";
import type { ItemState } from "./money";
import { itemMinutes, itemOf, type ItemId } from "./plan";
import { endedWell, type AnswerResult, type CallFacts, type JkData, type LectureData, type LostData, type Missed, type RestartData, type SentenceResult, type SlidesData, type StartStopData, type SwitchData, type TalkData } from "./scripts";

const CONNECT_SECONDS = 5;
const E_RIGHT = 0.9; // 36 of 40
const E_WRONG = 4; // of 40, the most that can still pass
/** Vans accepted 2.5 and 3 seconds on 2026-12-20. The ticket started with 1.5 and 2.5. */
const HALF_SECONDS = 2.5;
const MOST_SECONDS = 3;
export const GOOD_SCORE = 4;
const EXTRA_SECONDS = 60;
const PLAYED_SECONDS = 550;

const sec = (n: number | null) => (n === null ? "沒有量到" : `${n.toFixed(1)} 秒`);
const within = (n: number | null, limit: number) => n !== null && n <= limit;
/** The smallest value that this share of the list does not exceed. */
export const share = (list: number[], part: number): number | null => (list.length ? [...list].sort((a, b) => a - b)[Math.ceil(list.length * part) - 1] : null);

const END_WORDS: Record<string, string> = { lost: "連線中斷", "no-router": "連不到 router", "router-ended": "router 結束了通話", "router-refused": "router 不讓通話繼續", "no-connection": "沒有接通", money: "錢用到上限", idle: "20 秒沒有說話，自動掛斷", time: "時間到" };
export const endWords = (reason: string): string => END_WORDS[reason] ?? (reason.startsWith("openai-") ? `OpenAI 結束了通話（${reason.slice(7)}）` : reason || "沒有開始");
const ends = (name: string, f: CallFacts) => [...(endedWell(f) ? [] : [`${name}提早結束：${endWords(f.reason)}`]), ...f.notes.map((n) => `${name}：${n}`)];
const answerLine = (a: AnswerResult) => `${a.ok ? "對" : "錯"}：「${a.ask}」→「${a.answer || "沒有回答"}」${a.ok ? "" : `（應該是：${a.should}）`}`;
const MISSED: Record<Missed, string> = { time: "時間不夠，還沒念到", unheard: "沒有收到字", late: "來不及念" };
const sentenceLine = (s: SentenceResult) => `${s.missed ? MISSED[s.missed] : s.slip ? "念錯，沒有算" : s.ok ? "對" : "錯"}：「${s.say}」→ ${s.did || "沒有派工"}${s.ok || !s.heard ? "" : `（聽成：${s.heard}）`}`;

type Verdict = Pick<TrialResult, "pass" | "why" | "open" | "lines"> & { title: string };
const FAKE_VOICE = "說話的是電腦的離線語音，不是 Vans（代替）";
const FAKE_PICTURE = "畫面是程式畫的假影像，不是真的螢幕和鏡頭（代替）";

/** `why`: the first criterion that failed. */
function verdict(title: string, checks: [boolean, string][], lines: string[]): Verdict {
  const failed = checks.filter(([good]) => !good).map(([, why]) => why);
  return { title, pass: !failed.length, why: failed.join("；") || undefined, lines };
}

const JUDGES: Record<Exclude<ItemId, "D">, (parts: Map<string, unknown>) => Verdict> = {
  JK: (p) => {
    const calls = [...p.values()] as JkData[];
    return verdict(
      "接通、掛斷、聽寫",
      [
        [calls.every((c) => within(c.connectSeconds, CONNECT_SECONDS)), "有一次沒有在 5 秒內接通"],
        [calls.every((c) => c.spoke), "有一次夥伴沒有回應"],
        [calls.every((c) => c.hungUp), "有一次說「掛斷」沒有結束"],
        [calls.every((c) => c.quiet), "聽寫時夥伴說話了"],
      ],
      [FAKE_VOICE, ...calls.flatMap((c, i) => [`第 ${i + 1} 次：接通 ${sec(c.connectSeconds)}，說「掛斷」${c.hungUp ? "有" : "沒有"}結束，聽寫時${c.quiet ? "安靜" : "說話了"}`, ...ends(`第 ${i + 1} 次`, c)]), life(calls)],
    );
  },
  E: (p) => {
    const calls = [...p.values()] as TalkData[];
    const all = calls.flatMap((c) => c.lines);
    const counted = all.filter((l) => !l.slip);
    const isRule = (l: SentenceResult) => RULE_SENTENCE.test(l.say);
    const right = counted.filter((l) => l.ok).length;
    const slips = all.length - counted.length;
    const missed = all.filter((l) => l.missed);
    const need = Math.ceil(all.length * E_RIGHT);
    const rules = all.filter(isRule);
    const lines = [`正確 ${right}/${counted.length} 句`, `「停」和換頁：${rules.filter((l) => l.ok).length}/${rules.length} 次正確`, `沒有算的：${slips} 句（Vans 念錯 ${slips - missed.length} 句，還沒念到 ${missed.length} 句）`, ...calls.flatMap((c, i) => ends(`第 ${i + 1} 次`, c)), ...all.filter((l) => !l.ok).map(sentenceLine), life(calls)];
    const v = verdict(
      "聽懂中文、派對工作",
      [
        [right + slips >= need, `正確的太少（要 ${need} 句，現在 ${right} 句）`],
        [rules.every((l) => l.ok || l.slip), "「停」或換頁有錯"],
        [calls.every(endedWell), "通話中途斷了"],
      ],
      lines,
    );
    if (v.pass && (right < need || rules.some((l) => l.slip))) return { ...v, pass: null, open: missed.length ? `${missed.some((l) => l.missed === "time") ? "時間不夠，" : ""}還有 ${missed.length} 句沒有念到，不算念錯` : "有幾句念錯了，所以還不能決定" };
    return v;
  },
  FG: (p) => {
    const calls = [...p.values()] as TalkData[];
    const waits = calls.flatMap((c) => c.waits);
    const half = share(waits, 0.5);
    const most = share(waits, 0.9);
    return verdict(
      "回答快不快、聲音好不好聽",
      [
        [within(half, HALF_SECONDS), `一半的回答慢於 ${HALF_SECONDS} 秒`],
        [within(most, MOST_SECONDS), `九成的回答慢於 ${MOST_SECONDS} 秒`],
        [calls.some((c) => (c.score ?? 0) >= GOOD_SCORE), "沒有一種聲音得到 4 分"],
      ],
      [`一半的回答在 ${sec(half)} 內出聲，九成在 ${sec(most)} 內（${waits.length} 次）`, ...calls.map((c) => `聲音 ${c.voice}：${c.score ?? "沒有評"} 分`)],
    );
  },
  L: (p) => {
    const names: Record<string, string> = { crash: "夥伴當掉", offline: "斷網", sleep: "睡眠" };
    const calls = [...p.entries()].map(([id, d]) => ({ name: names[id], d: d as LostData }));
    return verdict(
      "沒有人用的通話會自己結束",
      [
        [calls.every((c) => c.d.extraSeconds !== null), "有一次沒有做完"],
        [calls.every((c) => c.d.extraSeconds === null || c.d.extraSeconds <= EXTRA_SECONDS), "多計費超過 60 秒"],
        [calls.every((c) => !c.d.own.includes("沒有")), "有一次沒有自己結束"],
      ],
      ["夥伴當掉是真的關掉通話的程式；斷網和睡眠是模擬的（代替）", FAKE_VOICE, ...calls.flatMap((c) => [`${c.name}：多算 ${sec(c.d.extraSeconds)}，${c.d.own}`, ...c.d.notes.map((n) => `${c.name}：${n}`)])],
    );
  },
  LR: (p) => {
    const d = [...p.values()][0] as RestartData;
    const v = verdict("router 重新啟動", [[d.downSeconds !== null, "router 沒有重新啟動"], [d.downSeconds === null || !d.own || d.own === "router 已經自己結束通話", "重新啟動後，router 沒有繼續看守"], [(d.downSeconds !== null && !d.own) || (d.recorded !== null && d.recorded > 0), "router 沒有記錄秒數"]], [`router 停了 ${sec(d.downSeconds)}`, `重新啟動後：${d.own || "沒有看到結果"}，多算 ${sec(d.extraSeconds)}`, `router 記錄的秒數：${d.recorded ?? "沒有"}`, ...d.notes]);
    // The call has a limit, so a slow restart leaves no time to see what the router does.
    return v.pass && !d.own ? { ...v, pass: null, open: "router 太晚回來，來不及看它會不會結束通話" } : v;
  },
  V1: (p) => {
    const d = [...p.values()][0] as SlidesData;
    const right = d.answers.filter((a) => a.ok).length;
    return verdict("看懂投影片", [[right >= 9, `答對太少（要 9 題，現在 ${right} 題）`], [endedWell(d) || d.answers.length === 10, "通話中途斷了"]], [`答對 ${right}/${d.answers.length} 題`, FAKE_PICTURE, FAKE_VOICE, ...d.answers.map(answerLine), ...ends("通話", d)]);
  },
  V2: (p) => {
    const d = [...p.values()][0] as StartStopData;
    return verdict(
      "開始和停止傳螢幕",
      [
        [within(d.startSeconds, 5), "沒有在 5 秒內開始傳"],
        [!!d.remembers.ok, "開始傳畫面後，忘了之前的對話"],
        [within(d.stopSeconds, 1), "沒有在 1 秒內停止送影像"],
        [!!d.blind.ok, "停止後，沒有說自己看不到"],
      ],
      [`開始傳：${sec(d.startSeconds)}；停止傳：${sec(d.stopSeconds)}`, "每一段問完就結束，不滿 1 分鐘，比較省錢", FAKE_PICTURE, FAKE_VOICE, ...[d.sees, d.remembers, d.blind].map(answerLine), ...ends("通話", d)],
    );
  },
  V4: (p) => {
    const d = [...p.values()][0] as SwitchData;
    const right = d.answers.filter((a) => a.ok).length;
    const source = d.answers.find((a) => a.ask.includes("螢幕還是鏡頭"));
    return verdict(
      "從螢幕換到鏡頭",
      [
        [within(d.switchSeconds, 2), "沒有在 2 秒內換過去"],
        [endedWell(d), "通話中途斷了"],
        [right >= 4, `答對太少（要 4 題，現在 ${right} 題）`],
        [!!source?.ok, "沒有說對現在是鏡頭"],
      ],
      [`換過去：${sec(d.switchSeconds)}；答對 ${right}/${d.answers.length} 題`, FAKE_PICTURE, FAKE_VOICE, ...d.answers.map(answerLine), ...ends("通話", d)],
    );
  },
  H: (p) => {
    const names: Record<string, string> = { "1a": "第一段第 1 次", "1b": "第一段第 2 次", "2": "第二段" };
    return lectures("聽講課時不插嘴", [...p.entries()].map(([id, d]) => ({ name: names[id], d: d as LectureData })));
  },
  V3: (p) => {
    const v = lectures("一邊傳螢幕，一邊聽講課", [{ name: "第一段", d: [...p.values()][0] as LectureData }]);
    return { ...v, lines: [...v.lines, FAKE_PICTURE] };
  },
};
const RULE_SENTENCE = /^夥伴，(停|停下來|下一頁|上一頁)。$/;
const life = (calls: CallFacts[]) => `expires_at：接通後 ${[...new Set(calls.map((c) => (c.lifeSeconds === null ? "沒有收到" : `${c.lifeSeconds} 秒`)))].join("、")}`;

function lectures(title: string, list: { name: string; d: LectureData & { strict?: boolean } }[]): Verdict {
  const at = (s: number) => `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  const cues = list.flatMap((l) => l.d.cues);
  const answered = cues.filter((c) => c.answered).length;
  return verdict(
    title,
    [
      [list.every((l) => endedWell(l.d) && l.d.playedSeconds >= PLAYED_SECONDS), "有一段沒有播完"],
      [list.every((l) => !l.d.wrongJobs.length), "把講課當成要做的事"],
      [list.every((l) => l.d.wrongAnswers.length <= 1), "講課時插嘴太多次"],
      [!cues.length || (cues.length === 10 && answered >= 9), `對夥伴說的話，回應太少（${answered}/${cues.length}）`],
    ],
    list.flatMap((l) => [
      `${l.name}${l.d.strict ? "（用比較嚴格的指示）" : ""}：播了 ${at(Math.round(l.d.playedSeconds))}，錯誤派工 ${l.d.wrongJobs.length} 次，誤回答 ${l.d.wrongAnswers.length} 次`,
      ...l.d.wrongJobs.map((s) => `${l.name} ${at(s)}：錯誤派工`),
      ...l.d.wrongAnswers.map((s) => `${l.name} ${at(s)}：誤回答`),
      ...l.d.cues.filter((c) => !c.answered).map((c) => `${l.name}：沒有回應「${c.text}」`),
      ...(l.d.cues.length ? [`${l.name}：回應了 ${l.d.cues.filter((c) => c.answered).length}/${l.d.cues.length} 句`] : []),
      ...ends(l.name, l.d),
    ]),
  );
}

/** The first call of trial E can already decide it. Then the second one would only cost money. */
export const cannotPass = (d: TalkData): boolean => !endedWell(d) || d.lines.filter((l) => !l.ok && !l.slip).length > E_WRONG || d.lines.some((l) => !l.ok && !l.slip && RULE_SENTENCE.test(l.say));

/** All parts must be done. Otherwise there is no verdict yet. */
export function judge(id: Exclude<ItemId, "D">, state: ItemState): TrialResult {
  const item = itemOf(id);
  const done = new Map(item.parts.filter((p) => state.parts[p.id]).map((p) => [p.id, state.parts[p.id].data]));
  // Trial E gives FG its data, so FG can have more parts than the plan.
  if (id === "FG") for (const [k, v] of Object.entries(state.parts)) done.set(k, v.data);
  const planned = itemMinutes(item);
  const minutes = `router 算了 ${state.minutes.toFixed(2)} 分鐘（計畫 ${planned.toFixed(1)} 分鐘）`;
  const over = id === "E" && [...done.values()].some((d) => cannotPass(d as TalkData));
  if (id !== "FG" && !over && done.size < item.parts.length) return { item: id, title: item.name, pass: null, open: "還沒有做完", lines: [`做完 ${done.size}/${item.parts.length} 次`, minutes] };
  const v = JUDGES[id](done);
  return { item: id, ...v, lines: [...v.lines, ...(planned ? [minutes] : [])] };
}

/** Is one part good by itself? It decides which part to do again. */
export function partIsGood(id: ItemId, data: unknown): boolean {
  switch (id) {
    case "JK":
      return !!JUDGES.JK(new Map([["1", data]])).pass;
    case "E": {
      const { lines } = data as TalkData;
      return endedWell(data as TalkData) && lines.filter((l) => l.ok).length >= lines.length * E_RIGHT && lines.every((l) => l.ok || !RULE_SENTENCE.test(l.say));
    }
    case "L":
      return !!JUDGES.L(new Map([["crash", data]])).pass;
    case "H":
      return !!JUDGES.H(new Map([["2", data]])).pass;
    default:
      return id !== "D" && !!JUDGES[id](new Map([["1", data]])).pass;
  }
}
