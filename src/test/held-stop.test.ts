// Jev can take a part of what the teacher says for a stop: 「等一下喔」, a pause, 「好，刪掉吧」 (VC-812, ADR 0014). So a stop that Jev chose waits until the
// teacher is quiet. The times are from a real 通話, where the 前台 gave a 派工 at each pause; the sentences are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { delegation, teacherSays } from "./fake-call";
import { DELETE, inCall, ONE_THING, reads, wants } from "./fake-team";

type Work = Awaited<ReturnType<typeof inCall>>;
const asked = (w: Work) => w.jev.asked.map((one) => one.老師剛說的話);
const TWO = [...ONE_THING, ...wants(5000, "查明天的天氣")];
const LATE = { lateMs: 200 };
const NEW = { choice: "新的事" };

for (const early of [true, false])
  test(`「等一下喔」停 2.2 秒「好，刪掉吧」（${early ? "一停就有派工" : "沒有派工"}）：在做的事不停，回答照樣算`, async () => {
    const question = "要刪掉草稿嗎？";
    const w = await inCall([...TWO, ...reads(10_000, "刪草稿", question), ...teacherSays(14_000, ["等一下喔"], LATE), ...(early ? delegation(15_000) : []), ...teacherSays(16_800, ["好，刪掉吧"], LATE), ...delegation(18_000)]);
    w.jev.answer = (said) => (said === "等一下喔" ? { choice: "要停" } : said.includes("刪掉吧") ? { choice: 2 } : NEW);
    await w.to(9500);
    w.buddy.say("m2", { kind: "question", text: question, thing: "刪草稿" });
    await w.agent.over("m2");
    await w.to(26_000);
    assert.deepEqual(w.agent.cancelled, []);
    assert.equal(asked(w).at(-1), "等一下喔 好，刪掉吧");
    assert.equal(w.agent.of("m2").length, 2);
    assert.match(w.agent.of("m2").at(-1)!, /老師：等一下喔 好，刪掉吧\n.*可能是回答/);
    assert.match(w.buddy.registerConsent("m2", ["delete"]), /已經登記/);
  });

test("別的說法叫停：老師 3 秒沒有新的字才停，只停一次，只問一次", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100, "stop")]);
  w.jev.answer = (said) => (said === "先不要弄了" ? { choice: "要停" } : NEW);
  // The last word came at 10,950.
  await w.to(13_800);
  assert.deepEqual(w.agent.cancelled, []);
  await w.to(14_100);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
  await w.to(25_000);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
  assert.equal(asked(w).filter((said) => said === "先不要弄了").length, 1);
});

test("叫停分兩次說：接起來還是「要停」，只停一件", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["欸等一下"], LATE), ...delegation(11_000), ...teacherSays(12_600, ["先不要弄了"], LATE), ...delegation(13_700)]);
  w.jev.answer = (said) => (said.startsWith("欸等一下") ? { choice: "要停" } : NEW);
  await w.to(25_000);
  assert.equal(asked(w).at(-1), "欸等一下 先不要弄了");
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("叫停以後老師一直說話：最晚從 Jev 回答起 6 秒，再問一次就停", async () => {
  const talks = Array.from({ length: 12 }, (_, i) => teacherSays(11_500 + i * 1200, ["植物需要陽光"], LATE)).flat();
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100), ...talks]);
  w.jev.answer = (said) => (said.startsWith("先不要弄了") ? { choice: "要停" } : NEW);
  await w.to(19_500);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
  assert.match(asked(w).at(-1)!, /^先不要弄了 .*植物需要陽光/);
});

test("等的時候老師說「停」：馬上停一件，等完不會再停下一件", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100), ...teacherSays(12_300, ["停"], LATE)]);
  w.jev.answer = (said) => (said.startsWith("先不要弄了") ? { choice: "要停" } : NEW);
  await w.to(13_800);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
  await w.to(25_000);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("等的時候那件事做完了：不會改停另一件", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100)]);
  w.jev.answer = (said) => (said === "先不要弄了" ? { choice: "要停" } : NEW);
  await w.to(12_500);
  w.buddy.say("m2", { kind: "done", text: "會下雨", thing: "查天氣" });
  await w.agent.over("m2");
  await w.to(20_000);
  assert.deepEqual(w.agent.cancelled, []);
});

test("等的時候通話結束：沒有話會再來，馬上停", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100), { at: 12_500, event: { type: "ended", problem: "斷線" } }]);
  w.jev.answer = (said) => (said === "先不要弄了" ? { choice: "要停" } : NEW);
  await w.to(12_700);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("叫停，停一下又交代新的事：停一件，新的事只做一次", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["先不要弄了"], LATE), ...delegation(7000), ...teacherSays(9000, ["改查天氣"], LATE), ...delegation(9900)]);
  w.jev.answer = (said) => ({ choice: "要停", isNew: said.includes("改查天氣") ? 0.9 : 0 });
  await w.to(18_000);
  assert.deepEqual(w.agent.cancelled, ["m1"]);
  assert.equal(w.agent.letters.length, 2);
  assert.match(w.agent.letters.at(-1)!.text, /老師：先不要弄了 改查天氣/);
});

