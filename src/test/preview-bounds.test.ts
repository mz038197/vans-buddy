import assert from "node:assert/strict";
import { test } from "node:test";
import { previewBounds } from "../main/preview-bounds";

test("鏡頭預覽放大時保留夥伴右下角，關閉時回到原位置", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  const original = { x: 1516, y: 756, width: 380, height: 300 };
  const large = previewBounds(original, area, 720);
  assert.equal(large.x + large.width, 1896);
  assert.equal(large.y + large.height, 1056);
  assert.deepEqual(previewBounds(large, area, 0), original);
});

test("窄螢幕靠左上角時整個預覽留在該螢幕", () => {
  const area = { x: -800, y: 0, width: 800, height: 480 };
  const next = previewBounds({ ...area, width: 380, height: 300 }, area, 720);
  assert.deepEqual(next, area);
});
