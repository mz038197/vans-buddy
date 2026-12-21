// 新版（通話）: a 派工 goes from the words of the teacher to the 大腦, and the 前台 says the result (VC-342). In a messy 假通話.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBuddy } from "../core/buddy-core";
import type { BuddyLanguage } from "../core/language";
import type { AgentPort, Dispatch } from "../core/ports";
import { AcpAgent } from "../main/acp";
import { buddyFolderPaths, ensureBuddyFolder } from "../main/buddy-folder";
import { RouterDispatchReader } from "../main/dispatch-reader";
import { LiveCalls, type CallPage } from "../main/live-call";
import { loggedAgent } from "../main/logged-agent";
import { BUDDY_RULES, CALL_RULES, ensureWorkspace } from "../main/workspace";
import { delegation, frontSays, frontSaysWithEcho, inAnyOrder, makeCallFakes, MESSY, sound, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, flush } from "./fakes";

const SAY_AGAIN = "我沒有聽清楚，請再說一次。";
const MAYBE_AGAIN = "前一件事我收到了，不用再說。如果是別的事，請再說一次。";

/** The 新版 in a 通話 that is connected now, and that gets the events of `script`. The test plays the 大腦 with `agent`. */
async function inCall(script: TimedEvent[] = [], { ready = true, language = "zh-TW" as BuddyLanguage } = {}) {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  buddy.languageChanged(language);
  void buddy.start();
  await flush();
  if (ready) await agent.ready();
  /** Let time pass in small steps, so that the answers of the fakes can come in between. */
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
const said = (startMs: number, ...pieces: string[]) => teacherSays(startMs, pieces);

// ---- 整條走通 ----

test("老師說一件事：大腦收到整理好的指令，前台念旁白，真的做完才念結果；指令紀錄有老師的話、步驟和結果", async () => {
  const t = await inCall(MESSY.blanksAndPieces);
  t.reader.answer = async () => ({ kind: "command", text: "打開「水果簡報」。" });
  await t.pass(5000);
  assert.deepEqual(t.reader.got, [{ words: "夥伴，幫我打開水果簡報", before: [] }]);
  assert.deepEqual(t.agent.prompts, ["打開「水果簡報」。"]);
  assert.deepEqual(t.call.said, []);
  t.agent.step("find_files");
  t.agent.narrate("正在打開水果簡報。");
  t.agent.step("open_file");
  assert.equal(t.view.state, "in-call");
  assert.equal(t.view.bubble, "通話中 0:05｜正在打開水果簡報。");
  await t.agent.reply("水果簡報打開了。");
  assert.deepEqual(t.call.said, [
    { text: "還在做：正在打開水果簡報。", delegation: "work-3400" },
    { text: "結果：水果簡報打開了。", delegation: "work-3400" },
  ]);
  assert.equal(t.view.bubble, "通話中 0:05｜水果簡報打開了。");
  const [record] = t.buddy.history();
  assert.equal(record.text, "夥伴，幫我打開水果簡報");
  assert.deepEqual(record.entries.map((e) => (e.kind === "step" ? e.title : e.text)), ["find_files", "正在打開水果簡報。", "open_file"]);
  assert.equal(record.result, "水果簡報打開了。");
  await t.pass(5000);
  assert.equal(t.view.bubble, "通話中 0:10");
  assert.deepEqual(t.spoken, [], "no computer voice");
});

test("前台說「好」，甚至自己說「做好了」，都不算做完", async () => {
  const t = await inCall([...MESSY.blanksAndPieces, ...frontSays(4200, "好。"), ...frontSays(5500, "水果簡報打開了。")]);
  await t.pass(8000);
  assert.equal(t.view.bubble, "通話中 0:08｜夥伴，幫我打開水果簡報");
  const [record] = t.buddy.history();
  assert.equal(record.finishedAt, undefined);
  assert.equal(record.result, undefined);
  assert.deepEqual(t.call.said, []);
});

test("大腦失敗時，前台說沒有做成和原因，指令紀錄也有；下一個指令照樣可以做", async () => {
  const t = await inCall([...MESSY.blanksAndPieces, ...said(8000, "把音量調小"), ...delegation(9200)]);
  await t.pass(5000);
  await t.agent.fail("Claude Code 已結束（代碼 1）");
  assert.deepEqual(t.call.said, [{ text: "沒有做成：Claude Code 出錯：Claude Code 已結束（代碼 1）", delegation: "work-3400" }]);
  assert.equal(t.buddy.history()[0].error, "Claude Code 出錯：Claude Code 已結束（代碼 1）");
  await t.pass(6000);
  assert.equal(t.agent.prompts.at(-1), "把音量調小");
});

test("最後一步失敗而且大腦沒有說原因時，不說完成；後來的步驟成功時，照樣是完成", async () => {
  for (const [again, want] of [[false, "沒有做成：有一步沒有做成，也沒有說明原因。"], [true, "結果：完成了。"]] as const) {
    let finish = (_: string) => {};
    const t = await inCall(MESSY.blanksAndPieces);
    t.ports.agent.prompt = (_text, progress) => {
      progress.onStep({ title: "open_file" });
      progress.onStepFailed?.({ title: "open_file" });
      if (again) progress.onStep({ title: "open_file" });
      return new Promise((resolve) => (finish = resolve));
    };
    await t.pass(5000);
    finish("");
    await flush();
    assert.deepEqual(t.call.said.map((s) => s.text), [want]);
  }
});

test("第二個指令等第一個做完才給大腦，不會蓋掉它", async () => {
  const t = await inCall([...said(500, "打開小畫家"), ...delegation(1500), ...said(4000, "把音量調小"), ...delegation(5000)]);
  await t.pass(8000);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
  await t.agent.reply("小畫家打開了。");
  assert.deepEqual(t.agent.prompts, ["打開小畫家", "把音量調小"]);
  await t.agent.reply("音量調小了。");
  assert.deepEqual(t.call.said, [
    { text: "排隊：這件事在等前面那件事做完，前面還有 1 件。", delegation: "work-5000" },
    { text: "結果：小畫家打開了。", delegation: "work-1500" },
    { text: "結果：音量調小了。", delegation: "work-5000" },
  ]);
});

// ---- 從派工到字 ----

test("字比派工晚到時照樣做，也不先問老師", async () => {
  const t = await inCall(MESSY.lateWords);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["夥伴，把音量調小"]);
  assert.deepEqual(t.call.said, []);
});

