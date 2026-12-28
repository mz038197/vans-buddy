// The 反問 and 確認點 of the 組長 (ADR 0012, VC-653). Everything is fake: the 通話, the 組長 and the 組員.
// The first part needs only the words of the 通話. The second part has the real ACP client, 工具關卡 hooks and 夥伴 MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { LEAD_RULES, teamSession } from "../main/team-rules";
import { delegation, frontSays, teacherSays } from "./fake-call";
import { ask, atWork, DELETE, inCall, ONE_THING, OPEN, permit, register, say, start, staysOn } from "./fake-team";

const MAIL = [...teacherSays(500, ["把成績單寄給家長"]), ...delegation(2900, "a")];
/** The 組長 gets it at about `startMs` + 3000. */
const answer = (startMs: number, text: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + 2000)];
/** `read`: the newest message that the 組長 read. */
const question = (text: string, about = 1, read = about, thing = "寄成績單") => ({ kind: "question" as const, text, about, read, thing });

// ---- only the words ----

test("問題先說是哪一件事，用組長給的名稱：同一則有兩件事時，各有自己的名稱；沒有名稱就不念", async () => {
  const w = await inCall([...teacherSays(500, ["把成績單寄給家長"]), ...teacherSays(3500, ["再查天氣"]), ...delegation(5500), ...answer(9000, "可以")]);
  await w.to(8000);
  assert.equal(w.agent.prompts.length, 1);
  assert.equal(w.buddy.say({ kind: "question", text: "要寄給 30 位家長嗎？", about: 1 }), TEXT.questionNeedsThing);
  assert.deepEqual(w.said().filter((s) => s.text), []);
  assert.equal(w.buddy.say(question("要寄給 30 位家長嗎？", 1, 1, "寄成績單")), TEXT.questionAsked);
  assert.equal(w.said().at(-1)?.text, "問題：關於「寄成績單」：要寄給 30 位家長嗎？");
  await w.to(13_000);
  w.buddy.say(question("哪裡的天氣？", 1, 2, "查天氣"));
  assert.equal(w.said().at(-1)?.text, "問題：關於「查天氣」：哪裡的天氣？");
});

test("一次只問一個：老師還沒回答時，同一題和別件事的問題都不念；夥伴自己也不重念", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "再查天氣"), ...frontSays(12_000, "好。")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  assert.equal(w.buddy.say(question("要寄嗎？")), TEXT.questionWaits("要寄給 30 位家長嗎？", 1));
  await w.to(10_000);
  assert.equal(w.agent.prompts.length, 2);
  assert.equal(w.buddy.say(question("哪裡的天氣？", 2)), TEXT.questionWaits("要寄給 30 位家長嗎？", 1));
  await w.to(100_000);
  assert.equal(w.said().filter((s) => s.text.startsWith("問題：")).length, 1);
});

test("老師回答以後，組長說了那件事，就可以問下一題；回答不清楚時，組長可以再問同一件事", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "嗯那個"), ...answer(12_000, "不要寄")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(10_000);
  assert.equal(w.buddy.say(question("要寄還是不寄？", 1, 2)), TEXT.questionAsked);
  await w.to(16_000);
  w.buddy.say({ kind: "done", text: "沒有寄出", about: 1 });
  assert.equal(w.buddy.say(question("要存成草稿嗎？", 3)), TEXT.questionAsked);
});

test("後半句晚到時，問題先不念，組長看完再決定；連續最多擋 2 次，之後會念", async () => {
  const LATE = [...teacherSays(500, ["幫我把燈箱"]), ...delegation(2600), ...teacherSays(1800, ["關掉"], { lateMs: 2500 })];
  const w = await inCall(LATE);
  // The words came at 4600, and the 組長 gets them at 5200.
  await w.to(4800);
  assert.equal(w.buddy.say(question("燈箱要怎麼樣？")), TEXT.questionHeld);
  await w.to(6000);
  assert.equal(w.agent.prompts.length, 2);
  assert.deepEqual(w.said().filter((s) => s.text), []);
  assert.equal(w.buddy.say(question("哪一個燈箱？", 1, 2)), TEXT.questionAsked);

  const again = await inCall(LATE);
  await again.to(4800);
  const answers = [1, 2, 3].map(() => again.buddy.say(question("燈箱要怎麼樣？")));
  assert.deepEqual(answers, [TEXT.questionHeld, TEXT.questionHeld, TEXT.questionAsked]);
});

