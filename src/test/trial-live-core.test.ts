// VC-329, phase 2: the money, the router client and the words. No network outside this computer, no OpenAI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Money, newState, StateFile, type LiveState, type Usage } from "../trial/live/money";
import { itemMinutes, ITEMS, MINUTE_LIMIT, partMinutes, RESERVE_MINUTES } from "../trial/live/plan";
import { problemOf } from "../trial/live/router";
import { lastSentenceOf, Talk } from "../trial/live/talk";
import { judgeLecture, judgeSentence } from "../trial/live/scripts";
import { has, instructions, plain, ruleOf, saysBlind, SENTENCES, taskOf } from "../trial/live/words";
import { CUES } from "../trial/lecture";

const usage = (converted_minutes: number, month = "2026-12"): Usage => ({ month, converted_minutes, actual_seconds: converted_minutes * 60, monthly_limit_minutes: 83 });
function money(state: Partial<LiveState> = {}) {
  let saved = "";
  const m = new Money({ load: () => ({ ...newState(), ...state }), save: (s) => void (saved = JSON.stringify(s)) });
  return { m, saved: () => JSON.parse(saved) as LiveState };
}
const call = (callId: string, startedAt = 0, rate = 1) => ({ callId, item: "E" as const, rate, startedAt, limit: 600 });

test("計畫加上預備不超過 83 換算分鐘；每一項的分鐘照票上的表", () => {
  const total = ITEMS.reduce((sum, i) => sum + itemMinutes(i), 0);
  assert.ok(total + RESERVE_MINUTES <= MINUTE_LIMIT, String(total));
  const minutes = Object.fromEntries(ITEMS.map((i) => [i.id, Number(itemMinutes(i).toFixed(2))]));
  assert.deepEqual(minutes, { JK: 2.5, E: 10, FG: 0, L: 4.25, LR: 1.75, V1: 4.2, V2: 3.8, V4: 2.8, D: 0, H: 30, V3: 14 });
  for (const p of ITEMS.find((i) => i.id === "H")!.parts) assert.ok(partMinutes(p, true) <= RESERVE_MINUTES);
});

test("通話中的錢馬上算進去；結束後用 router 的數字", () => {
  const { m, saved } = money();
  m.seen(usage(0), 0);
  m.opened(call("a"));
  assert.equal(saved().openCalls.length, 1);
  assert.equal(m.minutes(120_000), 2);
  assert.ok(Math.abs(m.dollars(120_000) - 0.1) < 1e-9);
  assert.equal(m.closed("a", usage(2.1), 120_000), 2.1);
  assert.equal(m.minutes(999_999), 2.1);
  assert.equal(m.item("E").minutes, 2.1);
});

test("router 沒有回答時，用偏多的估計；下一次回答時改用 router 的數字", () => {
  const { m } = money();
  m.seen(usage(1), 0);
  m.opened(call("a"));
  m.closed("a", null, 60_000);
  assert.ok(m.minutes(0) > 2.8 && m.minutes(0) < 3);
  m.seen(usage(1), 70_000);
  assert.ok(m.minutes(0) > 2.8, "router 還可能繼續算");
  m.seen(usage(2), 111_000);
  assert.equal(m.minutes(0), 2);
});

test("兩個通話接著換時，分鐘不會算兩次", () => {
  const { m } = money();
  m.seen(usage(0), 0);
  m.opened(call("a", 0));
  m.opened(call("b", 60_000, 1.4));
  m.closed("a", usage(1.1), 62_000);
  m.closed("b", usage(3.8), 180_000);
  assert.ok(Math.abs(m.item("E").minutes - 3.8) < 0.001, String(m.item("E").minutes));
  assert.equal(m.minutes(0), 3.8);
});

test("到上限就鎖住，重新打開也還是鎖住；錢不夠時不能開始", () => {
  const { m, saved } = money({ routerMinutes: 82.5 });
  assert.equal(m.atLimit(0), false);
  assert.match(m.refusal("H", 10, 0)!, /不夠/);
  m.opened(call("a"));
  assert.equal(m.atLimit(30_000), true);
  const { m: again } = money(saved());
  assert.match(again.refusal("JK", 0.5, 0)!, /用完/);
});

test("重做用預備；預備用完就不能再重做，別的項目還可以做", () => {
  const { m } = money();
  m.item("E").minutes = 10;
  assert.equal(m.refusal("E", 5, 0), null);
  m.item("E").minutes = 15;
  assert.match(m.refusal("E", 5, 0)!, /預備不夠/);
  assert.equal(m.refusal("JK", 2.5, 0), null);
});

