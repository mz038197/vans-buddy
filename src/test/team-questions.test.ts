// The questions of the 組員 and the 同意 (ADR 0014): one question at a time, when a 組員 can register, and a 權限開關 that is off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontSays, frontSaysWithEcho, teacherSays, type TimedEvent } from "./fake-call";
import { DELETE, inCall, ONE_THING, reads, wants } from "./fake-team";

type Work = Awaited<ReturnType<typeof inCall>>;
const QUESTION = "要刪掉舊名單嗎？";
/** m1 asks at 5000, and its turn is over. */
async function asking(script: TimedEvent[], first = ONE_THING) {
  const w = await inCall([...first, ...script]);
  w.jev.answer = (said) => ({ choice: /不要|好|刪/.test(said) ? 1 : "新的事" });
  await w.to(5000);
  asks(w);
  await w.agent.over("m1");
  return w;
}
const asks = (w: Work, member: "m1" | "m2" | "m3" = "m1", text = QUESTION, thing = "刪名單") => w.buddy.say(member, { kind: "question", text, thing });
const registers = (w: Work) => w.buddy.registerConsent("m1", ["delete"]);
const deletes = async (w: Work) => {
  const one = await w.step("m1", DELETE.tool, DELETE.input);
  await one.over(one.answer === null);
  return one.answer;
};

test("老師聽完問題以後說好：組員收到原話，登記以後才刪得掉；做完以後同意就沒有了", async () => {
  const w = await asking([...reads(5500, "刪名單", QUESTION), ...wants(9000, "好")]);
  await w.to(13_000);
  const text = w.agent.of("m1").at(-1)!;
  assert.match(text, /老師：好\n（夥伴：老師在你的問題念完以後說的，可能是回答。.*你自己判斷。）/);
  assert.match((await deletes(w))!, /會刪除，而老師還沒有同意/);
  assert.match(registers(w), /已經登記：你可以刪除/);
  assert.equal(await deletes(w), null);
  await w.agent.over("m1");
  await w.pass(100);
  assert.match(registers(w), /你還沒有問老師/);
});

for (const said of ["記事本還沒存檔,要直接關掉嗎?", "記事本還沒有存檔喔,要直接關掉嗎?", "那個,記事本還沒存檔,要不要直接關掉?"])
  test(`前台沒有念名稱，或換一點說法（${said}）：之後的回答照樣算，也能登記`, async () => {
    const w = await inCall([...ONE_THING, ...frontSays(5500, said), ...wants(9500, "對啊 直接關掉")]);
    w.jev.answer = () => ({ choice: 1 });
    await w.to(5000);
    asks(w, "m1", "記事本還沒存檔，要直接關掉嗎？", "關記事本");
    await w.agent.over("m1");
    await w.to(14_000);
    assert.match(w.agent.of("m1").at(-1)!, /可能是回答/);
    assert.match(w.buddy.registerConsent("m1", ["close"]), /已經登記/);
  });

test("問題很短，前台問的是另一件事：老師說好也不算，不能登記；照原文念才算", async () => {
  for (const [said, ok] of [["好，要我先存檔再關掉嗎？", false], ["關於「關簡報」：要關掉嗎？", true], ["好，那要關掉嗎？", true]] as const) {
    const w = await inCall([...ONE_THING, ...frontSays(5500, said), ...wants(9000, "好")]);
    w.jev.answer = () => ({ choice: 1 });
    await w.to(5000);
    asks(w, "m1", "要關掉嗎？", "關簡報");
    await w.agent.over("m1");
    await w.to(13_000);
    assert.match(w.buddy.registerConsent("m1", ["close"]), ok ? /已經登記/ : /還沒有聽完你的問題/);
  }
});

test("前台只說了別的話，沒有念問題：老師說好也不算，不能登記", async () => {
  const w = await asking([...frontSays(5500, "好，我來看一下名單。"), ...wants(9000, "好")]);
  await w.to(13_000);
  assert.match(registers(w), /還沒有聽完你的問題/);
});

test("沒有問、還沒念完、念完以後老師還沒說話：都不能登記", async () => {
  const w = await asking([...teacherSays(5300, ["好"], { lateMs: 200 }), ...reads(7000, "刪名單", QUESTION)], [...ONE_THING]);
  assert.match(w.buddy.registerConsent("m2", ["delete"]), /你還沒有問老師/);
  await w.to(6900);
  assert.match(registers(w), /還沒有聽完你的問題/);
  await w.to(12_000);
  assert.match(registers(w), /還沒有說新的話/);
});

