// 夥伴的外觀 (ticket #10): which picture each state shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUDDY_WINDOW_STYLE, loadLook, resolveLook } from "../main/look";

test("夥伴視窗浮在最上層，點它不會搶走老師正在用的程式的前景（簡報筆的翻頁仍然送到簡報）", () => {
  assert.equal(BUDDY_WINDOW_STYLE.focusable, false);
  assert.equal(BUDDY_WINDOW_STYLE.alwaysOnTop, true);
  assert.equal(BUDDY_WINDOW_STYLE.transparent, true);
  assert.equal(BUDDY_WINDOW_STYLE.frame, false);
});

const DEFAULTS = { picture: "D:\\app\\assets\\fadou.png", blink: "D:\\app\\assets\\fadou-blink.png" };

test("沒有設定任何圖：每個狀態都用預設圖，待命時用預設的眨眼圖", () => {
  const look = resolveLook({ picture: null, statePictures: {} }, DEFAULTS);
  assert.equal(look.main, DEFAULTS.picture);
  for (const s of ["idle", "listening", "processing", "confirming", "error"] as const) assert.equal(look.states[s], DEFAULTS.picture);
  assert.equal(look.blink, DEFAULTS.blink);
});

test("換了主圖案：沒有設定圖的狀態都用主圖案；有設定的狀態用自己的圖", () => {
  const look = resolveLook({ picture: "C:\\cat.png", statePictures: { error: "C:\\cat-sad.png" } }, DEFAULTS);
  assert.equal(look.main, "C:\\cat.png");
  assert.equal(look.states.idle, "C:\\cat.png");
  assert.equal(look.states.listening, "C:\\cat.png");
  assert.equal(look.states.error, "C:\\cat-sad.png");
  // The default blink picture belongs to the default picture only.
  assert.equal(look.blink, null);
});

test("讀不到的圖改用預設圖，夥伴不會變成空白", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vans-buddy-look-"));
  const good = path.join(dir, "good.png");
  const fallback = path.join(dir, "default.png");
  writeFileSync(good, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(fallback, Buffer.from([1, 2, 3]));
  const look = loadLook(
    { picture: path.join(dir, "missing.png"), statePictures: { listening: good } },
    { picture: fallback, blink: path.join(dir, "no-blink.png") },
  );
  assert.equal(look.main, "data:image/png;base64,AQID");
  assert.equal(look.states.idle, "data:image/png;base64,AQID");
  assert.equal(look.states.listening, "data:image/png;base64,iVBORw==");
  assert.equal(look.blink, null);
});