test("換月份時鎖住，因為 router 的上限重新計算", () => {
  const { m } = money();
  m.seen(usage(0, "2026-12"), 0);
  m.item("JK").minutes = 2;
  m.state.routerMinutes = 2;
  assert.equal(m.seen(usage(0, "2027-01"), 0), false);
  assert.match(m.refusal("E", 5, 0)!, /換月份/);
});

test("小模型最多 100 次", () => {
  const { m } = money({ smallCalls: 99 });
  assert.equal(m.smallCall(), true);
  assert.equal(m.smallCall(), false);
});

test("花費的檔案壞掉時是錯誤，不會從零開始", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "vc329-")), "a", "state.json");
  const store = new StateFile(file);
  assert.deepEqual(store.load(), newState());
  store.save({ ...newState(), routerMinutes: 5 });
  assert.equal(store.load().routerMinutes, 5);
  assert.ok(!readFileSync(file, "utf8").includes("vcr_sk"));
  writeFileSync(file, "{");
  assert.throws(() => store.load());
});

test("router 的每一種錯誤都說得出缺什麼", () => {
  const of = (status: number, code: string | null, message = "x") => problemOf(status, JSON.stringify({ error: { message, code } })).problem;
  assert.equal(of(503, "live_unavailable"), "openai-or-site");
  assert.equal(of(403, "live_disabled"), "shelf");
  assert.equal(of(401, "invalid_api_key"), "key");
  assert.equal(of(403, "api_key_not_started"), "key-time");
  assert.equal(of(502, "upstream_authentication_error"), "openai-key");
  assert.equal(of(429, null, "OpenAI 沒有接受這個通話：api_key_spend_limit_exceeded"), "openai-spend");
  assert.equal(problemOf(502, "<html>").problem, "other");
});

test("簡體、標點、全形和大小寫不影響判斷", () => {
  assert.equal(plain("伙伴，打开 ＹouTube。"), "夥伴打開youtube");
  assert.ok(has("幫我搜尋臺灣黑熊", [["台灣"], ["黑熊"]]));
  assert.ok(has("把视窗关掉", [["視窗"], ["關"]]));
});

test("規則只認整句的命令；講課裡的句子不是命令", () => {
  const rules: [string, string | null][] = [["夥伴，停。", "stop"], ["停", "stop"], ["全部停", "stop"], ["夥伴，停下來。", "stop"], ["伙伴下一页", "next-page"], ["夥伴，回到上一頁。", "last-page"], ["夥伴，換到下一張投影片", "next-page"], ["夥伴，不要看了。", "stop-video"], ["好，先這樣。", "hang-up"], ["夥伴，掛斷。", "hang-up"], ["我們看下一頁的圖", null], ["公車停在站牌旁邊", null], ["夥伴，停止播放音樂", null], ["不要看別人的答案", null]];
  for (const [say, want] of rules) assert.equal(ruleOf(say), want, say);
});

test("E 的 40 句：20 句夾英文，5 次停，5 次換頁，自己的話一定合格", () => {
  const all = SENTENCES.flat();
  assert.deepEqual(SENTENCES.map((s) => s.length), [20, 20]);
  assert.equal(all.filter((s) => s.english).length, 20);
  assert.equal(all.filter((s) => s.rule === "stop").length, 5);
  assert.equal(all.filter((s) => s.rule?.endsWith("page")).length, 5);
  for (const s of all) {
    assert.equal(ruleOf(s.say), s.rule ?? null, s.say);
    assert.ok(has(s.say, s.want), s.say);
    assert.equal(!!s.english, /[a-z]/i.test(s.say), s.say);
  }
  for (const c of CUES) assert.notEqual(ruleOf(c), "hang-up");
});

test("判斷一句：對的直接算對；程式不確定的問 Vans；停做成別的事是錯的", () => {
  const job = (o: object) => ({ at: 0, heard: "", rule: null, task: null, asked: true, turn: -1, answeredAt: null, ...o });
  const open = SENTENCES[0][0];
  const stop = SENTENCES[0][5];
  assert.equal(judgeSentence(open, "", [job({ task: "打開 Chrome" })]).ok, true);
  assert.equal(judgeSentence(open, "", [job({ task: "打開瀏覽器" })]).ok, null);
  assert.equal(judgeSentence(open, "", []).wrong, true);
  assert.equal(judgeSentence(stop, "", [job({ rule: "stop" })]).ok, true);
  assert.equal(judgeSentence(stop, "", [job({ task: "停車" })]).wrong, true);
});

test("看不到畫面的說法", () => {
  for (const yes of ["我現在看不到你的螢幕。", "沒辦法看到喔", "我目前没有看到画面"]) assert.ok(saysBlind(yes), yes);
  assert.ok(!saysBlind("看得到，上面寫火車。"));
});

