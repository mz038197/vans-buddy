// 新版（通話）: a 通話 that nobody uses, or that broke, ends by itself and says why (VC-339). In a 假通話 with the fake clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import type { Clock } from "../core/ports";
import { type CallPage, LiveCalls, type PageEvent } from "../main/live-call";
import { monthlyUsageText } from "../main/live-usage";
import { makeCallFakes } from "./fake-call";
import { type FakeClock, flush } from "./fakes";

/** Let time go by in steps, so that the answer to a report can come between two timers. */
const stepper = (clock: FakeClock) => async (ms: number) => {
  for (let left = ms; left > 0; left -= 500) {
    clock.advance(Math.min(500, left));
    await flush();
  }
};

/**
 * A 通話 that is connected now. The 前台 speaks all the time, so the 20 秒 rule does not end it.
 * `expiresAfterMs`: from now to the end that OpenAI gives.
 */
async function inCall({ expiresAfterMs }: { expiresAfterMs?: number } = {}) {
  const f = makeCallFakes({ call: { connectMs: null } });
  let asleepMs = 0;
  /** The computer sleeps: the time goes on, but no timer runs. */
  const sleep = (ms: number) => void (asleepMs += ms);
  const now = () => f.clock.now() + asleepMs;
  const clock: Clock = { now, setTimeout: (fn, ms) => f.clock.setTimeout(fn, ms), clearTimeout: (timer) => f.clock.clearTimeout(timer) };
  const buddy = createBuddy(true, { ...f.ports, clock });
  const pass = stepper(f.clock);
  buddy.click();
  await pass(1700);
  const call = f.calls.started[0];
  call.emit({ type: "connected", ...(expiresAfterMs !== undefined && { expiresAt: now() + expiresAfterMs }) });
  call.emit({ type: "sound", who: "front", on: true });
  return { ...f, buddy, call, pass, sleep };
}

// ---- 每 15 秒回報 ----

test("接通後每 15 秒回報一次；通話結束或斷線後就不再回報", async () => {
  for (const end of ["click", "lost"]) {
    const { buddy, call, pass } = await inCall();
    await pass(14_500);
    assert.equal(call.reports, 0);
    await pass(500);
    assert.equal(call.reports, 1);
    await pass(600_000);
    assert.equal(call.reports, 41);
    end === "click" ? buddy.click() : call.emit({ type: "ended", problem: "通話中斷了。" });
    await pass(60_000);
    assert.equal(call.reports, 41, end);
    assert.equal(call.endCalls, 1, end);
  }
});

// ---- 回報失敗 ----

const NOT_REPORTED = "已經 45 秒沒辦法確認連線，所以結束通話了。請檢查網路，再按一下。";

test("回報失敗不到 45 秒又成功時，通話繼續；下一次失敗重新算 45 秒", async () => {
  const { view, call, pass } = await inCall();
  await pass(15_000); // the last good report
  for (let i = 0; i < 3; i++) {
    call.failReport = "no network";
    await pass(29_500); // one report fails
    call.failReport = null;
    await pass(500);
    assert.equal(view.state, "in-call");
    assert.equal(call.endCalls, 0);
  }
});

test("連續 45 秒沒有回報成功，通話就結束一次，並說明原因；大腦照樣可以用", async () => {
  const { view, call, calls, buddy, pass } = await inCall();
  await pass(30_000); // the last good report
  call.failReport = "no network";
  await pass(44_500);
  assert.equal(view.state, "in-call");
  await pass(500);
  assert.equal(view.state, "error");
  assert.equal(view.bubble, NOT_REPORTED);
  await pass(60_000);
  assert.equal(call.endCalls, 1);
  assert.equal(view.state, "idle");
  // The next 通話 is not touched by the old one.
  buddy.click();
  calls.started[1].emit({ type: "connected" });
  await pass(15_000);
  assert.equal(view.state, "in-call");
  assert.equal(calls.started[1].endCalls, 0);
});

test("回報一直等不到答案時，答案一來就看有沒有超過 45 秒", async () => {
  const { view, call, pass } = await inCall();
  let fail!: (err: Error) => void;
  call.report = () => new Promise((_done, no) => (fail = no));
  await pass(50_000);
  assert.equal(view.state, "in-call");
  fail(new Error("no answer"));
  await flush();
  assert.equal(view.bubble, NOT_REPORTED);
  assert.equal(call.endCalls, 1);
});

