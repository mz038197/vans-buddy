// The shared request code for vans_coding_router. The 轉錄器 (transcriber.ts), the 聽寫 translation (translator.ts),
// the answer judge (answer-judge.ts), the 派工 reader (dispatch-reader.ts) and the step judge (step-judge.ts) use it.
import { TEXT } from "../core/text";

export const ROUTER_BASE_URL = "https://ai.vanscoding.com";
/** The router's automatic model. The router picks the real model from the teacher's rack. */
export const ROUTER_AUTO_MODEL = "vcr-auto";

export interface RouterOptions {
  baseUrl?: string;
  /** Returns the Classroom API Key, or null when there is none. Never log it. */
  apiKey: () => string | null;
  fetch?: typeof globalThis.fetch;
  /** The longest wait for the router. Each caller has its own default. */
  timeoutMs?: number;
}

/** A request to the router with the Classroom API Key and a time limit. */
export class RouterClient {
  private readonly baseUrl: string;
  private readonly fetch: typeof globalThis.fetch;

  constructor(
    private readonly options: RouterOptions,
    private readonly defaultTimeoutMs: number,
  ) {
    this.baseUrl = (options.baseUrl ?? ROUTER_BASE_URL).replace(/\/+$/, "");
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  /**
   * Sends `body` to `path` and returns the reply with its text.
   * Fails with TEXT.noApiKey before the request when there is no key.
   * Fails with TEXT.routerTimeout when the router does not answer in time.
   */
  post(path: string, body: RequestInit["body"], headers: Record<string, string> = {}): Promise<{ res: Response; body: string }> {
    return this.request("POST", path, body, headers);
  }

  /** Like post(), for any method. */
  async request(method: "GET" | "POST", path: string, body?: RequestInit["body"], headers: Record<string, string> = {}): Promise<{ res: Response; body: string }> {
    const key = this.options.apiKey();
    if (!key) throw new Error(TEXT.noApiKey);
    const limit = this.options.timeoutMs ?? this.defaultTimeoutMs;
    const signal = AbortSignal.timeout(limit);
    try {
      const res = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { ...headers, Authorization: `Bearer ${key}` },
        body,
        signal,
      });
      return { res, body: await res.text() };
    } catch (err) {
      if (signal.aborted) throw new Error(TEXT.routerTimeout(Math.round(limit / 1000)));
      throw err;
    }
  }

  /**
   * Sends one system message and one user message to the chat endpoint with the automatic model.
   * Returns the trimmed text of the reply, or "" when the reply has no text.
   * An error text never quotes the reply: the reply can repeat the teacher's words, and buddy.log never gets them.
   */
  async chat(system: string, user: string, notJson: string): Promise<string> {
    const body = JSON.stringify({
      model: ROUTER_AUTO_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    });
    const { res, body: replyText } = await this.post("/v1/chat/completions", body, { "Content-Type": "application/json" });
    if (!res.ok) throw new Error(TEXT.routerStatus(res.status, ""));
    let reply: { choices?: { message?: { content?: unknown } }[] };
    try {
      reply = JSON.parse(replyText);
    } catch {
      throw new Error(notJson); // The parse error quotes the body.
    }
    const content = reply.choices?.[0]?.message?.content;
    return typeof content === "string" ? content.trim() : "";
  }
}
