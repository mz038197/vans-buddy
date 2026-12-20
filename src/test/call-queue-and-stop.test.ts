// 新版（通話）: 排隊、補充、「停」 and 「全部停」 (VC-343). The test plays the 大腦 with `agent`, and the small model with `reader`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import { fixedPhrases, HANG_UP, STOP, STOP_ALL } from "../core/fixed-phrases";
import type { DispatchWords } from "../core/ports";
import { RouterDispatchReader } from "../main/dispatch-reader";
import { buddyMenu } from "../main/menu";
import { delegation, frontSays, inAnyOrder, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, flush } from "./fakes";

/** The 新版 in a 通話 that is connected now, and that gets the events of `script`. */
async function inCall(script: TimedEvent[] = [], { ready = true } = {}) {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  void buddy.start();
  await flush();
  if (ready) await agent.ready();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  buddy.click();
  await pass(1700);
  return { ...f, agent, buddy, pass, call: f.calls.started[0] };
}
/** The teacher says one sentence, and the 前台 gives a 派工 for it 0.5 s later, with the id `id`. */
const asks = (startMs: number, text: string, id: string) => [
  ...teacherSays(startMs, [text]),
  ...delegation(startMs + text.length * 150 + 500, id),
];
const texts = (call: { said: { text: string }[] }) => call.said.map((s) => s.text);

const TWO = [...asks(500, "畫一個三角形", "a"), ...asks(4000, "把音量調小", "b")];

// ---- 排隊 ----

test("第二個指令排隊：前台告訴老師，對話框也看得到；前一個做完後它自己開始", async () => {
  const t = await inCall(TWO);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形"]);
  assert.deepEqual(t.call.said, [{ text: "排隊：這件事在等前面那件事做完，前面還有 1 件。", delegation: "b" }]);
  assert.equal(t.view.bubble, "通話中 0:07｜畫一個三角形｜等前面那件事：把音量調小");
  await t.agent.reply("三角形畫好了。");
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", "把音量調小"]);
  assert.deepEqual(t.call.said.slice(1), [{ text: "結果：三角形畫好了。", delegation: "a" }]);
  await t.pass(5000);
  assert.equal(t.view.bubble, "通話中 0:12｜把音量調小");
  await t.agent.reply("音量調小了。");
  assert.deepEqual(t.call.said.at(-1), { text: "結果：音量調小了。", delegation: "b" });
});

test("掛斷以後，排隊的指令照樣接著做，對話框也照樣顯示它在等", async () => {
  const t = await inCall(TWO);
  await t.pass(7000);
  t.buddy.click();
  assert.equal(t.view.bubble, "畫一個三角形｜等前面那件事：把音量調小");
  await t.agent.reply("三角形畫好了。");
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", "把音量調小"]);
});

// ---- 「停」 ----

const STOPPED_AT = "已經停下來了。停在這一步：正在畫第一條線。";

test("「停」只停正在做的指令，看到字就做，不等派工；說做到哪裡，排隊的接著做", async () => {
  const t = await inCall([...TWO, ...teacherSays(8000, ["夥伴,停"])]);
  await t.pass(7000);
  t.agent.step("open_paint");
  t.agent.narrate("正在畫第一條線。");
  await t.pass(4000);
  assert.equal(t.agent.cancelCalls, 1);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", "把音量調小"]);
  assert.deepEqual(t.call.said.slice(2), [{ text: `停掉了：${STOPPED_AT}接著做：把音量調小`, delegation: "a" }]);
  assert.doesNotMatch(texts(t.call).join(), /復原/);
  assert.equal(t.buddy.history()[1].error, "已取消");
  await t.agent.reply("音量調小了。");
  assert.equal(texts(t.call).at(-1), "結果：音量調小了。");
});

test("「全部停」停掉正在做的和排隊的，後面就沒有事了", async () => {
  const t = await inCall([...TWO, ...teacherSays(8000, ["全部停"]), ...delegation(9000, "stop")]);
  await t.pass(7000);
  t.agent.narrate("正在畫第一條線。");
  await t.pass(6000);
  assert.equal(t.agent.cancelCalls, 1);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形"]);
  assert.deepEqual(t.call.said.slice(2), [
    { text: "", delegation: "b" },
    { text: "", delegation: "stop" },
    { text: `停掉了：${STOPPED_AT}排隊的 1 件也不做了。`, delegation: "a" },
  ]);
  assert.deepEqual(t.buddy.history().map((r) => r.error), ["已取消", "已取消"]);
  await t.pass(6000);
  assert.equal(t.view.bubble, "通話中 0:19");
});