test("擋 2 次的次數只算同一件事：擋過以後沒有問，之後別件事的後半句晚到時，問題照樣先不念", async () => {
  const w = await inCall([
    ...teacherSays(500, ["幫我把燈箱"]), ...delegation(2600), ...teacherSays(1800, ["關掉"], { lateMs: 2500 }),
    ...teacherSays(20_500, ["幫我把講義"]), ...delegation(22_600), ...teacherSays(21_800, ["印出來"], { lateMs: 2500 }),
  ]);
  await w.to(4800);
  for (let i = 0; i < 2; i++) assert.equal(w.buddy.say(question("燈箱要怎麼樣？")), TEXT.questionHeld);
  await w.to(24_800);
  assert.equal(w.agent.prompts.length, 3);
  for (let i = 0; i < 2; i++) assert.equal(w.buddy.say(question("講義要怎麼樣？", 3)), TEXT.questionHeld);
  // The late rest is the same matter, so its number does not start the count again.
  await w.to(26_000);
  assert.equal(w.agent.prompts.length, 4);
  assert.equal(w.buddy.say(question("要印幾份？", 4, 3)), TEXT.questionAsked);
});

test("擋過以後組長先做了那件事：之後的問題重新算", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "寄給全班")]);
  await w.to(10_000);
  for (let i = 0; i < 2; i++) w.buddy.say(question("要寄給 30 位家長嗎？"));
  w.buddy.say({ kind: "start", text: "正在找成績單", about: 1 });
  assert.equal(w.buddy.say(question("要寄給 30 位家長嗎？")), TEXT.questionUnread(2));
});

test("新的話已經送出、組長還在忙前一則時，問題也先不念", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "不對，先不要寄")]);
  w.agent.prompt = () => new Promise(() => {});
  await w.to(10_000);
  assert.equal(w.buddy.say(question("要寄給 30 位家長嗎？")), TEXT.questionUnread(2));
});

test("組員做完而開始的那一輪裡，老師又說了話：組長還沒看到那一則時，問題不念", async (t) => {
  const w = await atWork(t, {
    prompts: [[[start("m1", [{ tool: OPEN }])]]],
    ends: [[[{ tool: "ToolSearch", ms: 500 }], [ask("打開講義", "哪一份講義？")]]],
  }, [...ONE_THING, ...answer(9000, "第二份講義")]);
  await w.until(() => w.ran().includes("ToolSearch"));
  await w.pass(6000);
  await w.until(() => w.told().length > 0);
  assert.deepEqual(w.told(), [TEXT.questionUnread(2)]);
  assert.ok(!w.said().some((s) => s.text.startsWith("問題：")));
});

test("組長填錯看過的編號，或沒有填：最多擋 2 次，之後會念", async () => {
  for (const read of [1, 9, undefined]) {
    const w = await inCall([...MAIL, ...answer(6000, "寄給全班")]);
    await w.to(10_000);
    const answers = [1, 2, 3].map(() => w.buddy.say({ ...question("要寄給 30 位家長嗎？"), read }));
    assert.deepEqual(answers, [TEXT.questionUnread(2), TEXT.questionUnread(2), TEXT.questionAsked]);
  }
});

test("老師回去對學生講課：那些話不會送給組長，所以問題照念", async () => {
  const w = await inCall([...MAIL, ...teacherSays(5000, ["同學們翻到第三頁"])]);
  await w.to(8000);
  assert.equal(w.buddy.say(question("要寄給 30 位家長嗎？")), TEXT.questionAsked);
});

const MINUTES_10 = 10 * 60_000;

test("10 分鐘沒有回答：告訴組長當作不同意，之後可以問別的", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "再查天氣"), ...staysOn(MINUTES_10)]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(4900 + MINUTES_10);
  assert.equal(w.agent.prompts.length, 2);
  await w.to(5100 + MINUTES_10);
  assert.deepEqual(w.agent.prompts.slice(2), [TEXT.questionTimeout("要寄給 30 位家長嗎？", 1)]);
  assert.equal(w.buddy.say(question("哪裡的天氣？", 2)), TEXT.questionAsked);
});