test("派工沒有字：等 2 秒後前台請老師再說一次，不送給大腦，也不說做好了；老師再說就做", async () => {
  const t = await inCall([...MESSY.noWords, ...said(8000, "打開小畫家"), ...delegation(9000)]);
  await t.pass(4400);
  assert.deepEqual(t.call.said, []);
  await t.pass(200);
  assert.deepEqual(t.call.said, [{ text: SAY_AGAIN, delegation: "work-2500" }]);
  assert.deepEqual(t.agent.prompts, []);
  assert.deepEqual(t.buddy.history(), []);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
});

test("同一句話有兩個派工：只做一次，第二個派工前台不多說", async () => {
  for (let seed = 0; seed <= 12; seed++) {
    const t = await inCall(seed ? inAnyOrder(MESSY.twoDelegations, seed) : MESSY.twoDelegations);
    await t.pass(8000);
    await t.agent.reply("燈箱關掉了。");
    await t.pass(3000);
    assert.deepEqual(t.agent.prompts, ["夥伴，把燈箱關掉"], `seed ${seed}`);
    assert.deepEqual(t.call.said.map((s) => s.text).sort(), ["", "結果：燈箱關掉了。"], `seed ${seed}`);
  }
});

test("同一個派工事件來兩次，也只做一次", async () => {
  const t = await inCall([...said(500, "打開小畫家"), ...delegation(1800, "a"), ...delegation(4000, "a")]);
  await t.pass(9000);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
  assert.deepEqual(t.call.said, []);
});