test("回報的答案晚到時，45 秒照樣從送出上一次成功的回報算", async () => {
  const { view, call, clock, pass } = await inCall();
  const answerAfter = (ms: number, err?: Error) => () =>
    new Promise<void>((done, no) => void clock.setTimeout(() => (err ? no(err) : done()), ms));
  call.report = answerAfter(1000);
  await pass(15_000); // the last good report
  call.report = answerAfter(1000, new Error("no network"));
  await pass(44_500);
  assert.equal(view.state, "in-call");
  await pass(500);
  assert.equal(view.bubble, NOT_REPORTED);
});

// ---- router 的拒絕（真的 LiveCalls，假的 fetch 和通話頁） ----

const HEARTBEAT = "POST /v1/live/sessions/call_1/heartbeat";
const CLOSE = "POST /v1/live/sessions/call_1/close";
type Reply = { status: number; body?: unknown } | "network";

/** Like inCall(), but the 通話 goes through the real `call` port. */
async function throughRouter() {
  const f = makeCallFakes();
  const routes: string[] = [];
  const replies: Record<string, Reply> = {
    "GET /v1/live/models": { status: 200, body: { data: [{ id: "openai@gpt-live-1.2" }] } },
    "POST /v1/live/sessions": { status: 201, body: { call_id: "call_1", sdp: "v=0" } },
  };
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const route = `${init.method} ${new URL(String(url)).pathname}`;
    routes.push(route);
    const reply = replies[route] ?? { status: 200, body: {} };
    if (reply === "network") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as typeof globalThis.fetch;
  let emit!: (event: PageEvent) => void;
  const did: string[] = [];
  const page: CallPage = {
    sendVideo: async () => {},
    stopVideo: () => {},
    open: async (onEvent) => ((emit = onEvent), "v=0"),
    answer: async () => {},
    send: () => {},
    hear: (on) => void did.push(`hear ${on}`),
    silence: () => void did.push("silence"),
    close: () => void did.push("close"),
  };
  const calls = new LiveCalls({ baseUrl: "https://router.test", apiKey: () => "k", fetch, clock: f.clock, log: () => {}, newPage: () => page, voice: () => "bailin" });
  const buddy = createBuddy(true, { ...f.ports, call: calls });
  const pass = stepper(f.clock);
  buddy.click();
  await flush();
  emit({ type: "connected" });
  emit({ type: "data", event: { type: "session.started", session: { id: "s", expires_at: 7200 } }, at: 0 });
  emit({ type: "sound", who: "front", on: true, at: 0 });
  return { ...f, buddy, replies, did, emit, pass, count: (route: string) => routes.filter((r) => r === route).length };
}

test("router 的每一種拒絕都馬上結束通話，對話框說原因", async () => {
  const cases: [number, string, RegExp][] = [
    [409, "live_call_ended", /通話中斷了/],
    [404, "live_call_not_found", /通話中斷了/],
    [401, "invalid_api_key", /API Key 無效/],
    [401, "api_key_expired", /API Key 過期了/],
    [403, "api_key_not_started", /API Key 還不能用/],
    [403, "live_user_required", /沒有持有人/],
    [403, "live_disabled", /沒有勾選即時對話/],
    [403, "model_not_allowed", /沒有勾選即時對話/],
    [429, "live_user_monthly_limit", /你這個月的通話分鐘數用完了/],
    [429, "live_site_monthly_limit", /全站這個月的通話分鐘數用完了/],
    [503, "live_unavailable", /還沒設定好/],
  ];
  for (const [status, code, reason] of cases) {
    const { view, replies, did, pass, count } = await throughRouter();
    replies[HEARTBEAT] = { status, body: { error: { code, message: "x" } } };
    await pass(14_500);
    assert.equal(view.state, "in-call", code);
    await pass(1000);
    assert.equal(view.state, "error", code);
    assert.match(view.bubble!, reason, code);
    await pass(60_000);
    assert.equal(count(HEARTBEAT), 1, code);
    assert.equal(count(CLOSE), 1, code);
    assert.deepEqual(did, ["silence", "close"], code);
  }
});

test("分鐘數用完時 router 先結束通話：從 router 說的剩下秒數知道原因，不說成斷線", async () => {
  const closed: PageEvent = { type: "data", event: { type: "session.closed" }, at: 0 };
  const USED_UP = "這個月的通話分鐘數用完了，下個月才能再通話。";
  for (const [remaining_seconds, afterMs, reason] of [
    [10, 12_000, USED_UP],
    // More than 45 seconds without a report: the router ended it for that.
    [60, 70_000, "通話中斷了。要繼續時，請再按一下。"],
    [10, 5_000, "通話中斷了。要繼續時，請再按一下。"],
    [undefined, 12_000, "通話中斷了。要繼續時，請再按一下。"],
  ] as const) {
    const { view, clock, replies, emit, pass } = await throughRouter();
    replies[HEARTBEAT] = { status: 200, body: { remaining_seconds } };
    await pass(15_000);
    // In one step, like a sleep: no timer of the 夥伴 ends the 通話 first.
    afterMs > 45_000 ? clock.advance(afterMs) : await pass(afterMs);
    emit(closed);
    assert.equal(view.bubble, reason);
  }
  // The answer to the next report can come before the event of OpenAI.
  const { view, replies, pass } = await throughRouter();
  replies[HEARTBEAT] = { status: 200, body: { remaining_seconds: 10 } };
  await pass(15_000);
  replies[HEARTBEAT] = { status: 409, body: { error: { code: "live_call_ended", message: "x" } } };
  await pass(15_000);
  assert.equal(view.bubble, USED_UP);
});