test("每個說法：整句只有口令才停，別的話不停", async () => {
  const same: [stops: string, goesOn: string][] = [
    ["夥伴停", "停車場在哪裡"], ["停止。", "停止播放音樂"], ["請停下", "停下這首歌"], ["先停下來吧", "停下來看這張圖"], ["停一下", "停一下影片"],
    ["停掉了", "停掉背景的程式"], ["中止", "中止下載"], ["取消吧", "取消這個訂單"], ["好，算了", "算了多少錢"], ["不要做了", "不要做了還收錢"],
    ["別做了", "別做了作業就忘記交"], ["不用做了", "不用做了的題目刪掉"], ["Stop.", "stop the music"], ["cancel", "cancel my order"],
    ["Never mind.", "never mind the gap"], ["forget it", "forget it exists"], ["停下来", "停下来的車"], ["别做了", "别做了這題"],
    ["全部停", "全部停在第一頁"], ["夥伴，全部停止。", "全部停止共用"], ["stop all", "stop all the videos"],
  ];
  for (const [stops, goesOn] of same)
    for (const [words, cancels] of [[stops, 1], [goesOn, 0]] as const) {
      const t = await inCall([...asks(500, "畫一個三角形", "a"), ...teacherSays(5000, [words])]);
      await t.pass(12_000);
      assert.equal(t.agent.cancelCalls, cancels, words);
    }
});

test("「停」的字很亂、順序不固定時，照樣只停一次，也不會變成指令", async () => {
  for (const pieces of [["夥伴停"], ["夥伴", ",停"], ["。夥伴", "停"], ["全", "部停"]])
    for (let seed = 1; seed <= 8; seed++) {
      const stop = inAnyOrder([...teacherSays(6000, pieces), ...delegation(7500, "stop")], seed, 500);
      const t = await inCall([...asks(500, "畫一個三角形", "a"), ...stop]);
      await t.pass(12_000);
      assert.equal(t.agent.cancelCalls, 1, `${pieces} ${seed}`);
      assert.deepEqual(t.agent.prompts, ["畫一個三角形"], `${pieces} ${seed}`);
      assert.deepEqual(t.call.said.filter((s) => s.delegation === "stop"), [{ text: "", delegation: "stop" }], `${pieces} ${seed}`);
    }
});

test("沒有事可以停時說「停」：有沒有派工都不說話也不做事", async () => {
  for (const script of [teacherSays(500, ["停"]), [...teacherSays(500, ["停"]), ...delegation(1200, "stop")], [...teacherSays(500, ["全部", "停"]), ...delegation(900, "stop")]]) {
    const t = await inCall(script);
    await t.pass(6000);
    assert.deepEqual(texts(t.call).filter((text) => text), []);
    assert.equal(t.agent.cancelCalls, 0);
    assert.deepEqual(t.agent.prompts, []);
    assert.deepEqual(t.buddy.history(), []);
    assert.equal(t.view.bubble, "通話中 0:06");
  }
});

test("前台正在說話，而且沒有指令時說「停」：前台不再多說那件事", async () => {
  const t = await inCall([
    ...asks(500, "畫一個三角形", "a"), ...frontSays(6000, "三角形已經畫好了，我畫在畫面的中間，也存檔了。"), ...teacherSays(7000, ["停"]),
  ]);
  await t.pass(5000);
  await t.agent.reply("三角形畫好了。");
  await t.pass(5000);
  assert.deepEqual(t.call.said.slice(1), [{ text: "", delegation: "a" }]);
});

test("前台自己說過「停」時，它的回音不會停掉指令；老師打斷前台說的「停」照樣有用", async () => {
  for (const [front, cancels] of [["好，我停一下再說", 0], ["正在畫第一條線，請等一下", 1]] as const) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...frontSays(5000, front), ...teacherSays(5350, [cancels ? "停" : "停一下"])]);
    await t.pass(9000);
    assert.equal(t.agent.cancelCalls, cancels, front);
  }
});

