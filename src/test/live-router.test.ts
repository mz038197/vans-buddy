// The real `call` port of the 新版 (VC-338): a 通話 through the router. The tests use the 夥伴核心, a fake fetch, a fake
// 通話頁 and the fake clock. No network, no window and no sound. The key, the SDP and the words here are made up.
import { TEXT } from "../core/text";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import type { CallVoice } from "../core/call-voice";
import { CallRefused, type VideoSource, type CallEvent } from "../core/ports";
import { type CallPage, endCallsBeforeQuit, LiveCalls, type PageEvent } from "../main/live-call";
import { makeCallFakes } from "./fake-call";
import { flush } from "./fakes";

const KEY = "k-secret";
const OFFER = "v=0 offer-secret";
const ANSWER = "v=0 answer-secret";
const SESSIONS = "POST /v1/live/sessions";
const CLOSE = "POST /v1/live/sessions/call_1/close";
const HEARTBEAT = "POST /v1/live/sessions/call_1/heartbeat";

type Reply = { status: number; body: unknown } | "network";
const ok = (body: unknown): Reply => ({ status: 200, body });
const refuse = (status: number, code: string | null, message = "router 的說明"): Reply => ({ status, body: { error: { message, type: "x", param: null, code } } });
const started = (id = "call_1"): Reply => ({
  status: 201,
  body: { call_id: id, model: "openai@gpt-live-1.2", sdp: ANSWER, can_send_video: false, heartbeat_interval_seconds: 15, remaining_seconds: 1200 },
});

/** The router. A route without a reply in `replies` gives the normal one. With a list, each request takes the next one. */
class FakeRouter {
  readonly calls: { route: string; key: string | null; body: unknown; signal: AbortSignal | null | undefined }[] = [];
  readonly replies: Record<string, Reply | Reply[] | Promise<Reply>> = {};
  readonly fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const route = `${init.method ?? "GET"} ${new URL(String(url)).pathname}`;
    this.calls.push({ route, key: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null, signal: init.signal });
    const planned = this.replies[route];
    const reply = await (Array.isArray(planned) ? planned.shift()! : (planned ?? this.normal(route)));
    if (reply === "network") throw new TypeError("fetch failed");
    return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status });
  }) as typeof globalThis.fetch;
  private normal(route: string): Reply {
    if (route === "GET /v1/live/models") return ok({ object: "list", data: [{ id: "openai@gpt-live-1.2" }, { id: "openai@other" }] });
    if (route === SESSIONS) return started();
    return ok({ status: "closed" });
  }
  count = (route: string) => this.calls.filter((c) => c.route === route).length;
}

/** The 通話頁. It connects when the test says so. */
class FakePage implements CallPage {
  readonly did: string[] = [];
  readonly sent: unknown[] = [];
  private on: (e: PageEvent) => void = () => {};
  constructor(private readonly opening: Promise<string>, private readonly log: string[]) {}
  open(on: (e: PageEvent) => void): Promise<string> {
    this.on = on;
    return this.opening;
  }
  async answer(sdp: string) {
    this.note(sdp === ANSWER ? "answer" : "wrong answer");
  }
  send(event: { type: string }) {
    this.sent.push(event);
    this.note(event.type);
  }
  hear = (on: boolean) => this.note(`hear ${on}`);
  cameras = async (): Promise<VideoSource[]> => [];
  opensVideo: () => Promise<void> = async () => {};
  sendVideo(screen: string) {
    this.note(`video ${screen}`);
    return this.opensVideo();
  }
  stopVideo = () => this.note("no video");
  silence = () => this.note("silence");
  close = () => this.note("close");
  private note(what: string) {
    this.did.push(what);
    this.log.push(what);
  }
  emit = (e: PageEvent) => this.on(e);
  data = (event: Record<string, unknown> & { type: string }, at = 0) => this.on({ type: "data", event, at });
  connect(at = 0, expires_at = 7_200) {
    this.emit({ type: "connected" });
    this.data({ type: "session.started", session: { id: "s", expires_at } }, at);
  }
}