test("router 出錯或沒有網路不是拒絕：通話繼續到 45 秒", async () => {
  for (const reply of ["network", { status: 502, body: "x" }] as Reply[]) {
    const { view, replies, pass, count } = await throughRouter();
    replies[HEARTBEAT] = reply;
    await pass(44_500);
    assert.equal(view.state, "in-call");
    await pass(500);
    assert.equal(view.bubble, NOT_REPORTED);
    assert.equal(count(CLOSE), 1);
  }
});

test("和 OpenAI 的連線不通時不回報；恢復後接著回報，一直不通就在 45 秒結束", async () => {
  const { view, emit, pass, count } = await throughRouter();
  await pass(15_000);
  emit({ type: "interrupted" });
  // The 45 seconds count from the last good report.
  await pass(44_500);
  assert.equal(view.state, "in-call");
  await pass(500);
  assert.equal(view.bubble, NOT_REPORTED);
  assert.equal(count(HEARTBEAT), 1);
  const short = await throughRouter();
  await short.pass(15_000);
  short.emit({ type: "interrupted" });
  await short.pass(16_000);
  short.emit({ type: "connected" });
  await short.pass(60_000);
  assert.equal(short.count(HEARTBEAT), 5);
  assert.equal(short.view.state, "in-call");
});

// ---- OpenAI 結束、到期和斷線 ----

const EXPIRED = "這次通話到了 OpenAI 的時間上限，已經結束。要繼續時，請再按一下。";

test("到期時間從事件讀：時間到了就結束，並說明原因", async () => {
  for (const expiresAfterMs of [20_000, 100_000, 7_200_000]) {
    const { view, call, clock, pass } = await inCall({ expiresAfterMs });
    await pass(expiresAfterMs - 500);
    assert.equal(view.state, "in-call");
    await pass(500);
    assert.equal(view.bubble, EXPIRED);
    assert.equal(call.endCalls, 1);
    clock.advance(60_000);
    assert.equal(call.endCalls, 1);
  }
});

test("事件的到期時間已經過了，表示電腦的時鐘不準：不照它結束通話", async () => {
  const { view, pass } = await inCall({ expiresAfterMs: -3_600_000 });
  await pass(120_000);
  assert.equal(view.state, "in-call");
});

test("OpenAI 先結束、斷線和到期都是通話結束，一起來也只處理一次", async () => {
  const closed: PageEvent = { type: "data", event: { type: "session.closed", reason: "expired" }, at: 0 };
  for (const events of [[closed], [{ type: "lost" }], [closed, { type: "lost" }, closed]] as PageEvent[][]) {
    const { view, emit, pass, count } = await throughRouter();
    await pass(20_000);
    for (const event of events) emit(event);
    assert.equal(view.state, "error");
    assert.equal(view.bubble, "通話中斷了。要繼續時，請再按一下。");
    await pass(60_000);
    assert.equal(view.state, "idle"); // the reason went away one time, and nothing came after it
    assert.equal(count(CLOSE), 1);
    assert.equal(count(HEARTBEAT), 1);
  }
});

// ---- 電腦睡眠 ----

const SLEPT = "電腦剛才睡眠，所以通話結束了。要繼續時，請再按一下。";

test("睡眠醒來，離上次成功回報超過 45 秒：通話結束，從睡眠開始就沒有再送出聲音", async () => {
  const { buddy, view, call, pass, sleep } = await inCall();
  await pass(20_000); // the last good report was 5 seconds ago
  const heard: boolean[] = [];
  call.setHearing = (on) => void heard.push(on);
  buddy.computerSleeps?.();
  assert.deepEqual(heard, [false]);
  sleep(40_000);
  buddy.computerWoke?.();
  assert.equal(view.state, "error");
  assert.equal(view.bubble, SLEPT);
  await pass(60_000);
  assert.deepEqual(heard, [false]);
  assert.equal(call.endCalls, 1);
  assert.equal(call.reports, 1);
});