test("老師回答過而組長接著做的問題，10 分鐘後不會再說沒有回答；掛斷後沒有回答的照樣會", async () => {
  const w = await inCall([...MAIL, ...answer(6000, "好，寄吧")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(10_000);
  w.buddy.say({ kind: "start", text: "正在寄出成績單", about: 1 });
  await w.to(10_000 + MINUTES_10);
  assert.equal(w.agent.prompts.length, 2);
  const over = await inCall(MAIL);
  await over.to(5000);
  over.buddy.say(question("要寄給 30 位家長嗎？"));
  over.buddy.click();
  await over.to(5100 + MINUTES_10);
  assert.deepEqual(over.agent.prompts.slice(1), [TEXT.questionTimeout("要寄給 30 位家長嗎？", 1)]);
});

test("問題還沒念完時說的話，組長看得出來；念完以後說的沒有這個記號", async () => {
  const read = "關於把成績單寄給家長，要寄給 30 位家長嗎？";
  const w = await inCall([...MAIL, ...frontSays(5500, read), ...answer(6500, "好了同學們"), ...answer(12_000, "可以寄")]);
  await w.to(5000);
  w.buddy.say(question("要寄給 30 位家長嗎？"));
  await w.to(16_000);
  assert.ok(w.agent.prompts[1].startsWith(`前台：${read}\n老師（前台還在說話時）：好了同學們\n`), w.agent.prompts[1]);
  assert.ok(w.agent.prompts[2].startsWith("老師：可以寄\n"), w.agent.prompts[2]);
});

test("前台念完問題接著念結果，老師這時回答：沒有記號，也在同一口氣念時也一樣；問題還沒念完時說的才有", async () => {
  const read = "關於寄成績單，要寄給 30 位家長嗎？";
  const endMs = 5500 + read.length * 150;
  for (const pauseMs of [300, 1000])
    for (const [saidMs, early] of [[endMs - 900, true], [endMs + pauseMs + 600, false]] as const) {
      const w = await inCall([...MAIL, ...frontSays(5500, read), ...frontSays(endMs + pauseMs, "今天台北是晴天，氣溫二十五度，不會下雨。"), ...answer(saidMs, "可以啊")]);
      await w.to(5000);
      w.buddy.say(question("要寄給 30 位家長嗎？"));
      await w.to(16_000);
      assert.equal(w.agent.prompts.length, 2);
      assert.ok(w.agent.prompts[1].includes(`\n老師${early ? "（前台還在說話時）" : ""}：可以啊\n`), w.agent.prompts[1]);
    }
});

// ---- a 權限開關 is off ----

const BASH = { tool: "Bash", title: "date", options: [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }] };
/** `result`: undefined while the 組員 still waits. */
const request = (w: Awaited<ReturnType<typeof inCall>>, signal?: AbortSignal) => {
  const r: { result?: string | null } = {};
  void w.buddy.permissionRequest({ ...BASH, signal }, "m1").then((result) => (r.result = result));
  return r;
};

test("權限請求送給組長；老師在問題以後沒有說話時，組長不能允許；老師回答以後才可以，而且只有一次", async () => {
  const w = await inCall([...MAIL, ...answer(9000, "可以")]);
  await w.to(5000);
  const r = request(w);
  await w.to(5100);
  assert.match(w.agent.prompts[1], /權限請求 1：組員 m1 .*date.*「執行指令」被關掉了/);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  w.buddy.say(question("要允許它查日期嗎？"));
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  await w.to(8000);
  assert.deepEqual(r, {});
  await w.to(13_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionAnswered(true));
  await w.to(13_100);
  assert.deepEqual(r, { result: "yes" });
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionGone(1));
  // The question is over too.
  assert.equal(w.buddy.say(question("要寄嗎？", 1, 2)), TEXT.questionAsked);
});

test("老師回答的是請求以前的問題時，組長不能用它允許；不同意隨時都可以", async () => {
  const w = await inCall([...MAIL, ...answer(9000, "可以")]);
  await w.to(5000);
  w.buddy.say(question("要寄嗎？"));
  const r = request(w);
  await w.to(13_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  assert.equal(w.buddy.answerPermission(1, false), TEXT.permissionAnswered(false));
  await w.to(13_100);
  assert.deepEqual(r, { result: "no" });
});

test("權限請求：問了以後 10 分鐘沒有回答就不允許；掛斷以後沒有人能問時也一樣", async () => {
  const w = await inCall(MAIL);
  await w.to(5000);
  const r = request(w);
  await w.to(60_000);
  w.buddy.say(question("要允許它查日期嗎？"));
  await w.to(59_900 + MINUTES_10);
  assert.deepEqual(r, {});
  await w.to(60_100 + MINUTES_10);
  assert.deepEqual(r, { result: "no" });
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionGone(1));
  w.buddy.click();
  const later = request(w);
  await w.to(60_200 + 2 * MINUTES_10);
  assert.deepEqual(later, { result: "no" });
});