test("接起來再問時 Jev 沒有回答：照前一次的「要停」停", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100), ...teacherSays(12_500, ["嗯"], LATE)]);
  w.jev.answer = (said) => {
    if (said === "先不要弄了 嗯") throw new Error("no network");
    return said === "先不要弄了" ? { choice: "要停" } : NEW;
  };
  await w.to(20_000);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("叫停以後不停地講課，Jev 每次要 0.8 秒：還是在 6 秒多就停，不會一直再問", async () => {
  const talks = Array.from({ length: 60 }, (_, i) => teacherSays(11_500 + i * 400, ["植物"], { ...LATE, blanks: false })).flat();
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100), ...talks]);
  w.jev.answer = (said) => new Promise((done) => w.clock.setTimeout(() => done(said.includes("先不要弄了") ? { choice: "要停" } : NEW), 800));
  await w.to(20_500);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("等的時候換另一件用畫面：停的還是老師說的時候會停的那一件", async () => {
  const w = await inCall([...TWO, ...teacherSays(10_000, ["先不要弄了"], LATE), ...delegation(11_100)]);
  w.jev.answer = (said) => (said === "先不要弄了" ? { choice: "要停" } : NEW);
  await w.to(12_500);
  assert.equal((await w.step("m1", "mcp__agent-desktop__desktop_press", { combo: "right" })).answer, null);
  await w.to(16_000);
  assert.deepEqual(w.agent.cancelled, ["m2"]);
});

test("「等一下喔」有派工，後面的新事比自己的派工先送出：只有一個組員做", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(6000, ["等一下喔"], LATE), ...delegation(6900), ...teacherSays(8600, ["幫我查天氣"], LATE), ...delegation(11_900)]);
  w.jev.answer = (said) => (said === "等一下喔" ? { choice: "要停" } : NEW);
  await w.to(18_000);
  assert.deepEqual(w.agent.cancelled, []);
  assert.deepEqual(w.agent.letters.map(({ member }) => member), ["m1", "m2"]);
});

for (const [what, joined] of [["Jev 還是選「要停」", { choice: "要停", isNew: 0.9 }], ["Jev 改選「新的事」", NEW], ["Jev 沒有回答", null]] as const)
  test(`「先停下來改查天氣」以後又說「嗯」，${what}：新的事會開始，派工晚到也只做一次`, async () => {
    const w = await inCall([...ONE_THING, ...teacherSays(6000, ["先停下來改查天氣"], LATE), ...delegation(7500), ...teacherSays(9400, ["嗯"], LATE), ...delegation(13_500)]);
    w.jev.answer = (said) => {
      if (said !== "先停下來改查天氣 嗯") return { choice: "要停", isNew: 0.9 };
      if (joined) return joined;
      throw new Error("no network");
    };
    await w.to(13_300);
    assert.equal(w.agent.letters.length, 2);
    await w.to(20_000);
    assert.deepEqual(w.agent.cancelled, joined === NEW ? [] : ["m1"]);
    assert.deepEqual(w.agent.letters.slice(1).map(({ text }) => /^老師：(.*)$/m.exec(text)![1]), ["先停下來改查天氣 嗯"]);
  });

for (const stops of [true, false])
  test(`老師同意刪除以後，等著看是不是要停：先不刪；${stops ? "真的要停就不刪" : "不是要停才刪"}`, async () => {
    const question = "要刪掉舊名單嗎？";
    const w = await inCall([...ONE_THING, ...reads(5000, "刪名單", question), ...wants(9000, "好"), ...teacherSays(15_000, ["等一下喔"], LATE), ...delegation(16_000), ...(stops ? [] : [...teacherSays(17_800, ["刪掉吧"], LATE), ...delegation(18_700)])]);
    w.jev.answer = (said) => ({ choice: said === "等一下喔" ? "要停" : 1 });
    await w.to(4900);
    w.buddy.say("m1", { kind: "question", text: question, thing: "刪名單" });
    await w.agent.over("m1");
    await w.to(13_000);
    assert.match(w.buddy.registerConsent("m1", ["delete"]), /已經登記/);
    await w.to(17_000);
    const other = await w.step("m1", "Read");
    assert.equal(other.answer, null);
    await other.over();
    const one = await w.step("m1", DELETE.tool, DELETE.input);
    assert.equal(one.answer, undefined);
    await w.to(25_000);
    if (stops) assert.match(one.answer!, /老師停掉了/);
    else assert.notEqual(one.answer, undefined);
    assert.deepEqual(w.agent.cancelled, stops ? ["m1"] : []);
  });

test("等的時候該停的那件自己做完了：另一件已經同意的刪除也不做，要再問", async () => {
  const question = "要刪掉舊名單嗎？";
  const w = await inCall([...TWO, ...reads(9000, "刪名單", question), ...wants(13_000, "好"), ...teacherSays(18_000, ["先不要弄了"], LATE), ...delegation(19_100)]);
  w.jev.answer = (said) => (said === "先不要弄了" ? { choice: "要停" } : said === "好" ? { choice: 1 } : NEW);
  await w.to(8900);
  w.buddy.say("m1", { kind: "question", text: question, thing: "刪名單" });
  await w.agent.over("m1");
  await w.to(17_000);
  assert.match(w.buddy.registerConsent("m1", ["delete"]), /已經登記/);
  await w.to(20_500);
  const one = await w.step("m1", DELETE.tool, DELETE.input);
  assert.equal(one.answer, undefined);
  w.buddy.say("m2", { kind: "done", text: "會下雨", thing: "查天氣" });
  await w.agent.over("m2");
  await w.to(25_000);
  assert.deepEqual(w.agent.cancelled, []);
  assert.match(one.answer!, /會刪除，而老師還沒有同意/);
});
