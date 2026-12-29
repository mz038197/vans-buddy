// 結尾口令 from the settings (VC-63): changed words apply to the next 聽寫. Tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TeamBuddy } from "../core/team-buddy";
import { makeCallFakes } from "./fake-call";
import { audio } from "./fakes";

/** The teacher holds the 喚醒鍵, says `said`, and releases it. */
async function speak(buddy: TeamBuddy, f: ReturnType<typeof makeCallFakes>, said: string) {
  f.say(said);
  buddy.wakeKeyDown();
  f.clock.advance(2000);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

test("修改結尾口令後，下一次聽寫就用新的說法；清空的口令關閉", async () => {
  const f = makeCallFakes();
  const buddy = new TeamBuddy(f.ports);
  buddy.heardWordsChanged({ endPhrases: { send: ["發送", "傳出去"], newLine: [], clear: ["清掉"] } });
  await speak(buddy, f, "今天的作業是第三章，傳出去。");
  await speak(buddy, f, "第一點 換行");
  assert.deepEqual(f.pasted, ["今天的作業是第三章", "第一點 換行"]);
  assert.deepEqual(f.pasteEnds, ["enter", null]);
});