test("老師真的說兩次一樣的話，就做兩次", async () => {
  const t = await inCall([...said(500, "往下捲"), ...delegation(1300), ...said(3500, "往下捲"), ...delegation(4300)]);
  await t.pass(7000);
  await t.agent.reply("捲好了。");
  assert.deepEqual(t.agent.prompts, ["往下捲", "往下捲"]);
});

test("事件的順序不固定時，每一件事都只做一次，順序也對", async () => {
  const script = [...said(500, "夥伴，打開", "小畫家"), ...delegation(2300), ...said(6000, "把音量", "調小"), ...delegation(7300)];
  for (let seed = 1; seed <= 20; seed++) {
    const t = await inCall(inAnyOrder(script, seed));
    // A real model needs some time. Words that arrive in it still count, and here two pieces can arrive 1.1 seconds apart.
    t.reader.answer = ({ words }) => new Promise((resolve) => t.clock.setTimeout(() => resolve({ kind: "command", text: words }), 600));
    await t.pass(6000);
    await t.agent.reply("好了。");
    await t.pass(6000);
    assert.deepEqual(t.agent.prompts, ["夥伴，打開小畫家", "把音量調小"], `seed ${seed}`);
  }
});

test("指令的字還沒到時，不會把前一句講課當成指令；講課只放在旁邊給小模型看", async () => {
  const t = await inCall([...said(0, "我們看這張圖"), ...teacherSays(1700, ["打開小畫家"], { lateMs: 2000 }), ...delegation(2500)]);
  await t.pass(8000);
  assert.deepEqual(t.reader.got, [{ words: "打開小畫家", before: ["我們看這張圖"] }]);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
});

test("晚到的字：小模型還在整理時重新整理完整的句子；已經送出以後，不再做一次", async () => {
  const start = [...teacherSays(500, ["把燈箱"], { blanks: false }), ...delegation(1500)];
  // The rest is the same sentence (no break in the event times), but it arrives 2 seconds later.
  const rest: TimedEvent = { at: 3950, event: { type: "words", who: "teacher", text: "關掉", startMs: 950, endMs: 1250 } };
  const slow = await inCall([...start, rest]);
  let answer = (_: Dispatch) => {};
  slow.reader.answer = ({ words }) => (words === "把燈箱" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve({ kind: "command", text: words }));
  await slow.pass(5000);
  answer({ kind: "command", text: "把燈箱" });
  await slow.pass(2000);
  assert.deepEqual(slow.agent.prompts, ["把燈箱關掉"]);
  assert.equal(slow.buddy.history()[0].text, "把燈箱關掉");

  const sent = await inCall([...start, rest]);
  await sent.pass(5000);
  await sent.agent.reply("好了。");
  await sent.pass(3000);
  assert.deepEqual(sent.agent.prompts, ["把燈箱"]);

  // A second 派工 for the rest: the first part is done already, so the 前台 asks. Nothing is done twice or lost in silence.
  const asked = await inCall([...start, rest, ...delegation(4000)]);
  await asked.pass(9000);
  await asked.agent.reply("好了。");
  assert.deepEqual(asked.agent.prompts, ["把燈箱"]);
  assert.ok(asked.call.said.some((s) => s.text === SAY_AGAIN && s.delegation === "work-4000"));
});

// ---- 回音 ----

test("回音不會變成指令：前台最多問一次，不會一直問自己的回音", async () => {
  const t = await inCall([
    ...frontSaysWithEcho(500, "水果簡報打開了。"), ...delegation(2500),
    ...frontSaysWithEcho(5000, "我沒有聽清楚，請再說一次。"), ...delegation(8000),
  ]);
  await t.pass(12_000);
  assert.deepEqual(t.agent.prompts, []);
  assert.deepEqual(t.call.said, [{ text: SAY_AGAIN, delegation: "work-2500" }, { text: "", delegation: "work-8000" }]);
});

