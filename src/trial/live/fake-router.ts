// A router for the rehearsals and the tests. It keeps the rules of the Live API (see router.ts) on this computer.
// It has no OpenAI: the fake 前台 answers the calls. Its key is made up.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Clock } from "../../core/ports";
import type { Usage } from "./money";
import { VIDEO_RATE } from "./plan";
import { LIVE_MODEL, LiveError, problemOf, type LiveRouter, type StartReply, type StartRequest } from "./router";

export const FAKE_KEY = "fake-key-for-the-rehearsal";
/** The small model writes the sentence down without the name. */
const tidied = (user: string) => JSON.stringify({ task: user.replace(/^.*夥伴[，,]?/s, "").replace(/。$/, "") });
const HEARTBEAT_LIMIT_MS = 45_000;
const SWEEP_MS = 5_000;
/** The time that the fake router needs for its restart. */
const DOWN_MS = 6_000;

interface FakeCall { id: string; from: number; to: number | null; heard: number; rate: number }
interface Answer { status: number; body: object }
const problem = (status: number, code: string, message = "假的錯誤"): Answer => ({ status, body: { error: { message, type: "invalid_request_error", code, param: null } } });

export class FakeRouter {
  readonly calls: FakeCall[] = [];
  /** What is not set up, one after the other. A check or a start takes one. */
  readonly problems: Answer[] = [];
  model = LIVE_MODEL;
  smallCalls = 0;
  /** Minutes that were used before. */
  used = 0;
  month = "2026-12";
  /** It does not look after the calls. */
  forgets = false;
  private down = false;
  constructor(private readonly clock: Clock, private readonly partner: { answer(sdp: string, call: string): Promise<string>; ended(call: string): void }) {}

  static missing = {
    shelf: () => problem(403, "live_disabled"),
    key: () => problem(401, "invalid_api_key"),
    site: () => problem(503, "live_unavailable"),
    spend: () => problem(429, "", "OpenAI 沒有接受這個通話：api_key_spend_limit_exceeded"),
  };

  private end(c: FakeCall): void {
    if (c.to !== null) return;
    c.to = this.clock.now();
    this.partner.ended(c.id);
  }
  /** Runs while a call is open, as the sweep of the router. */
  private sweep = (): void => {
    const open = this.calls.filter((c) => c.to === null);
    if (!this.down && !this.forgets) for (const c of open) if (this.clock.now() - c.heard > HEARTBEAT_LIMIT_MS) this.end(c);
    if (this.calls.some((c) => c.to === null)) this.clock.setTimeout(this.sweep, SWEEP_MS);
  };
  /** The calls stay open, and they get 45 seconds anew. */
  restart(): void {
    this.down = true;
    this.clock.setTimeout(() => {
      this.down = false;
      for (const c of this.calls) c.heard = this.clock.now();
    }, DOWN_MS);
  }

  private usage(): Usage {
    const seconds = (c: FakeCall) => Math.max(15, ((c.to ?? this.clock.now()) - c.from) / 1000);
    return {
      month: this.month,
      actual_seconds: Math.ceil(this.calls.reduce((sum, c) => sum + seconds(c), 0)),
      converted_minutes: Number((this.used + this.calls.reduce((sum, c) => sum + (seconds(c) / 60) * c.rate, 0)).toFixed(2)),
      monthly_limit_minutes: 83,
    };
  }

