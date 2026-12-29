// The microphone of a 聽寫, and a 聽寫 that fails. A double press of the 耳機鍵 starts it (dictate), so it ends by itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TeamBuddy } from "../core/team-buddy";
import { makeCallFakes } from "./fake-call";
import { audio } from "./fakes";

function atRest(opts: Parameters<typeof makeCallFakes>[0] = {}) {
  const f = makeCallFakes({ transcript: "不該出現", ...opts });
  return { ...f, buddy: new TeamBuddy(f.ports) };
}

for (const [name, opts, recording, ms, why] of [
  ["轉文字的結果是空的", { transcript: "" }, audio(), 2000, "empty transcription"],
  ["只有標點", { transcript: "。" }, audio(), 2000, "only punctuation"],
  ["轉文字失敗", { failTranscribe: "連線逾時" }, audio(), 2000, "transcription failed: 連線逾時"],
  ["錄音只有檔頭（110 bytes）", {}, audio(110), 2000, "no sound"],
  ["錄音太短", {}, audio(), 200, "recording too short"],
  ["貼上失敗", { failPaste: "agent-desktop 出錯" }, audio(), 2000, "paste failed: agent-desktop 出錯"],
] as const) {
  test(`聽寫失敗（${name}）：只顯示失敗的樣子，buddy.log 只寫原因，之後回到待命`, async () => {
    const f = atRest(opts);
    f.buddy.dictate();
    f.clock.advance(ms);
    f.buddy.speechEnded();
    await f.buddy.recorded(recording);
    assert.deepEqual(f.pasted, []);
    assert.deepEqual({ ...f.view }, { state: "listening-failed", bubble: null });
    assert.deepEqual(f.logLines, [`listening failed: ${why}`]);
    f.clock.advance(1500);
    assert.equal(f.view.state, "idle");
  });
}

test("失敗的樣子時馬上再聽寫：不被失敗樣子的計時打斷", async () => {
  const f = atRest({ transcript: "" });
  f.buddy.dictate();
  f.clock.advance(2000);
  f.buddy.speechEnded();
  await f.buddy.recorded(audio());
  assert.equal(f.view.state, "listening-failed");
  f.buddy.dictate();
  f.clock.advance(1500);
  assert.equal(f.view.state, "listening");
});

test("上一次聽寫的麥克風晚到：不出聲", () => {
  const f = atRest({ slowMicrophone: true });
  f.buddy.dictate();
  f.buddy.speechEnded(); // it ends before the microphone opens
  f.microphone.ready();
  assert.deepEqual(f.log, ["recorder:start", "recorder:stop"]);
});

test("麥克風一直沒打開：60 秒上限結束聽寫時，只顯示失敗的樣子", async () => {
  const f = atRest({ slowMicrophone: true });
  f.buddy.dictate();
  f.clock.advance(60_000);
  assert.equal(f.view.state, "processing");
  await f.buddy.recorded(audio(0));
  assert.equal(f.transcribeCalls.length, 0);
  assert.equal(f.view.state, "listening-failed");
  assert.deepEqual(f.logLines, ["listening failed: microphone failed"]);
});

test("沒有說話：60 秒上限結束聽寫；提早結束的聽寫，計時不影響下一次", async () => {
  const f = atRest({ transcript: "今天的作業" });
  f.buddy.dictate();
  f.clock.advance(10_000);
  f.buddy.speechEnded();
  await f.buddy.recorded(audio());
  f.buddy.dictate();
  f.clock.advance(59_000);
  assert.equal(f.view.state, "listening");
  f.clock.advance(1000);
  assert.equal(f.view.state, "processing");
});

test("待命時收到「說完了」：什麼都不做", () => {
  const f = atRest();
  f.buddy.speechEnded();
  assert.equal(f.view.state, "idle");
  assert.deepEqual(f.log, []);
});

test("Claude Code 啟動中可以聽寫：貼上後回到準備中", async () => {
  const f = atRest({ transcript: "大家好" });
  f.ports.agent.start = () => new Promise(() => {});
  void f.buddy.start();
  f.buddy.dictate();
  assert.equal(f.view.state, "listening");
  f.clock.advance(2000);
  f.buddy.speechEnded();
  await f.buddy.recorded(audio());
  assert.deepEqual(f.pasted, ["大家好"]);
  assert.equal(f.view.state, "starting");
});