test("「不要」還在等 Jev 時：登記的步驟先等，組員收到「不要」以後才輪到", async () => {
  const w = await asking([...reads(5500, "刪名單", QUESTION), ...wants(9000, "好"), ...teacherSays(13_000, ["不要"])]);
  let answer = () => {};
  const before = w.jev.answer;
  w.jev.answer = (said, table) => (said === "不要" ? new Promise((resolve) => (answer = () => resolve({ choice: 1 }))) : before(said, table));
  await w.to(14_600);
  const register = await w.step("m1", "mcp__vans__register_consent", { actions: ["delete"] });
  assert.equal(register.answer, undefined);
  await w.to(17_000);
  assert.equal(register.answer, undefined);
  answer();
  await w.pass(100);
  assert.match(register.answer!, /老師又說了話/);
  await register.over(false);
  assert.match(w.agent.of("m1").at(-1)!, /老師：不要/);
});

test("一次只問一個：第二個組員的問題排隊，前一個結束才念；只有開著的那一個在等老師回答", async () => {
  const w = await asking([...wants(5500, "查明天的天氣"), ...reads(10_000, "刪名單", QUESTION), ...wants(14_000, "不要"), ...wants(20_000, "台北")]);
  await w.to(9500);
  assert.match(asks(w, "m2", "要查哪一個城市？", "查天氣"), /排在後面/);
  await w.agent.over("m2");
  assert.deepEqual(w.said(), [`問題：關於「刪名單」：${QUESTION}`]);
  await w.to(18_000);
  assert.deepEqual(w.jev.asked.at(-1)!.登記表.map((one) => [one.名稱, one.在等老師回答, one.現在做到哪一步]), [["刪名單", true, "在等老師回答"], ["查天氣", false, "等著問老師"]]);
  w.buddy.say("m1", { kind: "done", text: "名單沒有刪", failed: true });
  assert.deepEqual(w.said().slice(1), ["問題：關於「查天氣」：要查哪一個城市？", "沒有做成：名單沒有刪"]);
});

test("問題一定要有名稱", async () => {
  const w = await inCall(ONE_THING);
  await w.to(4000);
  assert.match(w.buddy.say("m1", { kind: "question", text: QUESTION }), /要填 thing/);
  assert.deepEqual(w.said(), []);
});

test("10 分鐘沒有回答：組員收到「當作不同意」，之後不能登記", async () => {
  const w = await asking(reads(5500, "刪名單", QUESTION));
  await w.pass(10 * 60_000 + 1000);
  assert.match(w.agent.of("m1").at(-1)!, /過了 10 分鐘，老師沒有回答，所以當作不同意/);
  assert.match(registers(w), /你還沒有問老師/);
});

test("登記以後，同一件事再問一次：以前的同意就沒有了", async () => {
  const w = await asking([...reads(5500, "刪名單", QUESTION), ...wants(9000, "好")]);
  await w.to(13_000);
  registers(w);
  asks(w, "m1", "連新名單也刪嗎？");
  assert.match((await deletes(w))!, /老師還沒有同意/);
});

test("前台的回音可能蓋掉「不要」：同意取消，組員要再問一次", async () => {
  const w = await asking([...reads(5500, "刪名單", QUESTION), ...frontSaysWithEcho(9000, "好的，我知道了。"), ...wants(9000, "").slice(-1)]);
  await w.to(14_000);
  assert.match(registers(w), /還沒有說新的話/);
});

test("權限開關關掉：那一步被擋，老師同意以後只能做一次", async () => {
  const w = await asking([...reads(5500, "刪名單", QUESTION), ...wants(9000, "好")]);
  w.buddy.permissionsChanged({ web: false });
  await w.to(8500);
  await w.to(13_000);
  const web = async () => (await w.step("m1", "WebSearch", { query: "天氣" }));
  assert.match(w.buddy.registerConsent("m1", ["permission"]), /沒有被權限開關擋下的步驟/);
  const one = await web();
  assert.match(one.answer!, /老師關掉了「上網」的權限開關/);
  await one.over(false);
  assert.match(w.buddy.registerConsent("m1", ["permission"]), /用關掉的工具做這一步/);
  const allowed = await web();
  assert.equal(allowed.answer, null);
  await allowed.over();
  assert.match((await web()).answer!, /權限開關/);
});

test("權限開關關掉：組員問了以後結束那一輪，老師同意以後在下一輪登記，也做得到", async () => {
  const w = await inCall([...ONE_THING, ...reads(6000, "查天氣", "可以上網查嗎？"), ...wants(10_000, "好")]);
  w.jev.answer = () => ({ choice: 1 });
  w.buddy.permissionsChanged({ web: false });
  await w.to(5000);
  await (await w.step("m1", "WebSearch")).over(false);
  asks(w, "m1", "可以上網查嗎？", "查天氣");
  await w.agent.over("m1");
  await w.to(14_000);
  assert.match(w.buddy.registerConsent("m1", ["permission"]), /已經登記/);
  await w.does("m1", "WebSearch");
});

test("掛斷以後：問題留到下次通話先念，老師回答以後照樣能登記", async () => {
  const w = await asking([]);
  w.buddy.click();
  await w.pass(500);
  const call = await w.callAgain([...frontSays(300, `關於「刪名單」：${QUESTION}`), ...wants(5000, "好")]);
  assert.match(call.setup.opening ?? "", /問題：關於「刪名單」：要刪掉舊名單嗎？/);
  await w.pass(9000);
  assert.match(registers(w), /已經登記/);
});

