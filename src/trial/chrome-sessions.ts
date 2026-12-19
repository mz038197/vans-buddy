// Trial B: two Claude Code sessions use Claude in Chrome at the same time, 5 rounds.
// The proof comes from the test pages, not from what Claude says: each Chrome tab gets its own number
// (sessionStorage), and each page reports its tab and the word that was typed into it.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { PromptResult } from "./acp-pair";
import type { TrialResult } from "./result";

export const ROUNDS = 5;
export const ROUND_LIMIT_MS = 180_000;
export const SESSIONS = ["甲", "乙"] as const;
export type SessionName = (typeof SESSIONS)[number];

/** A page opened, or the teacher's word was submitted on it. */
export interface PageEvent { session: SessionName; round: number; tab: string; kind: "open" | "submit"; word?: string }
export interface RoundRun extends PromptResult { session: SessionName; round: number; word: string; code: string; failed?: string }

/** The part of AcpSessions that this trial uses. */
export interface SessionsPort {
  newSession(): Promise<string>;
  prompt(sessionId: string, text: string): Promise<PromptResult>;
  cancel(sessionId: string): void;
}

/** Why trial B cannot start. Each one has its own screen. */
export type ChromeProblem = "chrome-closed" | "login" | "extension" | "several-browsers" | "limit" | "unknown";
const CHECK_LIMIT_MS = 60_000;
/** The words of Claude Code when the account can do no more now. They come as an error, or as the reply. */
const LIMIT = /(usage|session|weekly|rate|spend\w*) limit|hit your limit|credit balance|rate_limit|billing_error/i;
const LOGIN = /auth|log ?in/i;

/** Ask Claude Code for one harmless Chrome call. It opens no tab. null: Chrome works. */
export async function findChromeProblem(sessions: SessionsPort & { start(): Promise<void> }, limitMs = CHECK_LIMIT_MS): Promise<ChromeProblem | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("too slow")), limitMs)));
    const check = async () => {
      await sessions.start();
      const id = await sessions.newSession();
      return sessions.prompt(id, "呼叫 Claude in Chrome 的 tabs_context_mcp 一次，不要給 createIfEmpty。不要做別的事，也不要開分頁。然後只回覆 OK。");
    };
    const result = await Promise.race([check(), late]);
    const trouble = result.disconnects.join(" ");
    if (/none has been selected/i.test(trouble)) return "several-browsers";
    if (!trouble && !result.chromeAnswers && LIMIT.test(result.reply)) return "limit";
    if (!trouble && !result.chromeAnswers && /run \/login/i.test(result.reply)) return "login";
    if (trouble || !result.chromeAnswers) return "extension";
    // With no tab open yet, the answer can be an error about the tab group. The connection works then.
    const failed = result.toolErrors.filter((e) => !/tab group/i.test(e)).length;
    return result.chromeAnswers > failed ? null : "unknown";
  } catch (err) {
    const words = (err as Error).message;
    return LIMIT.test(words) ? "limit" : LOGIN.test(words) ? "login" : "unknown";
  } finally {
    clearTimeout(timer);
  }
}

const random = () => randomBytes(3).toString("hex");

export class TestSite {
  readonly events: PageEvent[] = [];
  private readonly codes = new Map<string, string>();
  private base = "";
  private readonly server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const [, s, r, action] = url.pathname.split("/");
    const index = Number(s);
    const session = SESSIONS[index];
    const code = this.codes.get(`${s}/${r}`);
    if (!session || !code) return void res.writeHead(404).end();
    if (req.method === "GET" && !action) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return void res.end(pageHtml(session, Number(r)));
    }
    if (req.method !== "POST" || (action !== "open" && action !== "submit")) return void res.writeHead(404).end();
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const sent = new URLSearchParams(body);
      const word = sent.get("word");
      this.events.push({ session, round: Number(r), tab: sent.get("tab") ?? "", kind: action, ...(word === null ? {} : { word }) });
      res.writeHead(200, { "content-type": "text/plain" }).end(action === "submit" ? code : "");
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => this.server.once("error", reject).listen(0, "127.0.0.1", resolve));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** The address and the code of one page. The page shows the code only after a submit. */
  page(session: SessionName, round: number): { url: string; code: string } {
    const key = `${SESSIONS.indexOf(session)}/${round}`;
    const code = this.codes.get(key) ?? random();
    this.codes.set(key, code);
    return { url: `${this.base}/${key}`, code };
  }

  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }
}

function pageHtml(session: SessionName, round: number): string {
  return `<!doctype html><meta charset="utf-8"><title>試用 ${session} 第 ${round} 輪</title>
<h1>試用 ${session} 第 ${round} 輪</h1>
<form><label>暗號 <input id="word" autocomplete="off"></label> <button>登記</button></form><p id="out"></p>
<script>
const tab = sessionStorage.tab ??= Math.random().toString(36).slice(2);
const post = (action, data) => fetch(location.pathname + "/" + action, { method: "POST", body: new URLSearchParams({ tab, ...data }) }).then((r) => r.text());
post("open", {});
document.querySelector("form").onsubmit = async (e) => {
  e.preventDefault();
  document.querySelector("#out").textContent = "確認碼：" + await post("submit", { word: document.querySelector("#word").value });
};
</script>`;
}