test("前台的「好」和老師的話黏在一起時，只拿掉「好」，照樣做", async () => {
  const t = await inCall([...said(500, "把音量調小"), ...frontSays(1250, "好。"), ...teacherSays(1400, ["好"]), ...delegation(1300)]);
  await t.pass(5000);
  assert.deepEqual(t.agent.prompts, ["把音量調小"]);

  // The echo comes after the 指令 went to the 大腦, and then a second 派工. The 前台 does not ask.
  const late = await inCall([...said(500, "把音量調小"), ...frontSays(1250, "好。"), ...teacherSays(1400, ["好"], { lateMs: 2500 }), ...delegation(1300), ...delegation(2400)]);
  await late.pass(7000);
  assert.deepEqual(late.agent.prompts, ["把音量調小"]);
  assert.deepEqual(late.call.said, [{ text: "", delegation: "work-2400" }]);
});

test("老師用幾乎一樣的話打斷前台：剩下的「小」不送給大腦，前台請老師再說一次", async () => {
  const t = await inCall([
    ...frontSays(1000, "把音量調大了。"), ...said(1300, "把音量調小"), ...delegation(2300),
    ...said(7000, "把音量調小"), ...delegation(8000),
  ]);
  await t.pass(6000);
  assert.deepEqual(t.reader.got, []);
  assert.deepEqual(t.call.said, [{ text: SAY_AGAIN, delegation: "work-2300" }]);
  await t.pass(5000);
  assert.deepEqual(t.agent.prompts, ["把音量調小"]);
  assert.deepEqual(t.reader.got, [{ words: "把音量調小", before: [] }]);
});

test("老師的話和前台的話只有幾個字一樣時，整句照樣送給大腦", async () => {
  for (const [front, startMs, words] of [
    ["正在把音量調大一點", 1400, "把燈關掉"], // 「把」 at the same time
    ["正在打開小畫家", 1500, "打開瀏覽器"],
    ["小畫家已經打開了", 2500, "打開瀏覽器"], // 0.3 s after the 前台
    ["已經把音量調大了", 2500, "把音量調小"], // the same 4 characters, but too late for an echo of them
  ] as const) {
    const endMs = startMs + words.length * 150;
    const t = await inCall([...frontSays(1000, front), ...said(startMs, words), ...delegation(endMs + 500)]);
    await t.pass(7000);
    assert.deepEqual(t.agent.prompts, [words], front);
    assert.deepEqual(t.call.said, [], front);
  }
});

test("老師的話的開頭和前台有一個字一樣，後面黏著前台的「好」：只拿掉「好」", async () => {
  const t = await inCall([...frontSays(1000, "把音量調大"), ...said(1100, "把燈關掉"), ...frontSays(1800, "好。"), ...said(1900, "好"), ...delegation(2600)]);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["把燈關掉"]);
});

test("真的回音，只有一部分、切成好幾段、晚一點或有一個字聽錯，都不會變成指令", async () => {
  for (const pieces of [["水果簡報打開了"], ["水果", "簡報", "打開了"], ["簡報打", "開"], ["打開了"], ["開了"], ["了"], ["水果檢報", "打開了"], ["隨果簡報打開囉"]])
    for (const lateMs of [0, 200, 400]) {
      const startMs = 1000 + Math.max(0, "水果簡報打開了".indexOf(pieces[0])) * 150 + lateMs;
      const t = await inCall([...frontSays(1000, "水果簡報打開了。"), ...said(startMs, ...pieces), ...delegation(3000)]);
      await t.pass(8000);
      assert.deepEqual(t.agent.prompts, [], `${pieces} ${lateMs}`);
      assert.deepEqual(t.call.said.map((s) => s.text), [SAY_AGAIN], `${pieces} ${lateMs}`);
    }
});

// ---- 沒有字的第二個派工 ----