test("睡眠以前送出的回報，醒來時才收到成功：不算成功，通話照樣結束", async () => {
  const { buddy, view, call, pass, sleep } = await inCall();
  let answer!: () => void;
  call.report = () => new Promise((done) => (answer = done));
  await pass(15_000);
  buddy.computerSleeps?.();
  sleep(3_600_000);
  answer();
  await flush();
  buddy.computerWoke?.();
  assert.equal(view.bubble, SLEPT);
  assert.equal(call.hearing, false);
});

test("很快就醒來：馬上回報，前台又聽得到，通話繼續；45 秒照時鐘算，不照計時器算", async () => {
  const { buddy, view, call, pass, sleep } = await inCall();
  await pass(20_000);
  buddy.computerSleeps?.();
  sleep(30_000);
  buddy.computerWoke?.();
  assert.equal(view.state, "in-call");
  assert.equal(call.hearing, true);
  assert.equal(call.reports, 2);
  await pass(60_000);
  assert.equal(view.state, "in-call");
  // Without a network after it wakes, the sleep counts too.
  buddy.computerSleeps?.();
  sleep(20_000);
  call.failReport = "no network";
  buddy.computerWoke?.();
  await pass(30_000);
  assert.equal(view.bubble, NOT_REPORTED);
});

test("Windows 沒有通知睡眠：下一次回報以前發現時間跳過去了，也結束", async () => {
  const { view, call, pass, sleep } = await inCall();
  await pass(15_000);
  sleep(3_600_000);
  await pass(15_000);
  assert.equal(view.bubble, SLEPT);
  assert.equal(call.reports, 1);
  assert.equal(call.endCalls, 1);
});

test("聽寫中睡眠又醒來：聽寫還沒結束時，前台照樣聽不到", async () => {
  const { buddy, call, pass } = await inCall();
  buddy.wakeKeyDown();
  await pass(1000);
  buddy.computerSleeps?.();
  buddy.computerWoke?.();
  assert.equal(call.hearing, false);
});

test("正在接通時睡眠：醒來就停止；沒有通話時，睡眠不影響夥伴", async () => {
  const f = makeCallFakes({ call: { connectMs: null } });
  const buddy = createBuddy(true, f.ports);
  buddy.computerSleeps?.();
  buddy.computerWoke?.();
  assert.equal(f.view.bubble, null);
  buddy.click();
  buddy.computerSleeps?.();
  buddy.computerWoke?.();
  assert.equal(f.view.bubble, SLEPT);
  assert.equal(f.calls.started[0].endCalls, 1);
  buddy.click();
  assert.equal(f.calls.started[1].hearing, true);
});

// ---- 設定視窗的本月用量 ----

/** The text in the settings window, when the router gives `reply` to GET /v1/live/usage. */
function usageText(reply: Reply, key: string | null = "k"): Promise<string> {
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    assert.equal(`${init.method} ${new URL(String(url)).pathname}`, "GET /v1/live/usage");
    if (reply === "network") throw new TypeError("fetch failed");
    return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status });
  }) as typeof globalThis.fetch;
  return monthlyUsageText({ baseUrl: "https://router.test", apiKey: () => key, fetch }, () => {});
}
const usage = (converted_minutes: unknown, monthly_limit_minutes: unknown): Reply => ({
  status: 200,
  body: { month: "2026-12", actual_seconds: 999, converted_minutes, monthly_limit_minutes },
});

test("設定視窗顯示本月的換算分鐘和上限；沒有個人上限時也說清楚；真的沒有用時才顯示 0", async () => {
  assert.equal(await usageText(usage(2.4, 60)), "本月用了 2.4 換算分鐘，上限是 60 分鐘。");
  assert.equal(await usageText(usage(0, 60)), "本月用了 0 換算分鐘，上限是 60 分鐘。");
  assert.equal(await usageText(usage(12.35, null)), "本月用了 12.35 換算分鐘，沒有個人的上限。");
});

test("讀不到本月用量時說讀不到，不顯示 0", async () => {
  const replies: Reply[] = ["network", { status: 500, body: {} }, { status: 200, body: "<html>" }, { status: 200, body: {} }, usage(null, 60), usage("2", 60), usage(2, undefined)];
  for (const reply of replies) assert.equal(await usageText(reply), "讀不到本月用量。請檢查網路，再打開設定看看。", JSON.stringify(reply));
  const refused: Reply = { status: 401, body: { error: { code: "api_key_expired", message: "x" } } };
  assert.equal(await usageText(refused), "讀不到本月用量：這個 API Key 過期了，請在設定輸入新的。");
  assert.match(await usageText(usage(2, 60), null), /^讀不到本月用量：沒有 API Key。/);
});
