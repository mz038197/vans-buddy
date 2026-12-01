import type { TranscribeRequest } from "../core/ports";

export const ROUTER_BASE_URL = "https://ai.vanscoding.com";
/** The router picks the real model from the transcription shelf of the Class Session. */
export const TRANSCRIBE_MODEL = "vcr-auto";

export interface RouterTranscriberOptions {
  baseUrl?: string;
  /** Returns the Classroom API Key, or null when there is none. Never log it. */
  apiKey: () => string | null;
  fetch?: typeof globalThis.fetch;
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
    if (!key) throw new Error("沒有 API Key。請在設定輸入 Classroom API Key，或設定環境變數 VCR_API_KEY。");
    const form = new FormData();
    form.append("file", new Blob([req.audio], { type: req.mime }), `audio.${extensionFor(req.mime)}`);
    form.append("model", TRANSCRIBE_MODEL);
    form.append("language", "zh");
    form.append("prompt", req.prompt);
    const res = await this.fetch(`${this.baseUrl}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`router 回應 ${res.status}：${body.slice(0, 200)}`);
    return String((JSON.parse(body) as { text?: unknown }).text ?? "").trim();
  }
}

function extensionFor(mime: string): string {
  if (mime.includes("wav")) return "wav";
  if (mime.includes("ogg")) return "ogg";
  return "webm";
}