test("第二個派工沒有字，又不像是馬上重複的：前台說前一件事收到了，並問是不是別的事", async () => {
  // 1.5 s: it can be another request without words. 2.6 s: it can also be the same sentence again.
  for (const afterMs of [1500, 2600]) {
    const t = await inCall([...said(500, "打開小畫家"), ...delegation(1500), ...delegation(1500 + afterMs), ...said(9000, "把燈關掉"), ...delegation(10_000)]);
    await t.pass(8000);
    assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
    assert.deepEqual(t.call.said, [{ text: MAYBE_AGAIN, delegation: `work-${1500 + afterMs}` }]);
    await t.agent.reply("打開了。");
    await t.pass(5000);
    assert.deepEqual(t.agent.prompts, ["打開小畫家", "把燈關掉"]);
  }
});

test("第二個沒有字的派工很晚才來，或前一句本來就沒有聽清楚：前台請老師再說一次", async () => {
  const late = await inCall([...said(500, "打開小畫家"), ...delegation(1500), ...delegation(6500)]);
  await late.pass(9000);
  assert.deepEqual(late.call.said, [{ text: SAY_AGAIN, delegation: "work-6500" }]);

  const unclear = await inCall([...frontSays(1000, "把音量調大了。"), ...said(1300, "把音量調小"), ...delegation(2300), ...delegation(4300)]);
  await unclear.pass(8000);
  assert.deepEqual(unclear.call.said, [{ text: SAY_AGAIN, delegation: "work-2300" }, { text: SAY_AGAIN, delegation: "work-4300" }]);
});

test("兩個派工都沒有字，而且幾乎同時：只問一次", async () => {
  const t = await inCall([...MESSY.noWords, ...delegation(3000)]);
  await t.pass(7000);
  assert.deepEqual(t.call.said, [{ text: SAY_AGAIN, delegation: "work-2500" }, { text: "", delegation: "work-3000" }]);
});

test("老師重複前台剛說的話，被當成回音時，前台照樣問；它自己的問題的回音不再問", async () => {
  const t = await inCall([
    ...said(500, "打開小畫家"), ...delegation(1300), ...frontSays(1500, "打開小畫家"), ...said(2350, "打開小畫家"), ...delegation(2450),
    ...frontSaysWithEcho(5500, MAYBE_AGAIN), ...delegation(10_000),
    // Much later, the same again. A question before does not make the 夥伴 silent for the rest of the 通話.
    ...frontSays(20_000, "打開小畫家"), ...said(21_000, "打開小畫家"), ...delegation(22_000),
  ]);
  await t.pass(26_000);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
  assert.deepEqual(t.call.said, [
    { text: MAYBE_AGAIN, delegation: "work-2450" }, { text: "", delegation: "work-10000" }, { text: SAY_AGAIN, delegation: "work-22000" },
  ]);
});

test("老師的指令以後，前台的回音有一個字聽錯：「好」不算在比例裡，回音不會變成第二個指令", async () => {
  for (const lateMs of [200, 300, 400]) {
    const t = await inCall([...said(500, "把燈關掉"), ...delegation(1500), ...frontSays(2000, "好，關燈了"), ...said(2000 + lateMs, "好觀燈了"), ...delegation(3500)]);
    await t.pass(7000);
    await t.agent.reply("關掉了。");
    await t.pass(1000);
    assert.deepEqual(t.agent.prompts, ["把燈關掉"], `${lateMs}`);
  }
});

test("前台的短回音黏在已經送出的指令後面：第二個派工是重複的，前台不問", async () => {
  // The sentence of the teacher ends at 1100, and the echo at 1800.
  const t = await inCall([...said(500, "把燈關掉"), ...delegation(1150), ...frontSays(1300, "馬上"), ...teacherSays(1500, ["馬上"], { lateMs: 2000 }), ...delegation(2900)]);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["把燈關掉"]);
  assert.deepEqual(t.call.said, [{ text: "", delegation: "work-2900" }]);
});

test("問題的回音過了很久才來的派工不是那個回音的：前台照樣問", async () => {
  const t = await inCall([...MESSY.noWords, ...frontSaysWithEcho(5300, SAY_AGAIN), ...delegation(9500)]);
  await t.pass(13_000);
  assert.deepEqual(t.call.said, [{ text: SAY_AGAIN, delegation: "work-2500" }, { text: SAY_AGAIN, delegation: "work-9500" }]);
});

