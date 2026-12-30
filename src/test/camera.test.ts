import { cameraProblem } from "../core/text";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Run the call page against a fake camera and sender. No Electron, network or hardware.
function page(local = false, play = async () => {}) {
  const changes: unknown[] = [];
  const track = {
    getSettings: () => ({ frameRate: 5, width: 640, height: 480 }),
    applyConstraints: async (options: unknown) => { changes.push(options); },
    stopped: false, stop() { this.stopped = true; }, onended: () => {},
  };
  const sent: unknown[] = [];
  const opened: unknown[] = [];
  const ended: number[] = [];
  const mediaDevices = {
    enumerateDevices: async () => ["a", "b"].map((deviceId) => ({ kind: "videoinput", deviceId, label: "USB" })),
    getUserMedia: async (options: unknown) => {
      opened.push(options);
      return { getVideoTracks: () => [track] };
    },
  };
  const sender = {
    getParameters: () => ({ encodings: [{}] }),
    setParameters: async (options: unknown) => { changes.push(options); },
    replaceTrack: async (next: unknown) => { sent.push(next); },
  };
  const host = { videoEnded: (n: number) => ended.push(n) };
  const call = runInNewContext(readFileSync("renderer/call.js", "utf8") + (local ? '\ncall' : '\nvideo = {currentDirection: "sendonly", sender}; call'), {
    navigator: { mediaDevices }, window: { callHost: host }, sender,
    document: { getElementById: () => ({}), createElement: () => ({ play }) },
    MediaStream: class {}, setInterval: () => 1, clearInterval: () => {},
  });
  return { call, track, changes, opened, sent, ended, mediaDevices, sender };
}

test("列出同名鏡頭不開裝置。只開指定的鏡頭，不碰麥克風，停止就釋放", async () => {
  const w = page();
  const cameras = await w.call.cameras();
  assert.equal(cameras.length, 2);
  assert.notEqual(cameras[0].name, cameras[1].name);
  assert.equal(w.opened.length, 0);
  await w.call.sendVideo({ camera: "b", request: 7 });
  assert.deepEqual(JSON.parse(JSON.stringify(w.opened)), [{ audio: false, video: { deviceId: { exact: "b" }, frameRate: { ideal: 5 } } }]);
  assert.equal(w.sent[0], w.track);
  w.call.stopVideo();
  assert.equal(w.track.stopped, true);
  assert.equal(w.sent[1], null);
});

test("拔掉鏡頭只通知一次，晚到的事件不能停止下一個來源", async () => {
  const w = page();
  await w.call.sendVideo({ camera: "a", request: 2 });
  w.track.onended();
  w.track.onended();
  assert.deepEqual(w.ended, [2]);
  assert.equal(w.sent.at(-1), null);
});

test("停止或掛斷後才打開的鏡頭立刻關掉，不送影像", async () => {
  for (const stop of ["stopVideo", "silence"]) {
    const w = page();
    const opening = w.call.sendVideo({ camera: "b", request: 2 });
    w.call[stop]();
    await opening;
    assert.ok(w.track.stopped);
    assert.deepEqual(w.sent, []);
  }
});

test("鏡頭被佔用時說明原因，傳送端拒絕時也釋放裝置", async () => {
  const w = page();
  w.mediaDevices.getUserMedia = async () => { throw { name: "NotReadableError" }; };
  assert.match(cameraProblem((await w.call.sendVideo({ camera: "a", request: 2 })).problem), /佔用/);
  assert.match(cameraProblem("NotAllowedError"), /權限/);
  assert.match(cameraProblem("OverconstrainedError"), /找不到/);
  const refused = page();
  refused.sender.replaceTrack = async () => { throw new Error(); };
  assert.equal((await refused.call.sendVideo({ camera: "a", request: 1 })).problem, "refused");
  assert.ok(refused.track.stopped);
});

test("本機預覽只使用選定的假裝置，停止時沒有傳送端也能釋放", async () => {
  const w = page(true);
  const result = await w.call.previewCamera({ camera: "a", request: 1 });
  assert.equal(result.problem, undefined);
  assert.equal(w.opened.length, 1);
  w.call.stopVideo();
  assert.equal(w.track.stopped, true);
  assert.deepEqual(w.sent, []);
});

test("已經有傳送端時拒絕本機預覽，不碰裝置", async () => {
  const w = page();
  assert.equal((await w.call.previewCamera({ camera: "a", request: 1 })).problem, "refused");
  assert.deepEqual(w.opened, []);
});

test("鏡頭已開但預覽無法播放，試驗要回報並釋放假裝置", async () => {
  const w = page(true, async () => { throw new Error("playback"); });
  assert.equal((await w.call.previewCamera({ camera: "a", request: 1 })).problem, "playback");
  assert.ok(w.track.stopped);
  assert.deepEqual(w.sent, []);
});

test("先限制送出頻率，才讓同一條鏡頭影像軌加快，保留原尺寸", async () => {
  const w = page();
  await w.call.sendVideo({ camera: "b", request: 7 });
  assert.deepEqual(JSON.parse(JSON.stringify(w.changes)), [
    { encodings: [{ maxFramerate: 5 }] },
    { width: { exact: 640 }, height: { exact: 480 }, frameRate: { ideal: 30 } },
  ]);
  assert.equal(w.sent[0], w.track);
});

test("送出端不能限制頻率就保留原鏡頭設定", async () => {
  const w = page();
  w.sender.setParameters = async () => { throw new Error(); };
  await w.call.sendVideo({ camera: "b", request: 7 });
  assert.deepEqual(w.changes, []);
  assert.equal(w.sent[0], w.track);
});

test("換鏡頭時依新鏡頭的原始頻率限制送出，切到螢幕時解除鏡頭限制", async () => {
  const w = page();
  await w.call.sendVideo({ camera: "b", request: 7 });
  w.track.getSettings = () => ({ frameRate: 10, width: 640, height: 480 });
  await w.call.sendVideo({ camera: "a", request: 8 });
  await w.call.sendVideo({ screen: "1", request: 9 });
  assert.deepEqual(JSON.parse(JSON.stringify(w.changes.at(2))), { encodings: [{ maxFramerate: 10 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(w.changes.at(-1))), { encodings: [{}] });
});
