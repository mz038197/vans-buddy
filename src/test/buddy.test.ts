import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, makeFakes } from "./fakes";

test("點一下圖案就開始聽取，並播放開始提示音", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.click();
  assert.equal(f.view.state, "listening");
  assert.deepEqual(f.log, ["recorder:start", "cue:start"]);
});

test("再點一下結束聽取：播放結束提示音、轉錄，對話框顯示聽到的文字", async () => {
  const f = makeFakes({ transcript: "夥伴，把 LINE 關掉" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(2000);
  buddy.click();
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
  assert.equal(f.view.state, "processing");

  await buddy.recorded(audio());
  assert.equal(f.transcribeCalls.length, 1);
  assert.equal(f.view.bubble, "把 LINE 關掉");
  assert.equal(f.view.state, "idle");
});

test("太短的錄音被略過，不送出轉錄，只顯示失敗的樣子", async () => {
  const f = makeFakes({ transcript: "不該出現" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(200);
  buddy.click();
  await buddy.recorded(audio());
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "listening-failed");
});

test("聽了夠久卻沒有聲音資料：不送出轉錄，不說話，只顯示失敗的樣子", async () => {
  const f = makeFakes({ transcript: "不該出現" });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(3000);
  buddy.click();
  await buddy.recorded(audio(0));
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.bubble, null);
  assert.deepEqual(f.spoken, []);
  assert.equal(f.view.state, "listening-failed");
});

test("轉錄的 prompt 附上目前視窗的程式名稱與短標題", async () => {
  const f = makeFakes({
    transcript: "夥伴，切到 PowerPoint",
    windows: [
      { process: "chrome", title: "教學儀表板 - 智慧題庫 - Google Chrome" },
      { process: "LINE", title: "LINE" },
      { process: "POWERPNT", title: "第五週 CNN.pptx - PowerPoint" },
    ],
  });
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(1500);
  buddy.click();
  await buddy.recorded(audio());
  const prompt = f.transcribeCalls[0]!.prompt;
  for (const word of ["chrome", "教學儀表板", "LINE", "POWERPNT", "第五週 CNN.pptx"]) {
    assert.ok(prompt.includes(word), `prompt 應包含「${word}」：${prompt}`);
  }
  assert.ok(!prompt.includes("Google Chrome"), "只放短標題");
});

test("讀不到視窗清單時仍然轉錄", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁" });
  f.ports.windows.list = async () => { throw new Error("powershell 掛了"); };
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(1500);
  buddy.click();
  await buddy.recorded(audio());
  assert.equal(f.view.bubble, "下一頁");
});

async function speakOnce(f: ReturnType<typeof makeFakes>, buddy: Buddy) {
  buddy.click();
  f.clock.advance(1500);
  buddy.click();
  await buddy.recorded(audio());
}

test("對話框的轉錄文字幾秒後自動消失", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁" });
  const buddy = new Buddy(f.ports);
  await speakOnce(f, buddy);
  f.clock.advance(3000);
  assert.equal(f.view.bubble, "下一頁");
  f.clock.advance(3000);
  assert.equal(f.view.bubble, null);
});

test("新的聽取開始時，舊的對話框計時不會把新內容提早關掉", async () => {
  const f = makeFakes({ transcript: "夥伴，下一頁" });
  const buddy = new Buddy(f.ports);
  await speakOnce(f, buddy);
  f.clock.advance(4000);
  await speakOnce(f, buddy);
  f.clock.advance(2000);
  assert.equal(f.view.bubble, "下一頁");
});

test("轉錄失敗時，夥伴只顯示失敗的樣子，buddy.log 寫原因，之後回到待命", async () => {
  const f = makeFakes({ failTranscribe: "router 回應 401" });
  const buddy = new Buddy(f.ports);
  await speakOnce(f, buddy);
  assert.equal(f.view.state, "listening-failed");
  assert.equal(f.view.bubble, null);
  assert.match(f.logLines[0] ?? "", /router 回應 401/);
  f.clock.advance(1500);
  assert.equal(f.view.state, "idle");
  assert.equal(f.view.bubble, null);
  buddy.click();
  assert.equal(f.view.state, "listening");
});

test("出錯狀態時點一下也可以馬上重新聽取", async () => {
  const f = makeFakes({ failTranscribe: "網路斷了" });
  const buddy = new Buddy(f.ports);
  await speakOnce(f, buddy);
  buddy.click();
  assert.equal(f.view.state, "listening");
});

test("轉錄結果是空的就不顯示對話框", async () => {
  const f = makeFakes({ transcript: "   " });
  const buddy = new Buddy(f.ports);
  await speakOnce(f, buddy);
  assert.equal(f.view.bubble, null);
  assert.equal(f.view.state, "listening-failed");
});