// ---- 小模型 ----

test("小模型失敗、回空的內容或超過 8 秒時，大腦收到原文；晚到的回答不會再做一次", async () => {
  const words = "夥伴，幫我打開水果簡報";
  for (const answer of [async () => Promise.reject(new Error("router 回應 500：")), async () => ({ kind: "command" as const, text: " " })]) {
    const t = await inCall(MESSY.blanksAndPieces);
    t.reader.answer = answer;
    await t.pass(5000);
    assert.deepEqual(t.agent.prompts, [words]);
    assert.ok(!t.logLines.join().includes("水果"), "the log has no words of the teacher");
  }
  const t = await inCall(MESSY.blanksAndPieces);
  let late = (_: Dispatch) => {};
  t.reader.answer = () => new Promise((resolve) => (late = resolve));
  await t.pass(4000);
  assert.equal(t.reader.got.length, 1);
  await t.pass(7500);
  assert.deepEqual(t.agent.prompts, []);
  await t.pass(1000);
  assert.deepEqual(t.agent.prompts, [words]);
  late({ kind: "command", text: "打開水果簡報" });
  await flush();
  await t.agent.reply("打開了。");
  assert.deepEqual(t.agent.prompts, [words]);
});

function routerReply(content: string) {
  const bodies: { messages: { role: string; content: string }[] }[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  }) as typeof globalThis.fetch;
  return { bodies, reader: new RouterDispatchReader({ baseUrl: "https://router.test", apiKey: () => "k", fetch }) };
}

test("router 的小模型：送出老師的話和前面的句子，讀回新指令；也接受外面有程式碼框的 JSON", async () => {
  const r = routerReply('```json\n{"kind":"command","text":" 打開水果簡報 "}\n```');
  const heard = { words: "水果簡報", before: ["夥伴，幫我打開"] };
  assert.deepEqual(await r.reader.read(heard), { kind: "command", text: "打開水果簡報" });
  assert.deepEqual(JSON.parse(r.bodies[0].messages[1].content), heard);
  assert.match(r.bodies[0].messages[0].content, /exactly as heard/);
});

test("router 的小模型回答看不懂時是失敗，而且錯誤不含老師的話", async () => {
  for (const reply of ["打開水果簡報", '{"kind":"command"}', '{"kind":"song","text":"水果"}', '{"kind":"command","text":""}', "null", "{水果}"])
    await assert.rejects(routerReply(reply).reader.read({ words: "水果", before: [] }), (err: Error) => /^router 的派工回覆/.test(err.message) && !err.message.includes("水果"));
});

// ---- 語言 ----

test("夥伴語言是 English：前台的指示和大腦的指令都用 English，也有結果", async () => {
  const t = await inCall(MESSY.blanksAndPieces, { language: "en" });
  t.buddy.languageChanged("zh-TW"); // it applies to the next 通話
  await t.pass(5000);
  assert.deepEqual(t.agent.promptLanguages, ["en"]);
  await t.agent.reply("The fruit slides are open.");
  assert.deepEqual(t.call.said.map((s) => s.text), ["結果：The fruit slides are open."]);
  assert.match(t.call.setup.instructions, /Always speak English/);
  t.buddy.click();
  t.buddy.click();
  assert.match(t.calls.started[1].setup.instructions, /一律用台灣的繁體中文/);
  assert.doesNotMatch(t.calls.started[1].setup.instructions, /Always speak English/);
});

test("前台的指示：只回應直接對它說的話；「好」不代表做完", async () => {
  const { instructions } = (await inCall()).call.setup;
  assert.match(instructions, /只回應直接對你說的話/);
  assert.match(instructions, /「好」只代表你聽到了/);
  assert.ok(instructions.length < 20_000);
});