  async handle(method: string, url: string, key: string, body: string): Promise<Answer> {
    if (this.down) return { status: 502, body: {} };
    if (url === "/health") return { status: 200, body: { status: "ok" } };
    if (key !== FAKE_KEY) return problem(401, "invalid_api_key");
    const ok = (o: object): Answer => ({ status: 200, body: o });
    if (url === "/v1/live/models") return this.problems.shift() ?? ok({ object: "list", data: [{ id: this.model, object: "model" }] });
    if (url === "/v1/models") return ok({ object: "list", data: [{ id: "vcr-auto", object: "model" }] });
    if (url === "/v1/live/usage") return ok(this.usage());
    if (url === "/v1/chat/completions") {
      this.smallCalls++;
      const { messages } = JSON.parse(body) as { messages: { role: string; content: string }[] };
      return ok({ choices: [{ message: { content: tidied(messages.at(-1)!.content) } }] });
    }
    if (method === "POST" && url === "/v1/live/sessions") {
      const missing = this.problems.shift();
      if (missing) return missing;
      const request = JSON.parse(body) as StartRequest & { model: string };
      if (!/m=audio/.test(request.sdp) || Object.keys(request).some((k) => !["model", "sdp", "instructions", "voice", "input"].includes(k))) return problem(400, "invalid_live_request");
      for (const c of this.calls) this.end(c);
      const now = this.clock.now();
      const video = /m=video/.test(request.sdp);
      const call: FakeCall = { id: `live_fake${this.calls.length + 1}`, from: now, to: null, heard: now, rate: video ? VIDEO_RATE : 1 };
      const sdp = await this.partner.answer(request.sdp, call.id);
      this.calls.push(call);
      this.clock.setTimeout(this.sweep, SWEEP_MS);
      return { status: 201, body: { call_id: call.id, model: LIVE_MODEL, sdp, can_send_video: video, heartbeat_interval_seconds: 15, remaining_seconds: 4000 } };
    }
    const [, id, action] = /^\/v1\/live\/sessions\/([^/]+)\/(heartbeat|close)$/.exec(url) ?? [];
    const call = this.calls.find((c) => c.id === id);
    if (!call) return problem(404, "live_call_not_found");
    if (action === "close") {
      this.end(call);
      return ok({ call_id: id, status: "closed" });
    }
    if (call.to !== null) return problem(409, "live_call_ended");
    call.heard = this.clock.now();
    return ok({ call_id: id, can_send_video: call.rate !== 1, heartbeat_interval_seconds: 15, remaining_seconds: 4000 });
  }

  /** For the tests: no network at all. */
  direct(key: () => string | null): LiveRouter {
    const send = async <T>(method: string, url: string, body?: object): Promise<T> => {
      const a = await this.handle(method, url, key() ?? "", JSON.stringify(body ?? {}));
      if (a.status >= 400) throw this.down ? new LiveError("network", "down") : problemOf(a.status, JSON.stringify(a.body));
      return a.body as T;
    };
    return {
      check: async () => {
        const { data } = await send<{ data: { id: string }[] }>("GET", "/v1/live/models");
        return { model: data[0].id, usage: await send<Usage>("GET", "/v1/live/usage") };
      },
      usage: () => send("GET", "/v1/live/usage"),
      start: (model, request) => send<StartReply>("POST", "/v1/live/sessions", { model, ...request }),
      heartbeat: (id) => send("POST", `/v1/live/sessions/${id}/heartbeat`),
      close: async (id) => {
        await send("POST", `/v1/live/sessions/${id}/close`).catch((err: LiveError) => {
          if (err.problem !== "ended") throw err;
        });
      },
      alive: async () => !this.down,
      ask: async (system, user) => (await send<{ choices: { message: { content: string } }[] }>("POST", "/v1/chat/completions", { messages: [{ role: "system", content: system }, { role: "user", content: user }] })).choices[0].message.content,
    };
  }

  /** For the rehearsal: a real server on this computer, so the real client of router.ts runs. */
  async serve(): Promise<{ base: string; close(): void }> {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        void this.handle(req.method ?? "", req.url ?? "", (req.headers.authorization ?? "").replace("Bearer ", ""), body).then(
          (a) => res.writeHead(a.status, { "content-type": "application/json" }).end(JSON.stringify(a.body)),
          (err: Error) => res.writeHead(500).end(err.message),
        );
      });
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return {
      base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      close: () => {
        server.close();
        server.closeAllConnections();
      },
    };
  }
}