test("同一句「停」後來變長：不停兩次；變成別的指令時就照做", async () => {
  const again = await inCall([...TWO, ...teacherSays(8000, ["停"]), { at: 10_200, event: { type: "words", who: "teacher", text: "吧", startMs: 8150, endMs: 8300 } }]);
  await again.pass(13_000);
  assert.equal(again.agent.cancelCalls, 1);
  assert.deepEqual(again.agent.prompts, ["畫一個三角形", "把音量調小"]);

  const all = await inCall([...TWO, ...teacherSays(8000, ["停"]), { at: 10_200, event: { type: "words", who: "teacher", text: "全部", startMs: 7700, endMs: 8000 } }]);
  await all.pass(13_000);
  assert.equal(all.agent.cancelCalls, 2);

  const other = await inCall([...teacherSays(500, ["停止"]), ...delegation(1300, "x"), { at: 3500, event: { type: "words", who: "teacher", text: "播放音樂", startMs: 800, endMs: 1400 } }]);
  await other.pass(6000);
  assert.deepEqual(other.agent.prompts, ["停止播放音樂"]);
});

test("小模型還在讀的時候說「停」：那件事不做，慢的小模型也不會擋住下一件", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...teacherSays(3500, ["停"]), ...asks(6000, "把音量調小", "b")]);
  t.reader.answer = ({ words }) => (words === "畫一個三角形" ? new Promise(() => {}) : Promise.resolve({ kind: "command", text: words }));
  await t.pass(9500);
  assert.deepEqual(t.agent.prompts, ["把音量調小"]);
  assert.equal(t.agent.cancelCalls, 0);
  assert.deepEqual(t.call.said, [{ text: "停掉了：已經停下來了。還沒有做任何一步。", delegation: "a" }]);
  assert.deepEqual(t.reader.got.at(-1)!.before, []);
});

test("不在通話中時，選單的「全部停止」有用，用對話框說做到哪裡；沒有事時什麼都不做", async () => {
  const t = await inCall(TWO);
  await t.pass(7000);
  t.agent.narrate("正在畫第一條線。");
  t.buddy.click();
  t.buddy.stopAll!();
  await flush();
  assert.equal(t.agent.cancelCalls, 1);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形"]);
  assert.equal(t.view.state, "idle");
  assert.equal(t.view.bubble, `${STOPPED_AT}排隊的 1 件也不做了。`);
  await t.pass(10_000);
  t.buddy.stopAll!();
  await flush();
  assert.equal(t.agent.cancelCalls, 1);
  assert.equal(t.view.bubble, null);
});

test("按「全部停止」時還沒聽完的派工也不做", async () => {
  const t = await inCall([...asks(500, "把檔案刪掉", "a"), ...asks(6000, "把音量調小", "b")]);
  await t.pass(1900); // the 派工 is here, its words are not
  t.buddy.stopAll!();
  await t.pass(3000);
  assert.deepEqual(t.agent.prompts, []);
  assert.deepEqual(t.call.said, [{ text: "", delegation: "a" }]);
  await t.pass(6000);
  assert.deepEqual(t.agent.prompts, ["把音量調小"]);
});

test("說「停」以後馬上掛斷：照樣停", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...teacherSays(5000, ["停"])]);
  await t.pass(6400); // the word is here, but more words could still come
  assert.equal(t.agent.cancelCalls, 0);
  t.buddy.click();
  await flush();
  assert.equal(t.agent.cancelCalls, 1);
  assert.equal(t.view.bubble, "已經停下來了。還沒有做任何一步。");
});

// ---- 補充 ----

/** The small model calls 「改成圓形」 a 補充 to the 指令 that it finds in the list with `words`. */
function additionTo(t: Awaited<ReturnType<typeof inCall>>, words: string) {
  t.reader.answer = async (said) => {
    const to = said.commands?.find((c) => c.text.includes(words))?.id;
    return said.words === "改成圓形" && to !== undefined ? { kind: "addition", to, text: said.words } : { kind: "command", text: said.words };
  };
}
const ADDED = "這是對「畫一個三角形」的補充，不是新的指令：改成圓形";