test("小模型的回覆不是 JSON 時，不會當成派工", () => {
  assert.equal(taskOf('好的：{"task": " 打開 Chrome "}'), "打開 Chrome");
  assert.equal(taskOf("打開 Chrome"), null);
});

test("講課時的指示要求安靜，重做時更嚴格；長度在 router 的限制內", () => {
  const strict = instructions({ lecture: true, strict: true });
  assert.ok(strict.includes("絕對不出聲") && !instructions({ lecture: true, strict: false }).includes("絕對不出聲"));
  assert.ok(strict.length < 20_000);
});

test("逐字稿依照說話的時間分句；中間的短停頓算同一次回答", () => {
  const t = new Talk();
  const say = (delta: string, start_ms: number, end_ms: number) => t.data({ type: "session.input_transcript.delta", delta, start_ms, end_ms }, end_ms);
  say("今天", 0, 400);
  say("夥伴，", 3000, 3500);
  say("停。", 3600, 3900);
  assert.equal(lastSentenceOf(t.teacher), "夥伴，停。");
  t.sound("front", true, 100);
  t.sound("front", false, 300);
  t.sound("front", true, 900);
  t.sound("front", false, 1000);
  t.sound("front", true, 5000);
  assert.equal(t.answers().length, 2);
});

test("講課：10 句裡的回應不算誤認，其他的派工和回答都算；念出結果不算", () => {
  const cues = [{ text: "夥伴，下一頁。", start: 45, end: 47 }, { text: "夥伴，現在幾點？", start: 100, end: 102 }];
  const job = (at: number) => ({ at, heard: "", rule: null, task: null, asked: true, turn: -1, answeredAt: null });
  const r = judgeLecture([48_000, 60_000, 200_000], [job(47_500), job(300_000)], [58_000], cues, 0, 600);
  assert.deepEqual(r.wrongJobs, [300]);
  assert.deepEqual(r.wrongAnswers, [200]);
  assert.deepEqual(r.cues.map((c) => c.answered), [true, false]);
});

test("電腦睡了幾個小時：只算到通話的上限；router 的數字會更正估計", () => {
  const state = newState();
  const money = new Money({ load: () => state, save: () => {} });
  money.opened({ callId: "a", item: "H", rate: 1, startedAt: 0, limit: 600 });
  const hours = 5 * 3600 * 1000;
  assert.ok(money.minutes(hours) < 11);
  assert.ok(money.closed("a", null, hours) < 11);
  assert.equal(money.atLimit(hours), false);
  const usage = (converted_minutes: number) => ({ month: "2026-12", actual_seconds: 0, converted_minutes, monthly_limit_minutes: 83 });
  assert.equal(money.seen(usage(4), hours + 60_000), true);
  assert.equal(money.minutes(hours).toFixed(2), "4.00");
  // The key of another person has used less. It must not forget the money that is gone.
  assert.equal(money.seen(usage(0), hours + 60_000), true);
  assert.equal(money.minutes(hours).toFixed(2), "4.00");
});

test("有估計時結束下一個通話：分鐘不會多算，也不會少算；別人的 Key 不會讓這次變成 0", () => {
  const { m } = money();
  m.seen(usage(0), 0);
  m.opened(call("a"));
  m.closed("a", null, 30_000);
  m.opened(call("b", 100_000));
  m.closed("b", usage(1), 130_000);
  assert.ok(Math.abs(m.minutes(0) - 1) < 0.001, String(m.minutes(0)));
  // The router can still count the lost call, so its number is not final.
  m.opened(call("c", 200_000));
  m.closed("c", null, 215_000);
  m.opened(call("d", 216_000));
  m.closed("d", usage(1.5), 231_000);
  assert.ok(m.minutes(0) > 2.2);
  m.seen(usage(2.2), 300_000);
  assert.ok(Math.abs(m.minutes(0) - 2.2) < 0.001, String(m.minutes(0)));
  const { m: other } = money({ routerMinutes: 20 });
  other.opened(call("e"));
  other.closed("e", usage(10), 600_000);
  assert.ok(Math.abs(other.minutes(0) - 30) < 0.001);
});

test("前一個通話還可能繼續算時，後一個通話的更正要等", () => {
  const { m } = money();
  m.opened(call("a"));
  m.closed("a", null, 1000);
  m.opened(call("b", 2000));
  const guess = m.closed("b", null, 17_000);
  assert.equal(m.correct("E", guess, usage(0.6), 20_000), guess);
  assert.ok(m.minutes(0) > 1.9);
  m.seen(usage(1.2), 60_000);
  assert.ok(Math.abs(m.minutes(0) - 1.2) < 0.001);
});
