// The Live API of vans_coding_router (origin/master 4af8dc0: README 「Live Calls」, live_use_case.py, live_router.py).
// The key is only in memory. No error text here has the key or the words of a conversation.
import { RouterClient, ROUTER_AUTO_MODEL, ROUTER_BASE_URL } from "../../main/router";
import type { Usage } from "./money";

export const LIVE_MODEL = "openai@gpt-live-1.2";

/** Why a call cannot start, or why it ended. Each setting that is missing has its own screen. */
export type LiveProblem =
  | "key" // The router does not know the key.
  | "key-time" // The class of the key has not begun, or it is over.
  | "holder" // The key belongs to nobody.
  | "shelf" // The class has no Live model.
  | "model" // It has a Live model, but not gpt-live-1.2.
  | "chat" // The class has no model for text, so nothing can read the 派工.
  | "limit-user" // No monthly limit for each person.
  | "openai-or-site" // The OpenAI key or the limit of the site is not set. The router does not say which one.
  | "openai-key" // OpenAI refused the key of the router.
  | "openai-spend" // The hard limit at OpenAI is used, or there is no credit.
  | "used-user"
  | "used-site"
  | "busy"
  | "ended"
  | "network"
  | "other";

export class LiveError extends Error {
  /** `detail`: the status and the code of the router, for the result file. */
  constructor(readonly problem: LiveProblem, readonly detail: string) {
    super(`${problem}: ${detail}`);
  }
}

export interface StartRequest {
  sdp: string;
  instructions: string;
  voice: string;
  input: { type: "message"; role: "user" | "assistant"; content: { type: "input_text" | "output_text"; text: string }[] }[];
}
export interface StartReply { call_id: string; model: string; sdp: string; can_send_video: boolean; heartbeat_interval_seconds: number; remaining_seconds: number }

/** What the trials use of the router. */
export interface LiveRouter {
  /** Free. Finds each missing setting that can be seen without a call. Returns the model to ask for and the usage. */
  check(): Promise<{ model: string; usage: Usage }>;
  usage(): Promise<Usage>;
  /** This one costs money. It sends one request and never tries again. */
  start(model: string, request: StartRequest): Promise<StartReply>;
  heartbeat(callId: string): Promise<{ remaining_seconds: number }>;
  close(callId: string): Promise<void>;
  /** Is the router there? It needs no key. */
  alive(): Promise<boolean>;
  /** One request to the small model. */
  ask(system: string, user: string): Promise<string>;
}

/** The codes of the router, from src/domain/errors.py. */
const CODES: Record<string, LiveProblem> = {
  invalid_api_key: "key",
  wrong_credential_type: "key",
  api_key_expired: "key-time",
  api_key_not_started: "key-time",
  live_disabled: "shelf",
  live_user_required: "holder",
  live_not_supported: "model",
  live_unavailable: "openai-or-site",
  live_rate_limited: "busy",
  live_user_monthly_limit: "used-user",
  live_site_monthly_limit: "used-site",
  live_call_ended: "ended",
  live_call_not_found: "ended",
  // OpenAI said 401 or 403 to the router. The router turns both into this code.
  upstream_authentication_error: "openai-key",
};

export function problemOf(status: number, body: string): LiveError {
  let error: { code?: unknown; message?: unknown } = {};
  try {
    error = (JSON.parse(body) as { error?: typeof error }).error ?? {};
  } catch {
    // Not JSON, for example a page of the proxy in front of the router.
  }
  const code = typeof error.code === "string" ? error.code : "";
  // For other refusals of OpenAI, the router puts the code of OpenAI only in the message: 「OpenAI 沒有接受這個通話：<code>」.
  const openai = typeof error.message === "string" ? (/OpenAI 沒有接受這個通話：([\w.]+)/.exec(error.message)?.[1] ?? "") : "";
  const problem = CODES[code] ?? (/spend_limit_exceeded|usage_limit_exceeded|credit_balance_exhausted|insufficient_quota/.test(openai) ? "openai-spend" : status === 401 ? "key" : "other");
  return new LiveError(problem, [status, code, openai].filter(Boolean).join(" "));
}

const START_TIMEOUT_MS = 40_000;
const SHORT_TIMEOUT_MS = 10_000;

export class HttpLiveRouter implements LiveRouter {
  private readonly chat: RouterClient;
  constructor(private readonly key: () => string | null, private readonly base = ROUTER_BASE_URL) {
    this.chat = new RouterClient({ apiKey: key, baseUrl: base }, 8_000);
  }

  private async send<T>(method: "GET" | "POST", url: string, body?: object, timeoutMs = SHORT_TIMEOUT_MS): Promise<T> {
    let res: Response;
    let text: string;
    try {
      res = await fetch(`${this.base}${url}`, {
        method,
        headers: { Authorization: `Bearer ${this.key() ?? ""}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (err) {
      // Only the name: a lower error can repeat the request.
      throw new LiveError("network", (err as Error).name);
    }
    if (!res.ok) throw problemOf(res.status, text);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new LiveError("other", `${res.status} not JSON`);
    }
  }

  async check() {
    const list = async (url: string) => (await this.send<{ data?: { id: string }[] }>("GET", url)).data?.map((m) => m.id) ?? [];
    const live = await list("/v1/live/models");
    if (!live.length) throw new LiveError("shelf", "the list is empty");
    // With 「自動」 a class shows only vcr-auto, also when nothing is on the shelf. Then the start says what is wrong, and a
    // refused start is free. The reply of a good start says which model it is.
    const model = live.includes(LIVE_MODEL) ? LIVE_MODEL : live.includes(ROUTER_AUTO_MODEL) ? ROUTER_AUTO_MODEL : null;
    if (!model) throw new LiveError("model", live.join(", "));
    const chat = await list("/v1/models").catch((err: LiveError) => {
      if (err.problem === "network") throw err;
      return [];
    });
    if (!chat.length) throw new LiveError("chat", "the list is empty");
    const usage = await this.usage();
    if (usage.monthly_limit_minutes === null) throw new LiveError("limit-user", "no limit");
    return { model, usage };
  }

  usage = () => this.send<Usage>("GET", "/v1/live/usage");
  start = (model: string, request: StartRequest) => this.send<StartReply>("POST", "/v1/live/sessions", { model, ...request }, START_TIMEOUT_MS);
  heartbeat = (callId: string) => this.send<{ remaining_seconds: number }>("POST", `/v1/live/sessions/${encodeURIComponent(callId)}/heartbeat`);
  close = async (callId: string) => {
    try {
      await this.send("POST", `/v1/live/sessions/${encodeURIComponent(callId)}/close`);
    } catch (err) {
      if ((err as LiveError).problem !== "ended") throw err;
    }
  };
  alive = async () => {
    try {
      return (await fetch(`${this.base}/health`, { signal: AbortSignal.timeout(2_000) })).ok;
    } catch {
      return false;
    }
  };
  ask = (system: string, user: string) => this.chat.chat(system, user, "the small model did not answer with JSON");
}