test("指令進行中的補充：先停掉目前的步驟，再送進同一個 session，排在其他指令前面，也不問要不要換", async () => {
  const t = await inCall([...TWO, ...asks(8000, "改成圓形", "c")]);
  additionTo(t, "三角形");
  await t.pass(7000);
  t.agent.narrate("正在畫第一條線。");
  await t.pass(5000);
  assert.equal(t.agent.cancelCalls, 1);
  assert.equal(t.agent.newConversationCalls, 0);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", ADDED]);
  assert.deepEqual(t.reader.got.at(-1)!.commands, [
    { id: 1, state: "working", text: "畫一個三角形" },
    { id: 2, state: "waiting", text: "把音量調小" },
  ]);
  await t.agent.reply("圓形畫好了。");
  assert.deepEqual(t.agent.prompts.slice(2), ["把音量調小"]);
  assert.deepEqual(t.call.said.slice(2), [{ text: "", delegation: "a" }, { text: "結果：圓形畫好了。", delegation: "c" }]);
  // It belongs to the 指令, so the 指令紀錄 has no new one.
  const records = t.buddy.history();
  assert.deepEqual(records.map((r) => r.text), ["把音量調小", "畫一個三角形"]);
  assert.deepEqual(records[1].additions?.map((a) => a.text), ["改成圓形"]);
  assert.equal(records[1].result, "圓形畫好了。");
  assert.equal(records[1].error, undefined);
});

test("剛做完的指令的補充：不打斷正在做的別的指令，但是排在其他指令前面", async () => {
  const t = await inCall([...TWO, ...asks(7000, "打開瀏覽器", "c"), ...asks(10_000, "改成圓形", "d")]);
  additionTo(t, "三角形");
  await t.pass(6000);
  await t.agent.reply("三角形畫好了。");
  await t.pass(8000);
  assert.deepEqual(t.reader.got.at(-1)!.commands![0], { id: 1, state: "done", text: "畫一個三角形", result: "三角形畫好了。" });
  assert.equal(t.agent.cancelCalls, 0);
  assert.deepEqual(t.call.said.at(-1), { text: "排隊：這件事在等前面那件事做完，前面還有 1 件。", delegation: "d" });
  assert.equal(t.view.bubble, "通話中 0:14｜把音量調小｜等前面那件事：改成圓形（後面還有 1 件）");
  await t.agent.reply("音量調小了。");
  await t.agent.reply("圓形畫好了。");
  await t.agent.reply("打開了。");
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", "把音量調小", ADDED, "打開瀏覽器"]);
  assert.deepEqual(t.buddy.history().map((r) => r.text), ["打開瀏覽器", "把音量調小", "畫一個三角形"]);
});

test("補充還在給小模型讀時，前一個指令做完了：下一個指令等補充先做", async () => {
  const t = await inCall([...TWO, ...asks(7000, "改成圓形", "c")]);
  additionTo(t, "三角形");
  const { answer } = t.reader;
  t.reader.answer = async (said) => {
    if (said.words === "改成圓形") await new Promise<void>((done) => t.clock.setTimeout(done, 3000));
    return answer(said);
  };
  await t.pass(11_000);
  await t.agent.reply("三角形畫好了。");
  assert.deepEqual(t.agent.prompts, ["畫一個三角形"]);
  await t.pass(3000);
  assert.equal(t.agent.cancelCalls, 0);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", ADDED]);
});

test("還在排隊的指令的補充：和它一起做，不打斷別的指令", async () => {
  const t = await inCall([...asks(500, "打開瀏覽器", "a"), ...asks(4000, "畫一個三角形", "b"), ...asks(8000, "改成圓形", "c")]);
  additionTo(t, "三角形");
  await t.pass(12_000);
  await t.agent.reply("打開了。");
  assert.equal(t.agent.cancelCalls, 0);
  assert.deepEqual(t.agent.prompts, ["打開瀏覽器", `畫一個三角形\n${ADDED}`]);
  await t.agent.reply("圓形畫好了。");
  assert.deepEqual(t.call.said.slice(1), [
    { text: "", delegation: "c" }, { text: "結果：打開了。", delegation: "a" }, { text: "結果：圓形畫好了。", delegation: "b" },
  ]);
  assert.equal(t.buddy.history().length, 2);
});

