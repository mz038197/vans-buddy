// VC-329 trial D. ffmpeg makes its own test sound, so no microphone opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { CUES, judgeLecture, LECTURE_SECONDS, measure, microphoneNames, record } from "../trial/lecture";
import { saveResult, toMarkdown, trialFolder } from "../trial/result";

const dir = () => mkdtempSync(path.join(tmpdir(), "vans-buddy-trial-"));
const skip = spawnSync("ffmpeg", ["-version"], { windowsHide: true }).error ? "這台電腦沒有 ffmpeg" : false;
const sine = (extra: string[] = []) => [...extra, "-f", "lavfi", "-i", "sine=frequency=440"];

test("從 ffmpeg 的清單讀出麥克風名稱，不含鏡頭", () => {
  const text = [
    '[dshow @ 000001] "Integrated Camera" (video)',
    '[dshow @ 000001]   Alternative name "@device_pnp_1"',
    '[dshow @ 000001] "麥克風 (Realtek(R) Audio)" (audio)',
    '[dshow @ 000001]   Alternative name "@device_cm_2"',
  ].join("\n");
  assert.deepEqual(microphoneNames(text), ["麥克風 (Realtek(R) Audio)"]);
});

test("錄到指定的秒數就停；提示照錄音的時間依序出現，並存在錄音檔旁邊", { skip }, async () => {
  const file = path.join(dir(), "a.wav");
  const cues = [{ atSeconds: 1, text: "一" }, { atSeconds: 2, text: "二" }];
  const shown: string[] = [];
  await record(sine(), file, 4, cues, (s, cue) => cue && shown.push(`${cue.text} ${s >= cue.atSeconds}`)).done;
  assert.deepEqual(shown, ["一 true", "二 true"]);
  assert.deepEqual(JSON.parse(readFileSync(file.replace(".wav", ".json"), "utf8")), cues);
  const m = await measure(file);
  assert.ok(Math.abs(m.seconds - 4) < 0.1, String(m.seconds));
  assert.ok(m.peakDb > -30);
});

test("中途停止時，留下可以讀的錄音檔", { skip }, async () => {
  const file = path.join(dir(), "b.wav");
  let stopped = false;
  const r = record(sine(["-re"]), file, 60, [], () => {
    if (!stopped) r.stop();
    stopped = true;
  });
  await r.done;
  const m = await measure(file);
  assert.ok(m.seconds > 0 && m.seconds < 30, String(m.seconds));
});

test("麥克風打不開時，說出原因", { skip }, async () => {
  const file = path.join(dir(), "c.wav");
  await assert.rejects(record(["-i", "no-such-input.wav"], file, 1, [], () => {}).done, /no-such-input/);
  assert.equal(existsSync(file), false);
});

test("程式只檢查長度和音量；有沒有別人的聲音要人聽", () => {
  const ok = judgeLecture(2, "x.wav", { seconds: LECTURE_SECONDS, peakDb: -6 }, 10);
  assert.equal(ok.pass, null);
  assert.match(ok.open!, /沒有別人的聲音/);
  assert.match(judgeLecture(1, "x.wav", { seconds: 100, peakDb: -6 }, 0).open!, /長度不夠/);
  assert.match(judgeLecture(1, "x.wav", { seconds: LECTURE_SECONDS, peakDb: -Infinity }, 0).open!, /聲音太小/);
});

test("10 句提示都在 10 分鐘內，也沒有會結束通話的話", () => {
  assert.equal(CUES.length, 10);
  assert.ok(CUES.at(-1)!.atSeconds <= LECTURE_SECONDS - 30);
  assert.ok(CUES.every((c) => !/掛斷|先這樣/.test(c.text)));
});

test("結果存在試用程式自己的資料夾，不覆蓋舊的結果", () => {
  assert.equal(trialFolder("C:\\Users\\T"), "C:\\Users\\T\\.vansbuddy-trial");
  const result = { item: "A", title: "換頁", pass: true, lines: ["換頁：20/20 次正確"] };
  const at = new Date("2026-12-19T10:00:00Z");
  const home = dir();
  const file = saveResult(home, result, at);
  assert.equal(readFileSync(file, "utf8"), toMarkdown(result, at));
  assert.match(toMarkdown(result, at), /^### A\. 換頁：合格\n/);
  assert.throws(() => saveResult(home, result, at), /EEXIST/);
});