test("真的通話程式把前台的指示交給 router", async (t) => {
  const bodies: { path: string; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: unknown, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (init?.body) bodies.push({ path: pathname, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ data: [{ id: "live-model" }], call_id: "call-1", sdp: "answer" }));
  }) as typeof globalThis.fetch;
  const page: CallPage = { open: async () => "offer", answer: async () => {}, send: () => {}, hear: () => {}, silence: () => {}, close: () => {} };
  const clock = { now: () => Date.now(), setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (h: unknown) => clearTimeout(h as NodeJS.Timeout) };
  const calls = new LiveCalls({ baseUrl: "https://router.test", apiKey: () => "k", fetch, clock, log: () => {}, newPage: () => page, voice: () => "bailin" });
  t.after(() => calls.endAll());
  calls.start(() => {}, { instructions: "只回應老師。" });
  for (let i = 0; i < 20 && !bodies.length; i++) await flush();
  assert.equal(bodies[0].path, "/v1/live/sessions");
  assert.equal(bodies[0].body.instructions, "只回應老師。");
});

/** The connection to Claude Code of the app, with the fake ACP agent behind it. */
async function appAgent(t: TestContext, newVersion: boolean) {
  const acp = new AcpAgent({ command: process.execPath, args: [path.join(__dirname, "fake-acp-agent.js")], cwd: tmpdir() });
  t.after(() => acp.close());
  const agent: AgentPort = loggedAgent(() => {}, acp, newVersion);
  await agent.start();
  return agent;
}

test("真的連線程式：新版把夥伴語言交給 Claude Code，所以 English 有旁白和結果；舊版照舊", async (t) => {
  const run = async (newVersion: boolean) => {
    const narrations: string[] = [];
    const agent = await appAgent(t, newVersion);
    const result = await agent.prompt("draw a picture (English)", { onStep: () => {}, onNarration: (n) => void narrations.push(n) }, "en");
    return { result, narrations };
  };
  const now = await run(true);
  assert.equal(now.result, "Done. The 長方形 is red.");
  assert.ok(now.narrations.length > 0);
  const old = await run(false);
  assert.notEqual(old.result, now.result);
});

// ---- Claude Code 還沒準備好 ----

test("Claude Code 還沒準備好也能通話：前台說還在準備，準備好再做", async () => {
  const t = await inCall(MESSY.blanksAndPieces, { ready: false });
  assert.equal(t.view.state, "in-call");
  await t.pass(6000);
  assert.deepEqual(t.call.said, [{ text: "我還在準備，請稍等一下。", delegation: "work-3400" }]);
  assert.deepEqual(t.agent.prompts, []);
  await t.agent.ready();
  assert.deepEqual(t.agent.prompts, ["夥伴，幫我打開水果簡報"]);
  await t.agent.reply("打開了。");
  assert.deepEqual(t.call.said.at(-1), { text: "結果：打開了。", delegation: "work-3400" });
});

test("Claude Code 不能啟動時，前台說沒有做成和原因，後面的派工也一樣", async () => {
  const t = await inCall([...MESSY.blanksAndPieces, ...said(8000, "把音量調小"), ...delegation(9000)], { ready: false });
  await t.pass(6000);
  await t.agent.failStart("Claude 還沒登入。");
  const failed = "沒有做成：Claude Code 連線失敗：Claude 還沒登入。";
  assert.deepEqual(t.call.said.slice(1), [{ text: failed, delegation: "work-3400" }]);
  await t.pass(6000);
  assert.deepEqual(t.call.said.at(-1), { text: failed, delegation: "work-9000" });
  assert.deepEqual(t.agent.prompts, []);
});

test("不在通話中時看得到準備中；準備好就回到待命", async () => {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent });
  void createBuddy(true, f.ports).start();
  await flush();
  assert.equal(f.view.state, "starting");
  await agent.ready();
  assert.equal(f.view.state, "idle");
});

// ---- 通話結束 ----