test("停掉的指令也可以補充；小模型說的指令不存在時，當成新指令", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...teacherSays(4000, ["停"]), ...asks(7000, "改成圓形", "c")]);
  additionTo(t, "三角形");
  await t.pass(11_000);
  assert.deepEqual(t.reader.got.at(-1)!.commands, [{ id: 1, state: "stopped", text: "畫一個三角形" }]);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", ADDED]);
  const [record] = t.buddy.history();
  assert.equal(record.error, undefined);
  assert.equal(record.finishedAt, undefined);

  const unknown = await inCall([...asks(500, "改成圓形", "a")]);
  unknown.reader.answer = async () => ({ kind: "addition", to: 7, text: "改成圓形" });
  await unknown.pass(4000);
  assert.deepEqual(unknown.agent.prompts, ["改成圓形"]);
  assert.equal(unknown.buddy.history().length, 1);
});

test("補充以後說「停」：補充和原來的指令一起停", async () => {
  const t = await inCall([...TWO, ...asks(8000, "改成圓形", "c"), ...teacherSays(12_000, ["停"])]);
  additionTo(t, "三角形");
  // Claude Code needs a long time to stop, so the 補充 still waits when the teacher says 「停」.
  let stopped = () => {};
  const cancel = t.agent.cancel.bind(t.agent);
  t.agent.cancel = () => void (t.agent.cancelCalls++, (stopped = cancel));
  await t.pass(15_000);
  stopped();
  await flush();
  assert.deepEqual(t.agent.prompts, ["畫一個三角形", "把音量調小"]);
  assert.equal(texts(t.call).at(-1), "停掉了：已經停下來了。還沒有做任何一步。接著做：把音量調小");
});

/** The small model needs `ms` for these words. */
function slowFor(t: Awaited<ReturnType<typeof inCall>>, words: string, ms: number) {
  const { answer } = t.reader;
  t.reader.answer = async (said) => {
    if (said.words === words) await new Promise<void>((done) => t.clock.setTimeout(done, ms));
    return answer(said);
  };
}

test("小模型還在讀補充時說「停」：補充和原來的指令一起停；小模型說它是新指令時照樣做", async () => {
  for (const [isAddition, prompts] of [[true, ["畫一個三角形", "把音量調小"]], [false, ["畫一個三角形", "把音量調小", "改成圓形"]]] as const) {
    const t = await inCall([...TWO, ...asks(8000, "改成圓形", "c"), ...teacherSays(9600, ["停"])]);
    if (isAddition) additionTo(t, "三角形");
    slowFor(t, "改成圓形", 5000);
    await t.pass(13_000);
    assert.equal(t.agent.cancelCalls, 1);
    assert.equal(texts(t.call).at(-1), "停掉了：已經停下來了。還沒有做任何一步。接著做：把音量調小");
    await t.pass(4000);
    await t.agent.reply("音量調小了。");
    assert.deepEqual(t.agent.prompts, prompts);
    if (isAddition) {
      assert.deepEqual(t.call.said.filter((s) => s.delegation === "c"), [{ text: "", delegation: "c" }]);
      assert.deepEqual(t.buddy.history().map((r) => r.text), ["把音量調小", "畫一個三角形"]);
    }
  }
});

test("只有一個指令時，小模型還在讀補充就說「停」：不說接著做那個補充", async () => {
  const t = await inCall([...asks(500, "畫一個三角形", "a"), ...asks(5000, "改成圓形", "c"), ...teacherSays(6600, ["停"])]);
  additionTo(t, "三角形");
  slowFor(t, "改成圓形", 5000);
  await t.pass(14_000);
  assert.deepEqual(t.agent.prompts, ["畫一個三角形"]);
  assert.deepEqual(texts(t.call), ["停掉了：已經停下來了。還沒有做任何一步。", ""]);
});

