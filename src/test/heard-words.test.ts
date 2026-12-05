// 呼叫詞 and 結尾口令 from the settings (VC-63): changed words apply to the next listening. Tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, makeFakes } from "./fakes";

/** Click, speak, 說完自動結束, then deliver the audio. */
async function speak(buddy: Buddy, f: ReturnType<typeof makeFakes>, said: string) {
  f.say(said);
  buddy.click();
  f.clock.advance(2000);
  buddy.speechEnded();
  await buddy.recorded(audio());
}

test("修改呼叫詞後，下一次聽取就用新的呼叫詞，舊的呼叫詞變成聽寫", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["小助手"], endPhrases: { send: ["送出"], newLine: ["換行"], clear: ["清掉"] } });
  await speak(buddy, f, "小助手，把 LINE 關掉");
  assert.deepEqual(f.agent.prompts, ["把 LINE 關掉"]);
  await speak(buddy, f, "夥伴，你好");
  assert.deepEqual(f.pasted, ["夥伴，你好"]);
  assert.deepEqual(f.agent.prompts, ["把 LINE 關掉"]);
});

test("修改結尾口令後，下一次聽取就用新的說法；清空的口令關閉", async () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.heardWordsChanged({ callWords: ["夥伴"], endPhrases: { send: ["發送", "傳出去"], newLine: [], clear: ["清掉"] } });
  await speak(buddy, f, "今天的作業是第三章，傳出去。");
  await speak(buddy, f, "第一點 換行");
  assert.deepEqual(f.pasted, ["今天的作業是第三章", "第一點 換行"]);
  assert.deepEqual(f.pasteEnds, ["enter", null]);
});
