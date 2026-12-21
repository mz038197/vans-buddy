// The Live endpoints of vans_coding_router (its README, 「Live Calls」, and its ADR 0115).
// No error text and no log line here has the key, the SDP or a reply of the router.
import { CallRefused, type CallSetup } from "../core/ports";
import { TEXT } from "../core/text";
import type { Log } from "./log";
import { RouterClient, type RouterOptions } from "./router";

/** The voice that the teacher heard and scored 4 of 5 in the trial (VC-329). */
const VOICE = "bailin";
/** The router can need 35 seconds: 5 to end an old 通話, and 30 for OpenAI. */
const START_TIMEOUT_MS = 45_000;
const TIMEOUT_MS = 10_000;

/** The refusals of the router, by the code in its reply. The status is not enough: 429 has four meanings. */
const REFUSALS: Record<string, string> = {
  invalid_api_key: TEXT.callKeyInvalid,
  wrong_credential_type: TEXT.callKeyInvalid,
  unresolved_api_key_placeholder: TEXT.callKeyInvalid,
  api_key_expired: TEXT.callKeyExpired,
  api_key_not_started: TEXT.callKeyNotStarted,
  live_user_required: TEXT.callKeyNoHolder,
  live_disabled: TEXT.callNoModel,
  model_not_allowed: TEXT.callNoModel,
  live_not_supported: TEXT.callNoModel,
  live_unavailable: TEXT.callNotSetUp,
  upstream_authentication_error: TEXT.callRouterKeyRefused,
  live_user_monthly_limit: TEXT.callUserLimit,
  live_site_monthly_limit: TEXT.callSiteLimit,
  live_rate_limited: TEXT.callTooOften,
  live_call_not_found: TEXT.callLost,
  live_call_ended: TEXT.callLost,
};
/** The 通話 is already over for the router. */
const OVER = ["live_call_not_found", "live_call_ended"];

class Refused extends CallRefused {
  constructor(message: string, readonly code = "") {
    super(message);
  }
}

/** A request fails with CallRefused when the router said no, and with another Error when nobody knows. Each message is for the teacher. */
export class LiveRouter {
  private readonly short: RouterClient;
  private readonly long: RouterClient;

  constructor(
    private readonly options: RouterOptions,
    private readonly log: Log,
  ) {
    this.short = new RouterClient(options, TIMEOUT_MS);
    this.long = new RouterClient(options, START_TIMEOUT_MS);
  }

  /** The first model of the Live list (ADR 0011). */
  async firstModel(): Promise<string> {
    const list = (await this.send(this.short, "GET", "/v1/live/models")) as { data?: { id?: unknown }[] } | null;
    const id = list?.data?.[0]?.id;
    if (typeof id !== "string") throw new Refused(TEXT.callNoModel);
    return id;
  }

  /** Start a 通話. It costs money from here on, also when nobody waits for the answer. `secondsLeft`: until a monthly limit is reached. */
  async start(model: string, sdp: string, { instructions, history = [], opening }: Partial<CallSetup> = {}): Promise<{ callId: string; sdp: string; secondsLeft?: number }> {
    const input: object[] = history.map(({ who, text }) =>
      who === "teacher"
        ? { type: "message", role: "user", content: [{ type: "input_text", text }] }
        : { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
    );
    // OpenAI proposes a developer message for this (VC-337), but the router takes only the roles user and assistant.
    if (opening) input.push({ type: "message", role: "user", content: [{ type: "input_text", text: opening }] });
    const reply = (await this.send(this.long, "POST", "/v1/live/sessions", { model, sdp, voice: VOICE, instructions, ...(input.length && { input }) })) as { call_id?: unknown; sdp?: unknown } | null;
    if (typeof reply?.call_id !== "string") throw new Error(TEXT.callNotOpened);
    return { callId: reply.call_id, sdp: String(reply.sdp), secondsLeft: secondsLeft(reply) };
  }

  /** The 通話 of this month, in 換算分鐘. `limit`: null when this person has none. */
  async usage(): Promise<{ minutes: number; limit: number | null }> {
    const reply = (await this.send(this.short, "GET", "/v1/live/usage")) as { converted_minutes?: unknown; monthly_limit_minutes?: unknown } | null;
    const { converted_minutes: minutes, monthly_limit_minutes: limit } = reply ?? {};
    if (typeof minutes !== "number" || (typeof limit !== "number" && limit !== null)) throw new Error(TEXT.liveUsageUnknown);
    return { minutes, limit };
  }

  /** Resolves with the seconds until a monthly limit is reached, when the router says it. */
  async heartbeat(callId: string): Promise<number | undefined> {
    return secondsLeft(await this.send(this.short, "POST", `/v1/live/sessions/${encodeURIComponent(callId)}/heartbeat`));
  }

  async close(callId: string): Promise<void> {
    try {
      await this.send(this.short, "POST", `/v1/live/sessions/${encodeURIComponent(callId)}/close`);
    } catch (err) {
      if (!(err instanceof Refused && OVER.includes(err.code))) throw err;
    }
  }

  private async send(client: RouterClient, method: "GET" | "POST", path: string, body?: object): Promise<unknown> {
    if (!this.options.apiKey()) throw new Refused(TEXT.noApiKey);
    const name = `live ${path.split("/").at(-1)}`;
    let res: Response;
    let text: string;
    try {
      ({ res, body: text } = await client.request(method, path, body && JSON.stringify(body), body ? { "Content-Type": "application/json" } : {}));
    } catch {
      this.log(`${name}: no answer`);
      throw new Error(TEXT.callNoNetwork);
    }
    const reply = parsed(text);
    if (res.ok) return reply;
    const { code, message } = (reply as { error?: { code?: unknown; message?: unknown } } | null)?.error ?? {};
    // When OpenAI refused, `code` is null, and only the message has the code of OpenAI.
    const openAi = typeof message === "string" ? /OpenAI 沒有接受這個通話：([\w.-]{1,64})/.exec(message)?.[1] : undefined;
    const known = typeof code === "string" && Object.hasOwn(REFUSALS, code) ? code : undefined;
    this.log(`${name}: ${res.status} ${known ?? openAi ?? ""}`.trimEnd());
    if (known) throw new Refused(REFUSALS[known], known);
    if (openAi) throw new Refused(TEXT.callOpenAiRefused(openAi));
    if (res.status === 401) throw new Refused(TEXT.callKeyInvalid);
    throw new Error(TEXT.callRouterError(res.status));
  }
}

function secondsLeft(reply: unknown): number | undefined {
  const seconds = (reply as { remaining_seconds?: unknown } | null)?.remaining_seconds;
  return typeof seconds === "number" ? seconds : undefined;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null; // For example the page of a proxy in front of the router.
  }
}