test("補充的補充：前一個補充還在讀，後一個照樣送進同一個指令，排在其他指令前面", async () => {
  const t = await inCall([...TWO, ...asks(8000, "改成圓形", "c"), ...asks(10_500, "改成紅色", "d")]);
  t.reader.answer = async (said) => {
    const find = (words: string) => said.commands?.find((c) => c.text.includes(words))?.id ?? -1;
    if (said.words === "改成圓形") return { kind: "addition", to: find("三角形"), text: said.words };
    if (said.words === "改成紅色") return { kind: "addition", to: find("改成圓形"), text: said.words };
    return { kind: "command", text: said.words };
  };
  slowFor(t, "改成圓形", 4000);
  await t.pass(16_000);
  assert.equal(t.agent.cancelCalls, 1);
  await t.agent.reply("好了。");
  await t.agent.reply("好了。");
  const red = "這是對「畫一個三角形；改成圓形」的補充，不是新的指令：改成紅色";
  // The first 補充 can be at work already when the second one is read. Both go before the other 指令.
  assert.equal(t.agent.prompts.join("\n"), ["畫一個三角形", ADDED, red, "把音量調小"].join("\n"));
  const records = t.buddy.history();
  assert.deepEqual(records.map((r) => r.text), ["把音量調小", "畫一個三角形"]);
  assert.deepEqual(records[1].additions?.map((a) => a.text), ["改成圓形", "改成紅色"]);
});

test("重複的口令照樣是口令；中間有別的話就不是；別種口令不能混在一起", async () => {
  for (const [command, yes, no] of [
    [STOP, ["停停停", "停！停！", "夥伴，停，停下來", "停吧，請停", "stop stop", "算了算了"], ["停止播放音樂", "停，停止播放音樂", "停停看", "停掛斷"]],
    [STOP_ALL, ["全部停！全部停！"], ["全部停在第一頁"]],
    [HANG_UP, ["掛斷掛斷", "先這樣，先這樣"], ["先這樣做", "掛斷，先這樣做"]],
  ] as const) {
    for (const words of yes) assert.ok(command.find(words), words);
    for (const words of no) assert.equal(command.find(words), null, words);
  }
  // A repeat of another command can mean two times, for example 「下一頁，下一頁」.
  assert.equal(fixedPhrases(["下一頁"]).find("下一頁，下一頁"), null);
  for (const [words, cancels] of [["停！停！", 1], ["停，停止播放音樂", 0]] as const) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...teacherSays(5000, [words])]);
    await t.pass(9000);
    assert.equal(t.agent.cancelCalls, cancels, words);
  }
});

// ---- 小模型、選單 ----

test("router 的小模型：看得到最近的指令，可以回答這是哪一個的補充；沒有說是哪一個時是失敗", async () => {
  let reply = '{"kind":"addition","to":2,"text":"改成圓形"}';
  const bodies: { messages: { content: string }[] }[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  }) as typeof globalThis.fetch;
  const reader = new RouterDispatchReader({ baseUrl: "https://router.test", apiKey: () => "k", fetch });
  const said: DispatchWords = { words: "改成圓形", before: [], commands: [{ id: 2, state: "working", text: "畫一個三角形" }] };
  assert.deepEqual(await reader.read(said), { kind: "addition", to: 2, text: "改成圓形" });
  assert.deepEqual(JSON.parse(bodies[0].messages[1].content), said);
  for (reply of ['{"kind":"addition","text":"改成圓形"}', '{"kind":"addition","to":9,"text":"改成圓形"}', '{"kind":"addition","to":2,"text":" "}'])
    await assert.rejects(reader.read(said), /router 的派工回覆沒有指令/);
});

test("「全部停止」只在新版的選單；舊版的選單不變", () => {
  const noop = () => {};
  const actions = { openSettings: noop, setPrivacyMode: noop, newConversation: noop, quit: noop };
  const labels = (extra: { stopAll?: () => void }) => buddyMenu({ ...actions, ...extra }, false).map((i) => i.label);
  assert.deepEqual(labels({}), ["設定", "隱私模式", "開新對話", undefined, "結束"]);
  let stopped = 0;
  const stopAll = () => void stopped++;
  assert.deepEqual(labels({ stopAll }), ["全部停止", "設定", "隱私模式", "開新對話", undefined, "結束"]);
  buddyMenu({ ...actions, stopAll }, false)[0].click!({ checked: false });
  assert.equal(stopped, 1);
  const { ports } = makeCallFakes();
  assert.equal(createBuddy(false, ports).stopAll, undefined);
});
