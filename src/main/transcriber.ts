import type { TranscribeRequest } from "../core/ports";
import { TEXT } from "../core/text";
import type { BuddyLanguage } from "../core/language";
import { timed, type Log } from "./log";
import { ROUTER_AUTO_MODEL, RouterClient, type RouterOptions } from "./router";

/**
 * The router's automatic model. The teacher's transcription rack holds only gpt-transcribe, the one model
 * whose `languages` takes a region code such as zh-tw, so `languages[]` always counts.
 */
export const TRANSCRIBE_MODEL = ROUTER_AUTO_MODEL;
/**
 * The `languages[]` value for each 夥伴語言. Send only one: the router forwards the form fields as they are,
 * but it keeps only the last value of a repeated field name.
 */
const TRANSCRIBE_LANGUAGE: Record<BuddyLanguage, string> = { "zh-TW": "zh-tw", en: "en" };
/** Without a limit, a router that never answers keeps the 夥伴 in 處理中 forever. */
export const TRANSCRIBE_TIMEOUT_MS = 20_000;

/** 轉錄器: sends the audio and the vocabulary prompt to vans_coding_router. */
export class RouterTranscriber {
  private readonly router: RouterClient;

  /** `timeoutMs` defaults to TRANSCRIBE_TIMEOUT_MS. */
  constructor(options: RouterOptions) {
    this.router = new RouterClient(options, TRANSCRIBE_TIMEOUT_MS);
  }

  async transcribe(req: TranscribeRequest): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([req.audio], { type: req.mime }), `audio.${extensionFor(req.mime)}`);
    form.append("model", TRANSCRIBE_MODEL);
    form.append("languages[]", TRANSCRIBE_LANGUAGE[req.language]);
    form.append("prompt", req.prompt);
    const { res, body } = await this.router.post("/v1/audio/transcriptions", form);
    if (!res.ok) throw new Error(TEXT.routerStatus(res.status, body.slice(0, 200)));
    return String((JSON.parse(body) as { text?: unknown }).text ?? "").trim();
  }
}

function extensionFor(mime: string): string {
  if (mime.includes("wav")) return "wav";
  if (mime.includes("ogg")) return "ogg";
  return "webm";
}

/**
 * The 轉錄器 with its buddy.log lines. An answer or 插話 transcription logs its start, its end and its time.
 * A listening from rest (指令 or 聽寫) logs nothing here: its failure writes one line with the reason only (the 夥伴核心 writes it).
 */
export function loggedTranscriber(log: Log, inner: { transcribe(req: TranscribeRequest): Promise<string> }) {
  return {
    transcribe: (req: TranscribeRequest) => (req.fromRest ? inner.transcribe(req) : timed(log, "transcribe", () => inner.transcribe(req))),
  };
}