test("掛斷以後大腦繼續做，用對話框顯示結果，不再請舊的通話說話", async () => {
  const t = await inCall(MESSY.blanksAndPieces);
  await t.pass(5000);
  t.buddy.click();
  assert.equal(t.view.state, "processing");
  assert.equal(t.view.bubble, "夥伴，幫我打開水果簡報");
  await t.agent.reply("水果簡報打開了。");
  assert.equal(t.view.state, "idle");
  const waits = "關於「夥伴，幫我打開水果簡報」：水果簡報打開了。";
  assert.equal(t.view.bubble, waits);
  assert.equal(t.agent.cancelCalls, 0);
  assert.deepEqual(t.call.said, []);
  await t.pass(5000);
  assert.equal(t.view.bubble, waits); // a 待回報 stays until the next 通話 (VC-347)
});

test("前一次通話的指令在新的通話中做完：新的前台說結果，但是不用舊的派工編號", async () => {
  const t = await inCall(MESSY.blanksAndPieces);
  await t.pass(5000);
  t.calls.plan = { connectMs: 1700 };
  t.buddy.click();
  t.buddy.click();
  t.agent.narrate("正在打開。"); // not connected yet
  await t.pass(1700);
  await t.agent.reply("水果簡報打開了。");
  assert.deepEqual(t.call.said, []);
  assert.deepEqual(t.calls.started[1].said, [{ text: "結果：水果簡報打開了。" }]);
});

test("派工的字還沒到齊就掛斷：不做一半的話，對話框說沒有做；說「掛斷」的派工不算", async () => {
  const t = await inCall(MESSY.blanksAndPieces);
  await t.pass(3500);
  t.buddy.click();
  assert.equal(t.view.state, "idle");
  assert.equal(t.view.bubble, "最後那句話沒有聽完，所以沒有做。");
  await t.pass(9000);
  assert.equal(t.view.bubble, null);
  assert.deepEqual(t.agent.prompts, []);

  const hangUp = await inCall([...said(500, "夥伴，掛斷"), ...delegation(1800)]);
  await hangUp.pass(6000);
  assert.equal(hangUp.call.endCalls, 1);
  assert.equal(hangUp.view.bubble, null);
  assert.deepEqual(hangUp.agent.prompts, []);
});

test("每一種亂的通話：沒有派工就不做事，有派工也最多做一次", async () => {
  for (const [name, script] of Object.entries(MESSY))
    for (const seed of [1, 2, 3]) {
      const t = await inCall(inAnyOrder([...script, ...sound("teacher", 0, 400)], seed));
      await t.pass(9000);
      const work = script.filter(({ event }) => event.type === "delegation").length;
      assert.ok(t.buddy.history().length <= Math.min(work, 1), `${name} ${seed}`);
    }
});

// ---- 規則檔 ----

test("新版關著時，規則檔和以前一模一樣", (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = buddyFolderPaths(home);
  ensureBuddyFolder(folder, path.join(home, "none"));
  const file = path.join(folder.workspace, "CLAUDE.md");
  // The hash of the file before the 新版 (commit 3170581).
  assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), "a76b44ec5bc5273ba6da6fc96a9c2bd420dfcc382bdd9c711ec6096c6fe684b2");
  ensureWorkspace(folder.workspace, CALL_RULES);
  assert.equal(readFileSync(file, "utf8"), CALL_RULES);
});

test("新版的規則檔：話由前台念，找不到時說出找的名稱；其他的規則不變", () => {
  assert.doesNotMatch(CALL_RULES, /電腦語音|夥伴會用語音念|夥伴會一邊念/);
  assert.match(CALL_RULES, /你的旁白、結果和問題，都由前台念給老師聽/);
  assert.match(CALL_RULES, /這句話由前台念給老師聽/);
  assert.match(CALL_RULES, /前台會念旁白/);
  assert.match(CALL_RULES, /前台會念給老師聽/);
  assert.match(CALL_RULES, /找不到檔案、程式或其他名稱時，結果要說出你找的名稱/);
  const headings = (rules: string) => rules.match(/^## .*$/gm);
  assert.deepEqual(headings(CALL_RULES), headings(BUDDY_RULES));
});
