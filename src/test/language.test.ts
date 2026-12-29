// 夥伴語言 (VC-69): the transcription uses the 夥伴語言 of the listening. Tested at the 夥伴核心 with fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TeamBuddy } from "../core/team-buddy";
import { makeCallFakes } from "./fake-call";
import { audio } from "./fakes";

const windows = [{ process: "LINE", title: "LINE" }];

/** Hold the 喚醒鍵, speak for 2 s, release it, then deliver the audio. */
async function speak(buddy: TeamBuddy, f: ReturnType<typeof makeCallFakes>) {
  buddy.wakeKeyDown();
  f.clock.advance(2000);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
}

test("預設夥伴語言是繁體中文：轉錄請求帶 zh-TW，提示詞用繁體中文寫，有視窗名稱", async () => {
  const f = makeCallFakes({ transcript: "今天的作業", windows });
  const buddy = new TeamBuddy(f.ports);
  await speak(buddy, f);
  const req = f.transcribeCalls[0]!;
  assert.equal(req.language, "zh-TW");
  assert.match(req.prompt, /繁體中文/);
  assert.match(req.prompt, /LINE/);
});

test("夥伴語言改成 English：下一次聽寫的轉錄請求帶 en，提示詞用英文寫，視窗名稱照原樣放進去", async () => {
  const f = makeCallFakes({ transcript: "homework for today", windows });
  const buddy = new TeamBuddy(f.ports);
  buddy.languageChanged("en");
  await speak(buddy, f);
  const req = f.transcribeCalls[0]!;
  assert.equal(req.language, "en");
  assert.match(req.prompt, /English/);
  assert.doesNotMatch(req.prompt, /\p{Script=Han}/u);
  assert.match(req.prompt, /LINE/);
  assert.deepEqual(f.pasted, ["homework for today"]);
});

test("聽寫進行中改夥伴語言：這次聽寫維持開始時的語言，下一次聽寫才換", async () => {
  const f = makeCallFakes({ transcript: "今天的作業", windows });
  const buddy = new TeamBuddy(f.ports);
  buddy.wakeKeyDown();
  buddy.languageChanged("en");
  f.clock.advance(2000);
  buddy.wakeKeyUp();
  await buddy.recorded(audio());
  assert.equal(f.transcribeCalls[0]!.language, "zh-TW");
  assert.match(f.transcribeCalls[0]!.prompt, /繁體中文/);

  await speak(buddy, f);
  assert.equal(f.transcribeCalls[1]!.language, "en");
  assert.match(f.transcribeCalls[1]!.prompt, /English/);
});

test("轉錄的 prompt 附上目前視窗的程式名稱與短標題", async () => {
  const f = makeCallFakes({
    transcript: "切到 PowerPoint",
    windows: [
      { process: "chrome", title: "教學儀表板 - 智慧題庫 - Google Chrome" },
      { process: "POWERPNT", title: "第五週 CNN.pptx - PowerPoint" },
    ],
  });
  await speak(new TeamBuddy(f.ports), f);
  const { prompt } = f.transcribeCalls[0]!;
  for (const word of ["chrome", "教學儀表板", "POWERPNT", "第五週 CNN.pptx"]) assert.ok(prompt.includes(word), word);
  assert.ok(!prompt.includes("Google Chrome"), "只放短標題");
});

test("讀不到視窗清單時仍然轉錄", async () => {
  const f = makeCallFakes({ transcript: "今天的作業" });
  f.ports.windows.list = async () => { throw new Error("powershell 掛了"); };
  await speak(new TeamBuddy(f.ports), f);
  assert.deepEqual(f.pasted, ["今天的作業"]);
});
