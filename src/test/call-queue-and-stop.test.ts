// 新版（通話）: 「停」, 「全部停」 and the menu (VC-343). The test plays the 大腦, with `agent` as the 組長.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import { fixedPhrases, HANG_UP, STOP, STOP_ALL } from "../core/fixed-phrases";
import { buddyMenu } from "../main/menu";
import { delegation, frontSays, inAnyOrder, makeCallFakes, teacherSays, type TimedEvent } from "./fake-call";
import { FakeLead } from "./fake-lead";
import { flush } from "./fakes";

/** The 新版 in a 通話 that is connected now, and that gets the events of `script`. */
async function inCall(script: TimedEvent[] = [], { ready = true } = {}) {
  const agent = new FakeLead();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  agent.leads(buddy);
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

// ---- 「停」 ----

const STOPPED_AT = "已經停下來了。停在這一步：正在畫第一條線。";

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

test("「停」的字很亂、順序不固定時，照樣只停一次，也不會變成別的指令", async () => {
  for (const pieces of [["夥伴停"], ["夥伴", ",停"], ["。夥伴", "停"], ["全", "部停"]])
    for (let seed = 1; seed <= 8; seed++) {
      const stop = inAnyOrder([...teacherSays(6000, pieces), ...delegation(7500, "stop")], seed, 500);
      const t = await inCall([...asks(500, "畫一個三角形", "a"), ...stop]);
      await t.pass(12_000);
      assert.equal(t.agent.cancelCalls, 1, `${pieces} ${seed}`);
      // The 組長 can get the word itself, after the notice of the stop.
      assert.deepEqual(t.agent.prompts.filter((words) => !/停$/.test(words)), ["畫一個三角形"], `${pieces} ${seed}`);
      assert.equal(t.agent.notices.length, 1, `${pieces} ${seed}`);
      assert.deepEqual(t.call.said.filter((s) => s.delegation === "stop"), [{ text: "", delegation: "stop" }], `${pieces} ${seed}`);
    }
});

test("前台自己說過「停」時，它的回音不會停掉指令；老師打斷前台說的「停」照樣有用", async () => {
  for (const [front, cancels] of [["好，我停一下再說", 0], ["正在畫第一條線，請等一下", 1]] as const) {
    const t = await inCall([...asks(500, "畫一個三角形", "a"), ...frontSays(5000, front), ...teacherSays(5350, [cancels ? "停" : "停一下"])]);
    await t.pass(9000);
    assert.equal(t.agent.cancelCalls, cancels, front);
  }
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

// ---- 選單 ----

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