test("回答以後馬上掛斷：照樣算回答，可以登記", async () => {
  const w = await asking([...reads(5500, "刪名單", QUESTION), ...teacherSays(9000, ["可以刪"]), ...teacherSays(10_600, ["先這樣"])]);
  await w.to(13_000);
  assert.equal(w.calls.started[0]!.endCalls, 1);
  assert.match(w.agent.of("m1").at(-1)!, /老師：可以刪\n.*可能是回答/);
  assert.match(registers(w), /已經登記/);
});

test("一個組員在做老師的回答時，前台念下一個問題；那句話不是回答時，它的問題排到後面再等", async () => {
  const w = await asking([...reads(5500, "刪名單", QUESTION), ...wants(9000, "好像不對")], [...ONE_THING]);
  w.jev.answer = () => ({ choice: 1 });
  asks(w, "m1");
  await w.to(12_500);
  assert.equal(w.buddy.registerConsent("m2", ["delete"]).includes("你還沒有問老師"), true);
  assert.equal(w.f.view.state, "in-call");
  await w.agent.over("m1");
  await w.pass(100);
  assert.equal(w.said().filter((text) => text.includes(QUESTION)).length, 2);
  await w.to(12_500 + 10 * 60_000);
  assert.ok(w.agent.of("m1").at(-1)!.includes(QUESTION), "10 分鐘以後說沒有回答");
});

test("一個組員做老師的回答時又問：不會蓋掉前台正在念的另一個問題", async () => {
  const w = await asking([...wants(5200, "寄成績單"), ...reads(9000, "刪名單", QUESTION), ...wants(12_500, "好像是"), ...reads(16_500, "寄信", "要寄給小明嗎？"), ...wants(20_000, "可以寄")]);
  w.jev.answer = (said) => ({ choice: said === "寄成績單" ? "新的事" : said === "可以寄" ? 2 : 1 });
  await w.to(8500);
  asks(w, "m2", "要寄給小明嗎？", "寄信");
  await w.agent.over("m2");
  await w.to(16_000);
  assert.ok(w.said().at(-1)!.includes("要寄給小明嗎？"));
  asks(w, "m1", "要刪哪一份？");
  await w.to(24_000);
  assert.match(w.agent.of("m2").at(-1)!, /老師：可以寄\n.*可能是回答/);
  assert.match(w.buddy.registerConsent("m2", ["send"]), /已經登記/);
  await w.pass(100);
  assert.ok(w.said().at(-1)!.includes("要刪哪一份？"));
});

for (const [when, early] of [["那一輪結束以後才", true], ["那一輪還沒結束就", false]] as const) {
  test(`回答得不清楚就掛斷，${when}打下一通：前台再問，舊的回答不能登記，新的回答才算`, async () => {
    const w = await asking([...reads(5500, "刪名單", QUESTION), ...wants(9000, "好像不對"), ...teacherSays(12_000, ["先這樣"])]);
    w.jev.answer = () => ({ choice: 1 });
    await w.to(15_000);
    if (early) await w.agent.over("m1");
    const call = await w.callAgain([...reads(3000, "刪名單", QUESTION), ...wants(7000, "可以刪")]);
    if (!early) await w.agent.over("m1");
    await w.pass(2500);
    assert.match(registers(w), /還沒有聽完你的問題/);
    await w.pass(3500);
    assert.match(registers(w), /還沒有說新的話/);
    await w.pass(6000);
    assert.ok(call.setup.opening?.includes(QUESTION) || call.said.some(({ text }) => text.includes(QUESTION)));
    assert.match(w.agent.of("m1").at(-1)!, /老師：可以刪\n.*可能是回答/);
    assert.match(registers(w), /已經登記/);
  });
}

test("等回答的事不會安靜地結束：停了另一件以後問題還在；最後沒有說結果時，前台告訴老師", async () => {
  const w = await asking([...wants(5200, "查天氣"), ...reads(9000, "刪名單", QUESTION), ...wants(12_500, "好像不對"), ...teacherSays(16_500, ["停"])]);
  w.jev.answer = (said) => ({ choice: said === "查天氣" ? "新的事" : 1 });
  await w.to(16_000);
  await w.to(19_000);
  await w.agent.over("m1");
  await w.pass(100);
  assert.notEqual(w.buddy.history().find(({ text }) => text === "幫我打開講義")!.result, "完成了。");
  assert.match(registers(w), /還沒有說新的話|還沒有聽完/);
  await w.pass(10 * 60_000);
  await w.agent.over("m1");
  await w.pass(3000);
  assert.ok(w.said().some((text) => text.includes("沒有說結果")) || w.bubble()?.includes("沒有說結果"), JSON.stringify(w.said()));
});