export function roundPrompt(round: number, url: string, word: string): string {
  const where = round === 1 ? "開一個新的 Chrome 分頁，在那個分頁打開" : "在你上一輪用的同一個分頁打開（不要開新分頁）";
  return `用 Claude in Chrome 的工具做這件事。${where} ${url} 。在「暗號」欄輸入 ${word} ，按「登記」一次，然後只回覆頁面上出現的確認碼。做完不要關分頁。Chrome 工具不能用時，直接說原因，不要用別的方法。`;
}

/** Run all rounds. In each round, both sessions work at the same time. */
export async function runChromeRounds(sessions: SessionsPort, site: TestSite, show: (round: number) => void, stopped: () => boolean = () => false, limitMs = ROUND_LIMIT_MS): Promise<RoundRun[]> {
  const ids = new Map<SessionName, string>();
  for (const name of SESSIONS) ids.set(name, await sessions.newSession());
  const runs: RoundRun[] = [];
  for (let round = 1; round <= ROUNDS && !stopped(); round++) {
    show(round);
    const pair = await Promise.all(
      SESSIONS.map(async (session): Promise<RoundRun> => {
        const { url, code } = site.page(session, round);
        const word = random();
        const id = ids.get(session)!;
        let late = false;
        const timer = setTimeout(() => {
          late = true;
          sessions.cancel(id);
        }, limitMs);
        try {
          const result = await sessions.prompt(id, roundPrompt(round, url, word));
          return { session, round, word, code, ...result, ...(late ? { failed: "超過時間" } : {}) };
        } catch (err) {
          return { session, round, word, code, reply: "", disconnects: [], toolErrors: [], chromeAnswers: 0, failed: (err as Error).message };
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    if (stopped()) break; // The teacher stopped this round, so it does not count.
    runs.push(...pair);
  }
  return runs;
}

/** Words for the result file. Claude and Chrome can name other pages of Vans, and the file goes to Jira. */
const quote = (text: string) => {
  const clean = text.replace(/https?:\/\/(?!127\.0\.0\.1)\S+/g, "（網址）").replace(/\s+/g, " ").trim();
  return clean.length > 100 ? `${clean.slice(0, 100)}…` : clean;
};

export function judgeChromeRounds(runs: RoundRun[], events: PageEvent[]): TrialResult {
  const owners = new Map<string, Set<SessionName>>();
  // Without its number, nobody knows which tab a page was in. Two such pages are not "the same tab".
  for (const e of events) if (e.tab) owners.set(e.tab, (owners.get(e.tab) ?? new Set()).add(e.session));
  const home = new Map<SessionName, string>();
  const wrongTab: string[] = [];
  const lost: string[] = [];
  const undone: string[] = [];
  const toolErrors: string[] = [];
  for (const run of runs) {
    const at = `第 ${run.round} 輪 ${run.session}`;
    const mine = events.filter((e) => e.session === run.session && e.round === run.round);
    const submits = mine.filter((e) => e.kind === "submit");
    const known = mine.filter((e) => e.tab);
    for (const e of known) if (!home.has(run.session)) home.set(run.session, e.tab);
    if (known.some((e) => owners.get(e.tab)!.size > 1)) wrongTab.push(`${at}：和另一個 session 用了同一個分頁`);
    else if (known.some((e) => e.tab !== home.get(run.session))) wrongTab.push(`${at}：沒有用自己原來的分頁`);
    if (submits.some((e) => e.word !== run.word)) wrongTab.push(`${at}：頁面收到不是它的暗號`);
    if (run.disconnects.length) lost.push(`${at}：${run.disconnects.map(quote).join("；")}`);
    if (run.failed) undone.push(`${at}：${quote(run.failed)}`);
    else if (known.length < mine.length) undone.push(`${at}：測試頁沒有回報它在哪個分頁，所以不能判斷`);
    else if (!submits.some((e) => e.word === run.word)) undone.push(`${at}：測試頁沒有收到暗號。Claude 說：「${quote(run.reply) || "（沒有說話）"}」`);
    else if (!run.reply.includes(run.code)) undone.push(`${at}：登記了，但是 Claude 沒有說出確認碼。Claude 說：「${quote(run.reply) || "（沒有說話）"}」`);
    toolErrors.push(...run.toolErrors.map((t) => `${at}：${quote(t)}`));
  }
  const finished = runs.length === ROUNDS * SESSIONS.length;
  const list = (name: string, items: string[]) => [`${name}：${items.length} 次`, ...items];
  return {
    item: "B",
    title: "兩個 Claude Code session 同時用 Chrome，5 輪",
    pass: finished ? !wrongTab.length && !lost.length && !undone.length : null,
    why: finished ? (wrongTab.length ? "兩個 Claude 用錯分頁" : lost.length ? "Chrome 中途斷線" : "有一個 Claude 沒有做完") : undefined,
    ...(finished ? {} : { open: "沒有做完" }),
    lines: [
      `做完的輪數：${runs.length / SESSIONS.length}/${ROUNDS}`,
      ...list("用錯分頁", wrongTab),
      ...list("斷線", lost),
      ...list("沒有完成", undone),
      ...list("其他工具錯誤（不影響合格，請看一下）", toolErrors),
    ],
  };
}