// ---- with a fake Claude Code ----

const CLEAN = [...teacherSays(500, ["把舊名單刪掉"]), ...delegation(2600, "a")];
const ASK = ask("刪除舊名單", "要刪除舊名單嗎？");

test("老師同意，組長登記以後，組員才刪得掉；老師不同意時，那一步還是被擋，老師聽到沒有做", async (t) => {
  const yes = await atWork(t, {
    prompts: [[[ASK]], [[say("start", "正在刪除舊名單")], [start("m1", [{ tool: OPEN, ms: 400 }], [DELETE])], [register("m1", "delete")]]],
  }, [...CLEAN, ...answer(9000, "好，刪掉")]);
  await yes.until(() => yes.said().some((s) => s.text === "問題：關於「刪除舊名單」：要刪除舊名單嗎？"));
  assert.ok(!yes.ran().includes("Bash"));
  await yes.pass(6000);
  await yes.until(() => yes.ran().includes("Bash"));

  // This 組長 starts the 組員 all the same.
  const no = await atWork(t, { prompts: [[[ASK]], [[start("m1", [DELETE])]]], ends: [[[say("done", "沒有刪除舊名單")]]] }, [...CLEAN, ...answer(9000, "不要刪")]);
  await no.until(() => no.said().some((s) => s.text.startsWith("問題：")));
  await no.pass(6000);
  await no.until(() => no.said().some((s) => s.text === "結果：沒有刪除舊名單"));
  assert.ok(no.told().includes(TEXT.needsConsent(["delete"])));
  assert.ok(!no.ran().includes("Bash"));
});

test("組員做到一半的反問：組長把回答傳給同一個組員以後，就可以問別的事", async (t) => {
  const w = await atWork(t, {
    prompts: [[[say("start", "正在打開講義")], [start("m1", [{ tool: OPEN }])]], [[{ tool: "SendMessage", member: "m1", inside: [[{ tool: OPEN, ms: 100 }]] }], [ask("查天氣", "哪裡的天氣？", 2)]]],
    ends: [[[ask("打開講義", "哪一份講義？")]]],
  }, [...teacherSays(500, ["幫我打開講義"]), ...delegation(2600, "a"), ...answer(9000, "第一份，再查天氣")]);
  await w.until(() => w.said().some((s) => s.text.endsWith("哪一份講義？")));
  await w.pass(6000);
  await w.until(() => w.said().some((s) => s.text.endsWith("哪裡的天氣？")));
});

test("權限開關關掉：老師同意後，組員那一步才做；組員自己不能允許", async (t) => {
  const w = await atWork(t, {
    prompts: [[[start("m1", [permit(1, true)], [{ tool: "Bash", permission: true }])]], [[permit(1, true)], [ask("查日期", "要允許它執行指令嗎？")]], [[permit(1, true)]]],
  }, [...teacherSays(500, ["查今天的日期"]), ...delegation(2600, "a"), ...answer(9000, "可以")]);
  await w.until(() => w.said().some((s) => s.text.endsWith("要允許它執行指令嗎？")));
  assert.deepEqual(w.told().filter((text) => text !== TEXT.questionAsked), [TEXT.memberCannotPermit, TEXT.permissionNotAsked]);
  assert.ok(!w.ran().includes("Bash"));
  await w.pass(6000);
  await w.until(() => w.ran().includes("Bash"));
});

test("Claude Code 收回權限請求以後，組長的回答沒有作用", async (t) => {
  const w = await atWork(t, { prompts: [[[start("m1", [{ tool: "Bash", permission: 50 }])]]], ends: [[[permit(1, false)]]] });
  await w.until(() => w.told().includes(TEXT.permissionGone(1)));
  assert.ok(!w.ran().includes("Bash"));
});

// ---- the instructions ----

test("組長的說明：什麼不算回答，不同意或沒有回答時告訴老師沒有做，不能代替老師回答", () => {
  for (const part of [
    "問題念完以前說的話，和對學生說的「好」，不算回答",
    "老師不同意，或 10 分鐘沒有回答時，不登記，也不做。用 say（done）告訴老師沒有做",
    "同一個反問只問一次",
    "read 填你看過的最新一則的編號",
    "夥伴通知沒有編號",
    "thing 用幾個字說是哪一件事",
    "不能代替老師回答",
    "answer_permission",
  ]) assert.ok(LEAD_RULES.includes(part), part);
  assert.ok(teamSession().claudeOptions.agents.member.disallowedTools.includes("mcp__vans__answer_permission"));
});
