import type { TranscribeRequest } from "../core/ports";
import { TEXT } from "../core/text";
import type { BuddyLanguage } from "../core/language";
import { timed, type Log } from "./log";

export const ROUTER_BASE_URL = "https://ai.vanscoding.com";
/**
 * The router's automatic model. The teacher's transcription rack holds only gpt-transcribe, the one model
 * whose `languages` takes a region code such as zh-tw, so `languages[]` always counts.
 */
export const TRANSCRIBE_MODEL = "vcr-auto";
/**
 * The `languages[]` value for each 夥伴語言. Send only one: the router forwards the form fields as they are,
 * but it keeps only the last value of a repeated field name.
 */
const TRANSCRIBE_LANGUAGE: Record<BuddyLanguage, string> = { "zh-TW": "zh-tw", en: "en" };
/** Without a limit, a router that never answers keeps the 夥伴 in 處理中 forever. */
export const TRANSCRIBE_TIMEOUT_MS = 20_000;

export interface RouterTranscriberOptions {
  baseUrl?: string;
  /** Returns the Classroom API Key, or null when there is none. Never log it. */
  apiKey: () => string | null;
  fetch?: typeof globalThis.fetch;
  /** The longest wait for the router. Default TRANSCRIBE_TIMEOUT_MS. */
  timeoutMs?: number;
}

/** 轉錄器: sends the audio and the vocabulary prompt to vans_coding_router. */
export class RouterTranscriber {
  private readonly baseUrl: string;
  private readonly fetch: typeof globalThis.fetch;

  constructor(private readonly options: RouterTranscriberOptions) {
    this.baseUrl = (options.baseUrl ?? ROUTER_BASE_URL).replace(/\/+$/, "");
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  async transcribe(req: TranscribeRequest): Promise<string> {
    const key = this.options.apiKey();
    if (!key) throw new Error(TEXT.noApiKey);
    const form = new FormData();
    form.append("file", new Blob([req.audio], { type: req.mime }), `audio.${extensionFor(req.mime)}`);
    form.append("model", TRANSCRIBE_MODEL);
    form.append("languages[]", TRANSCRIBE_LANGUAGE[req.language]);
    form.append("prompt", req.prompt);
    const limit = this.options.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS;
    const signal = AbortSignal.timeout(limit);
    let res: Response;
    let body: string;
    try {
      res = await this.fetch(`${this.baseUrl}/v1/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal,
      });
      body = await res.text();
    } catch (err) {
      if (signal.aborted) throw new Error(TEXT.routerTimeout(Math.round(limit / 1000)));
      throw err;
    }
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
