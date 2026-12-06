// 夥伴語言 (VC-69): the transcription uses the 夥伴語言 of the listening. Tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, flush, makeFakes } from "./fakes";

const windows = [{ process: "LINE", title: "LINE" }];

/** Click, speak for 2 s, 說完自動結束, then deliver the audio. */
async function speak(buddy: Buddy, f: ReturnType<typeof makeFakes>) {
  buddy.click();
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
}

test("預設夥伴語言是繁體中文：轉錄請求帶 zh-TW，提示詞用繁體中文寫，有呼叫詞和視窗名稱", async () => {
  const f = makeFakes({ transcript: "今天的作業", windows });
  const buddy = new Buddy(f.ports);
  await speak(buddy, f);
  const req = f.transcribeCalls[0]!;
  assert.equal(req.language, "zh-TW");
  assert.match(req.prompt, /繁體中文/);
  assert.match(req.prompt, /「夥伴」/);
  assert.match(req.prompt, /LINE/);
});

test("夥伴語言改成 English：下一次聽取的轉錄請求帶 en，提示詞用英文寫，呼叫詞和視窗名稱照原樣放進去", async () => {
  const f = makeFakes({ transcript: "homework for today", windows });
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["buddy"], endPhrases: { send: ["send"], newLine: [], clear: [] } });
  buddy.languageChanged("en");
  await speak(buddy, f);
  const req = f.transcribeCalls[0]!;
  assert.equal(req.language, "en");
  assert.match(req.prompt, /English/);
  assert.doesNotMatch(req.prompt, /\p{Script=Han}/u);
  assert.match(req.prompt, /"buddy"/);
  assert.match(req.prompt, /LINE/);
  assert.deepEqual(f.pasted, ["homework for today"]);
});

test("聽取進行中改夥伴語言：這次聽取維持開始時的語言，下一次聽取才換", async () => {
  const f = makeFakes({ transcript: "今天的作業", windows });
  const buddy = new Buddy(f.ports);
  buddy.click();
  buddy.languageChanged("en");
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
  assert.equal(f.transcribeCalls[0]!.language, "zh-TW");
  assert.match(f.transcribeCalls[0]!.prompt, /繁體中文/);

  await speak(buddy, f);
  assert.equal(f.transcribeCalls[1]!.language, "en");
  assert.match(f.transcribeCalls[1]!.prompt, /English/);
});

/** A 夥伴 with Claude Code ready. The teacher says `said.transcript` at each speak(). */
async function readyBuddy(transcript: string) {
  const agent = new FakeAgent();
  const said = { transcript, agent };
  const f = makeFakes(said);
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await agent.ready();
  await started;
  return { f, buddy, agent, said };
}

test("預設夥伴語言是繁體中文：指令帶著繁體中文送給 Claude Code", async () => {
  const { f, buddy, agent } = await readyBuddy("夥伴，畫一隻貓");
  void speak(buddy, f);
  await flush();
  assert.deepEqual(agent.prompts, ["畫一隻貓"]);
  assert.deepEqual(agent.promptLanguages, ["zh-TW"]);
});

test("指令進行中改夥伴語言：這個指令維持開始時的語言，下一個指令才用新的語言", async () => {
  const { f, buddy, agent, said } = await readyBuddy("夥伴，畫一隻貓");
  void speak(buddy, f);
  await flush();
  buddy.languageChanged("en");
  await agent.reply("畫好了。");
  said.transcript = "夥伴，把小畫家關掉";
  void speak(buddy, f);
  await flush();
  assert.deepEqual(agent.prompts, ["畫一隻貓", "把小畫家關掉"]);
  assert.deepEqual(agent.promptLanguages, ["zh-TW", "en"]);
});
