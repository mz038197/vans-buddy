// VC-329 trial D. ffmpeg makes its own test sound, so no microphone opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { convert, CUES, LECTURE_SECONDS, lectureProblem, measure, microphoneNames, record } from "../trial/lecture";
import { fakeSentence, fakeVoice, loudness, mix, readWav, type Mixed } from "../trial/live/lecture-mix";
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

test("錄到指定的秒數就停，一邊錄一邊說錄到哪裡", { skip }, async () => {
  const file = path.join(dir(), "a.wav");
  const seen: number[] = [];
  await record(sine(), file, 4, (s) => seen.push(s)).done;
  assert.ok(seen.at(-1)! >= 3.9);
  const m = await measure(file);
  assert.ok(Math.abs(m.seconds - 4) < 0.1, String(m.seconds));
  assert.ok(m.peakDb > -30);
  // The mixer reads the same file.
  const s = readWav(file);
  assert.equal(s.rate, 48000);
  assert.ok(Math.abs(s.samples.length / s.rate - 4) < 0.1);
});

test("現成的錄音檔轉成一樣的格式；不是聲音的檔案說不能用", { skip }, async () => {
  const folder = dir();
  const mp3 = path.join(folder, "a.mp3");
  spawnSync("ffmpeg", [...sine(), "-t", "2", "-ac", "2", mp3], { windowsHide: true });
  await convert(mp3, path.join(folder, "b.wav"));
  assert.equal(readWav(path.join(folder, "b.wav")).rate, 48000);
  writeFileSync(path.join(folder, "c.mp3"), "not a sound");
  await assert.rejects(convert(path.join(folder, "c.mp3"), path.join(folder, "d.wav")), /這個檔案不能用/);
});

test("中途停止時，留下可以讀的錄音檔", { skip }, async () => {
  const file = path.join(dir(), "b.wav");
  let stopped = false;
  const r = record(sine(["-re"]), file, 60, () => {
    if (!stopped) r.stop();
    stopped = true;
  });
  await r.done;
  const m = await measure(file);
  assert.ok(m.seconds > 0 && m.seconds < 30, String(m.seconds));
});

test("麥克風打不開時，說出原因", { skip }, async () => {
  const file = path.join(dir(), "c.wav");
  await assert.rejects(record(["-i", "no-such-input.wav"], file, 1, () => {}).done, /no-such-input/);
  assert.equal(existsSync(file), false);
});

test("程式只檢查長度和音量；有沒有別人的聲音要人聽", () => {
  assert.equal(lectureProblem({ seconds: LECTURE_SECONDS, peakDb: -6 }), null);
  assert.match(lectureProblem({ seconds: 100, peakDb: -6 })!, /只有 1 分 40 秒/);
  assert.match(lectureProblem({ seconds: LECTURE_SECONDS, peakDb: -Infinity })!, /聲音太小/);
});

test("10 句放進講課的停頓：講課的聲音一點都沒少，音量接近，時間也對", () => {
  assert.equal(CUES.length, 10);
  assert.ok(CUES.every((c) => !/掛斷|先這樣/.test(c)));
  const lecture = fakeVoice(LECTURE_SECONDS);
  const m = mix(lecture, CUES.map((text) => ({ text, sound: fakeSentence(1500) }))) as Mixed;
  assert.equal(typeof m, "object", String(m));
  assert.ok(m.spots.at(-1)!.end + 8 < 560, String(m.spots.at(-1)!.end));
  const { rate } = lecture;
  // Take the sentences out again. The lecture must be there, sample by sample.
  const left: number[] = [];
  let at = 0;
  for (const q of m.spots) {
    for (const x of m.whole.samples.subarray(at, Math.round((q.start - 0.5) * rate))) left.push(x);
    at = Math.round((q.end + 2.5) * rate);
  }
  for (const x of m.whole.samples.subarray(at)) left.push(x);
  assert.equal(left.length, lecture.samples.length);
  assert.ok(left.every((x, i) => x === lecture.samples[i]));
  const l = loudness(m, lecture);
  assert.ok(Math.abs(l.lectureDb - l.cueDb) < 3, JSON.stringify(l));
  // Each sentence starts in a pause.
  for (const q of m.spots) assert.ok(Math.max(...m.whole.samples.subarray(Math.round((q.start - 0.3) * rate), Math.round((q.start - 0.05) * rate))) < 100);
});

test("沒有停頓、沒有錄到句子時，說得出哪裡不行", () => {
  const cues = CUES.map((text) => ({ text, sound: fakeSentence() }));
  assert.match(mix(fakeVoice(600, { talk: 700 }), cues) as string, /停頓/);
  cues[3] = { text: CUES[3], sound: fakeVoice(5, { volume: 0 }) };
  assert.match(mix(fakeVoice(600), cues) as string, /第 4 句沒有錄到聲音/);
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