function world({ key = KEY as string | null, opening = Promise.resolve(OFFER) } = {}) {
  const f = makeCallFakes();
  const router = new FakeRouter();
  const pages: FakePage[] = [];
  const keys = { now: key };
  const voices: { now: CallVoice } = { now: "bailin" };
  opening.catch(() => {}); // a test can give a page that does not open
  const options = {
    baseUrl: "https://router.test",
    apiKey: () => keys.now,
    voice: () => voices.now,
    fetch: router.fetch,
    clock: f.clock,
    log: f.ports.log!,
    newPage: () => {
      const page = new FakePage(opening, []);
      pages.push(page);
      return page;
    },
  };
  const calls = new LiveCalls(options);
  const buddy = createBuddy(true, { ...f.ports, call: calls });
  /** Let time go by in steps, so that the promises between two timers can run. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 500) {
      await flush();
      f.clock.advance(Math.min(500, left));
    }
    await flush();
  };
  const connect = async () => {
    buddy.click();
    await flush();
    pages.at(-1)!.connect();
    await flush();
  };
  return { ...f, router, pages, keys, voices, calls, buddy, pass, connect };
}

// ---- 接通和掛斷 ----

test("按一下接通，再按一下掛斷：用清單的第一個模型、夥伴的 key；結束時呼叫 router 的 close 一次", async () => {
  const w = world();
  w.buddy.click();
  await flush();
  assert.equal(w.view.state, "connecting");
  assert.deepEqual(w.router.calls.map((c) => c.route), ["GET /v1/live/models", SESSIONS]);
  assert.deepEqual([...new Set(w.router.calls.map((c) => c.key))], [`Bearer ${KEY}`]);
  const { instructions, ...body } = w.router.calls[1].body as Record<string, unknown>;
  assert.deepEqual(body, { model: "openai@gpt-live-1.2", sdp: OFFER, voice: "bailin" });
  assert.match(String(instructions), /夥伴/);
  assert.deepEqual(w.pages[0].did, ["answer"]);

  // The network is open, but the session has not started: nobody hears the teacher yet.
  w.pages[0].emit({ type: "connected" });
  assert.equal(w.view.state, "connecting");
  w.pages[0].data({ type: "session.started", session: { id: "s", expires_at: 7200 } });
  assert.equal(w.view.state, "in-call");

  w.buddy.click();
  await w.pass(1000);
  assert.equal(w.view.state, "idle");
  assert.equal(w.router.count(CLOSE), 1);
  assert.deepEqual(w.pages[0].did, ["answer", "silence", "close"]); // no session.close to OpenAI
});

test("換了聲音：正在講的通話不變，下一通用新的聲音，不用重新開啟夥伴", async () => {
  const w = world();
  const sent = () => w.router.calls.filter((c) => c.route === SESSIONS).map((c) => (c.body as { voice: string }).voice);
  await w.connect();
  for (const voice of ["tanyang", "marin"] as const) {
    const before = { requests: w.router.calls.length, events: w.pages.at(-1)!.sent.length };
    w.voices.now = voice;
    await flush();
    assert.deepEqual({ requests: w.router.calls.length, events: w.pages.at(-1)!.sent.length }, before);
    assert.equal(w.view.state, "in-call");
    w.buddy.click();
    await w.pass(1000);
    await w.connect();
  }
  assert.deepEqual(sent(), ["bailin", "tanyang", "marin"]);
});

test("老師一直點：同一個通話只結束一次，晚到的中斷也不會再結束一次", async () => {
  const w = world();
  await w.connect();
  w.pages[0].data({ type: "session.closed", reason: "client_requested" });
  w.pages[0].emit({ type: "lost" });
  await w.pass(1000);
  assert.equal(w.view.state, "error");
  assert.equal(w.view.bubble, "通話中斷了。要繼續時，請再按一下。");
  assert.equal(w.router.count(CLOSE), 1);
});

test("通話中連線斷掉：夥伴照樣呼叫 router 的 close", async () => {
  const w = world();
  await w.connect();
  w.pages[0].emit({ type: "lost" });
  await w.pass(1000);
  assert.equal(w.view.bubble, "通話中斷了。要繼續時，請再按一下。");
  assert.equal(w.router.count(CLOSE), 1);
  assert.equal(w.pages[0].did.at(-1), "close");
});

test("老師說「掛斷」：也呼叫 router 的 close 一次", async () => {
  const spoken = world();
  await spoken.connect();
  spoken.pages[0].data({ type: "session.input_transcript.delta", delta: "掛斷", start_ms: 500, end_ms: 900 });
  await spoken.pass(5000);
  assert.equal(spoken.view.state, "idle");
  assert.equal(spoken.router.count(CLOSE), 1);
});

test("老師在通話中換了 key：這個通話用原來的 key 結束", async () => {
  const w = world();
  await w.connect();
  w.keys.now = "k-other";
  w.buddy.click();
  await w.pass(1000);
  assert.equal(w.router.calls.at(-1)!.route, CLOSE);
  assert.equal(w.router.calls.at(-1)!.key, `Bearer ${KEY}`);
});

// ---- 視訊 (VC-765) ----

const SCREEN = { id: "22", name: "螢幕 2", place: "左上角 (1920, 0)，1920×1080" };

test("視訊：選了螢幕才請通話頁送；開始和停止都安靜地告訴前台，不用新的通話", async () => {
  const w = world();
  await w.connect();
  assert.deepEqual(w.pages[0].did, ["answer"]);
  w.buddy.video!.send(SCREEN);
  await flush();
  w.buddy.video!.stop();
  assert.deepEqual(w.pages[0].did, ["answer", "video 22", "session.instructions.append", "no video", "session.instructions.append"]);
  const [on, off] = w.pages[0].sent as { type: string; event_id: string; delegation_id: unknown; content: string }[];
  assert.notEqual(on.event_id, off.event_id);
  for (const one of [on, off]) {
    assert.equal(one.delegation_id, null);
    assert.match(one.content, /不要說出這個改變/);
    assert.doesNotMatch(one.content, /Say this/);
    assert.ok(one.content.length < 400);
  }
  assert.match(on.content, /螢幕 2/);
  assert.match(off.content, /看不到/);
  assert.equal(w.router.count(SESSIONS), 1);
});

test("視訊：螢幕有變動時停止並說原因；掛斷時先停視訊，再結束通話", async () => {
  const w = world();
  await w.connect();
  w.buddy.video!.send(SCREEN);
  await flush();
  w.pages[0].emit({ type: "videoLost", source: "22", problem: TEXT.videoLost });
  assert.match(w.view.bubble!, /螢幕有變動，所以視訊停了/);
  assert.equal(w.view.state, "in-call");
  assert.ok(w.pages[0].did.includes("no video"));
  w.buddy.video!.send(SCREEN);
  await flush();
  w.buddy.click();
  await w.pass(1000);
  assert.deepEqual(w.pages[0].did.slice(-3), ["no video", "silence", "close"]);
  assert.deepEqual(w.videoShown, ["螢幕 2", null, "螢幕 2", null]);
});

test("視訊：OpenAI 不接受，或螢幕打不開時，通話頁的原因給老師看，通話繼續", async () => {
  const w = world();
  await w.connect();
  w.pages[0].opensVideo = () => Promise.reject(new Error("OpenAI 沒有接受視訊"));
  w.buddy.video!.send(SCREEN);
  await flush();
  assert.match(w.view.bubble!, /OpenAI 沒有接受視訊/);
  assert.equal(w.view.state, "in-call");
  assert.deepEqual(w.pages[0].sent, []);
});

// ---- close 失敗 ----

test("close 失敗 3 次後，才請 OpenAI 結束，然後關掉通話頁", async () => {
  const w = world();
  w.router.replies[CLOSE] = ["network", { status: 500, body: "oops" }, "network"];
  await w.connect();
  w.buddy.click();
  await w.pass(2500);
  assert.equal(w.router.count(CLOSE), 2);
  assert.deepEqual(w.pages[0].sent, []);
  await w.pass(1000);
  assert.equal(w.router.count(CLOSE), 3);
  assert.deepEqual(w.pages[0].sent, [{ type: "session.close" }]);
  await w.pass(5000);
  assert.deepEqual(w.pages[0].did.slice(-3), ["silence", "session.close", "close"]);
  assert.equal(w.router.count(CLOSE), 3);
});

test("close 第 2 次成功，或 router 說通話已經結束：不用再請 OpenAI 結束", async () => {
  for (const replies of [["network" as const, ok({})], [refuse(409, "live_call_ended")], [refuse(404, "live_call_not_found")]]) {
    const w = world();
    const tries = replies.length;
    w.router.replies[CLOSE] = [...replies];
    await w.connect();
    w.buddy.click();
    await w.pass(10_000);
    assert.equal(w.router.count(CLOSE), tries);
    assert.deepEqual(w.pages[0].sent, []);
    assert.equal(w.pages[0].did.at(-1), "close");
  }
});

// ---- 不能開始的原因 ----

test("通話不能開始時，每一種原因有自己的白話說明", async () => {
  const cases: [string, Reply, string][] = [
    [SESSIONS, refuse(401, "invalid_api_key"), "API Key 無效，請在設定輸入正確的。"],
    ["GET /v1/live/models", refuse(401, "invalid_api_key"), "API Key 無效，請在設定輸入正確的。"],
    [SESSIONS, refuse(401, "api_key_expired"), "這個 API Key 過期了，請在設定輸入新的。"],
    ["GET /v1/live/models", ok({ object: "list", data: [] }), "這個 API Key 沒有勾選即時對話（Live）的模型，不能通話。請到 router 勾選。"],
    [SESSIONS, refuse(403, "live_disabled"), "這個 API Key 沒有勾選即時對話（Live）的模型，不能通話。請到 router 勾選。"],
    [SESSIONS, refuse(503, "live_unavailable"), "router 的通話功能還沒設定好，現在不能通話。"],
    [SESSIONS, refuse(429, "live_user_monthly_limit"), "你這個月的通話分鐘數用完了，下個月才能再通話。"],
    [SESSIONS, refuse(429, "live_site_monthly_limit"), "全站這個月的通話分鐘數用完了，下個月才能再通話。"],
    [SESSIONS, refuse(429, "live_rate_limited"), "請等一下再按"],
    ["GET /v1/live/models", "network", "連不到 router，請檢查網路。"],
    [SESSIONS, "network", "連不到 router，請檢查網路。"],
    // A refusal of OpenAI has no code, also with the status 429.
    [SESSIONS, refuse(429, null, "OpenAI 沒有接受這個通話：insufficient_quota，欄位 x"), "OpenAI 沒有接受這個通話（insufficient_quota）。"],
    [SESSIONS, { status: 502, body: "<html>Bad gateway</html>" }, "router 出錯（502），請再按一下試試。"],
  ];
  for (const [route, reply, text] of cases) {
    const w = world();
    w.router.replies[route] = reply;
    w.buddy.click();
    await w.pass(500);
    assert.equal(w.view.state, "error", text);
    assert.equal(w.view.bubble, text);
    assert.equal(w.pages[0].did.at(-1), "close", text);
    assert.equal(w.router.count(CLOSE), 0, text); // nothing started
  }
});

test("沒有 key 時說沒有 key，不問 router；麥克風打不開時也說原因，不開始通話", async () => {
  const none = world({ key: null });
  none.buddy.click();
  await none.pass(500);
  assert.match(none.view.bubble!, /^沒有 API Key。/);
  assert.equal(none.router.calls.length, 0);
  const deaf = world({ opening: Promise.reject(new Error("麥克風打不開，不能通話。請檢查麥克風。")) });
  deaf.buddy.click();
  await deaf.pass(500);
  assert.equal(deaf.view.bubble, "麥克風打不開，不能通話。請檢查麥克風。");
  assert.equal(deaf.router.count(SESSIONS), 0);
});

// ---- 10 秒和取消 ----

test("按下後 10 秒沒有接通就停止並說原因；已經建立的通話照樣結束", async () => {
  const w = world();
  w.buddy.click();
  await w.pass(9500);
  assert.equal(w.view.state, "connecting");
  await w.pass(500);
  assert.equal(w.view.state, "error");
  assert.equal(w.view.bubble, "10 秒內沒有接通，已經停止。請檢查網路，再按一下試試。");
  assert.equal(w.router.count(CLOSE), 1);
});

test("接通以後，10 秒的限制不再有效", async () => {
  const w = world();
  await w.connect();
  await w.pass(15_000);
  assert.equal(w.view.state, "in-call");
  assert.equal(w.router.count(CLOSE), 0);
});

/** A router that answers the start only when the test says so. */
function slowStart(w: ReturnType<typeof world>) {
  let answer!: (reply: Reply) => void;
  w.router.replies[SESSIONS] = new Promise<Reply>((done) => (answer = done));
  return (reply: Reply) => answer(reply);
}

test("router 35 秒才回答：夥伴 10 秒就停，但是留著要求；晚到的通話馬上結束", async (t) => {
  const limits = t.mock.method(AbortSignal, "timeout");
  const w = world();
  const answer = slowStart(w);
  w.buddy.click();
  await w.pass(35_000);
  assert.equal(w.view.state, "idle"); // the reason was there for 8 seconds
  // The request runs on the real clock, so look at its time limit. The second request is the start.
  assert.equal(w.router.calls[1].route, SESSIONS);
  assert.ok(Number(limits.mock.calls[1].arguments[0]) > 35_000);
  assert.equal(w.router.calls[1].signal, limits.mock.calls[1].result);
  assert.equal(w.router.count(CLOSE), 0);
  answer(started());
  await w.pass(500);
  assert.equal(w.router.count(CLOSE), 1);
  assert.equal(w.pages[0].did.includes("answer"), false); // it never connects
  assert.equal(w.pages[0].did.at(-1), "close");
});

test("接通以前取消：晚到的通話結束，而且不影響老師已經開始的新通話", async () => {
  const w = world();
  const answer = slowStart(w);
  w.buddy.click();
  await w.pass(1000);
  w.buddy.click();
  assert.equal(w.view.state, "idle");
  assert.deepEqual(w.pages[0].did, ["silence"]); // the microphone closes at once
  w.router.replies[SESSIONS] = started("call_2");
  await w.connect();
  answer(started("call_1"));
  await w.pass(500);
  assert.equal(w.router.count(CLOSE), 1);
  assert.equal(w.router.count("POST /v1/live/sessions/call_2/close"), 0);
  assert.equal(w.view.state, "in-call");
});

test("送出要求以前就取消：router 沒有收到開始", async () => {
  const w = world({ opening: new Promise(() => {}) });
  w.buddy.click();
  await w.pass(500);
  w.buddy.click();
  await w.pass(500);
  assert.deepEqual(w.router.calls.map((c) => c.route), ["GET /v1/live/models"]);
  assert.deepEqual(w.pages[0].did, ["silence", "close"]);
});

// ---- 結束夥伴 ----

/** The Electron app: quit() asks `before-quit`, and stops when a listener prevents it. */
function fakeApp(log: string[]) {
  let listener: (e: { preventDefault(): void }) => void = () => {};
  return {
    on: (_event: string, fn: typeof listener) => void (listener = fn),
    quit() {
      let stopped = false;
      listener({ preventDefault: () => (stopped = true) });
      log.push(stopped ? "quit waits" : "quit");
    },
  };
}

test("結束夥伴：先結束進行中的通話，再關閉程式；沒有通話時馬上關閉", async () => {
  const w = world();
  const log: string[] = [];
  const app = fakeApp(log);
  endCallsBeforeQuit(app, w.calls);
  await w.connect();
  app.quit();
  assert.equal(w.view.state, "idle");
  assert.deepEqual(log, ["quit waits"]);
  await w.pass(1000);
  assert.deepEqual(log, ["quit waits", "quit"]);
  assert.equal(w.router.count(CLOSE), 1);

  const rest = world();
  const now: string[] = [];
  const other = fakeApp(now);
  endCallsBeforeQuit(other, rest.calls);
  other.quit();
  assert.deepEqual(now, ["quit"]);
});

test("結束夥伴時，取消了但是還沒有回答的通話也要先結束；這時按一下不會開始新的", async () => {
  const w = world();
  const answer = slowStart(w);
  const log: string[] = [];
  const app = fakeApp(log);
  endCallsBeforeQuit(app, w.calls);
  w.buddy.click();
  await w.pass(1000);
  w.buddy.click();
  app.quit();
  w.buddy.click();
  await w.pass(20_000);
  assert.equal(w.view.state, "idle");
  assert.deepEqual(log, ["quit waits"]);
  assert.equal(w.router.count(SESSIONS), 1);
  answer(started());
  await w.pass(1000);
  assert.equal(w.router.count(CLOSE), 1);
  assert.deepEqual(log, ["quit waits", "quit"]);
});

// ---- 事件、聽寫和回報 ----

/** A 通話 without the 夥伴核心, with the events that it gives. */
async function bareCall() {
  const w = world();
  const events: CallEvent[] = [];
  const call = w.calls.start((e) => events.push(e));
  await flush();
  return { ...w, call, events, page: w.pages[0] };
}

test("OpenAI 的事件照它的時間變成通話的事件；看不懂的事件不影響通話", async () => {
  const { page, events } = await bareCall();
  page.connect(1000, 7_200);
  page.data({ type: "session.input_transcript.delta", delta: " 開燈", start_ms: 400, end_ms: 900 }, 2900);
  page.data({ type: "session.delegation.created", offset_ms: 950, delegation: { id: "d1", target: "client" } }, 2000);
  page.data({ type: "session.output_transcript.delta", delta: "好。", start_ms: 1200, end_ms: 1500 }, 2200);
  page.emit({ type: "sound", who: "front", on: true, at: 2250 });
  page.data({ type: "session.input_transcript.delta" });
  page.data({ type: "session.delegation.created" });
  page.data({ type: "error", error: { code: "x" } });
  page.emit({ type: "connected" });
  assert.deepEqual(events, [
    { type: "connected", expiresAt: 7_200_000 },
    { type: "words", who: "teacher", text: " 開燈", startMs: 400, endMs: 900 },
    { type: "delegation", id: "d1", atMs: 950 },
    { type: "words", who: "front", text: "好。", startMs: 1200, endMs: 1500 },
    { type: "sound", who: "front", on: true, atMs: 1250 },
  ]);
});

test("讓前台說話、不再說話，和聽寫時關掉送出去的聲音", async () => {
  const { page, call } = await bareCall();
  page.connect();
  call.say("燈開了", "d1");
  call.say("", "d2");
  assert.deepEqual(page.sent, [
    { type: "session.commentary.append", event_id: "say-1", delegation_id: "d1", content: "燈開了" },
    { type: "session.thinking.append", event_id: "say-2", delegation_id: "d2", content: "" },
  ]);
  // Without a 派工: the id must be there, as null. A long text is cut, so that OpenAI takes it.
  call.say("有一件事等你回答");
  call.say("");
  call.say("字".repeat(401), "d3");
  assert.deepEqual(page.sent.slice(2), [
    { type: "session.instructions.append", event_id: "say-3", delegation_id: null, content: "Say this to the teacher now, in your own words: 有一件事等你回答" },
    { type: "session.commentary.append", event_id: "say-4", delegation_id: "d3", content: `${"字".repeat(400)}…` },
  ]);
  call.setHearing(false);
  call.setHearing(true);
  assert.deepEqual(page.did.slice(-2), ["hear false", "hear true"]);
});

test("回報：router 明白拒絕，和不知道結果，是兩種不同的錯誤", async () => {
  const { router, call } = await bareCall();
  await call.report();
  assert.equal(router.count(HEARTBEAT), 1);
  for (const [status, code] of [[409, "live_call_ended"], [404, "live_call_not_found"], [403, "live_disabled"], [401, "api_key_expired"], [429, "live_user_monthly_limit"]] as const) {
    router.replies[HEARTBEAT] = refuse(status, code);
    await assert.rejects(call.report(), CallRefused, code);
  }
  for (const reply of ["network", { status: 502, body: "<html>" }, { status: 500, body: {} }] as Reply[]) {
    router.replies[HEARTBEAT] = reply;
    await assert.rejects(call.report(), (err) => !(err instanceof CallRefused));
  }
});

// ---- log ----

test("log 沒有 key、SDP、通話編號或說過的話，也沒有 router 和 OpenAI 的原文", async () => {
  const w = world();
  w.router.replies[CLOSE] = [refuse(500, "odd-secret", "message-secret"), "network", "network"];
  await w.connect();
  w.pages[0].data({ type: "session.input_transcript.delta", delta: "words-secret", start_ms: 0, end_ms: 1 });
  w.pages[0].data({ type: "error", error: { code: "x", message: "error-secret" } });
  w.buddy.click();
  await w.pass(10_000);
  w.router.replies[SESSIONS] = refuse(429, "live_rate_limited", "message-secret");
  w.buddy.click();
  await w.pass(1000);
  const log = w.logLines.join("\n");
  assert.match(log, /live connected \d+ms/);
  assert.match(log, /live sessions: 429 live_rate_limited/);
  assert.doesNotMatch(log, /secret|call_1|Bearer|v=0/);
});

test("從選單開鏡頭，拔除時仍可通話，隱私模式停止後不會自動重開", async () => {
  const w = world();
  await w.connect();
  const page = w.pages[0];
  const camera = { id: "camera:a", name: "鏡頭：前方", place: "" };
  page.cameras = async () => [camera];
  const video = w.buddy.video!;
  const [source] = await video.cameras();
  video.send(source);
  await flush();
  page.emit({ type: "videoLost", source: camera.id, problem: TEXT.cameraLost });
  assert.match(w.view.bubble!, /鏡頭已中斷/);
  assert.equal(w.view.state, "in-call");
  video.send(source);
  await flush();
  w.buddy.settingsChanged({ privacyMode: true });
  assert.deepEqual(await video.cameras(), []);
  w.buddy.settingsChanged({ privacyMode: false });
  assert.equal(video.chosen, null);
  assert.deepEqual(w.videoShown, [camera.name, null, camera.name, null]);
  assert.equal(w.router.count(SESSIONS), 1);
});
