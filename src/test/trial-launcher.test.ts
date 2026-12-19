// 「開始試用.vbs」: a static check. To run it without a window: cscript 開始試用.vbs --check
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..", "..");

// The test does not run the launcher: it builds into dist while the other tests run from dist.
test("啟動檔只有 ASCII，而且它啟動的程式和頁面都存在", () => {
  const vbs = readFileSync(path.join(ROOT, "開始試用.vbs"), "utf8");
  assert.doesNotMatch(vbs, /[^\x00-\x7F]/);
  const program = /helpers\\\S+\.js/.exec(vbs)![0];
  assert.ok(readFileSync(path.join(ROOT, ...program.split("\\")), "utf8").includes("trial.html"));
  assert.ok(readFileSync(path.join(ROOT, "renderer", "trial.html"), "utf8").includes('id="typing"'));
});

test("視窗一開就有字可看，而且是在建置以前", () => {
  const open = readFileSync(path.join(ROOT, "helpers", "trial-open.js"), "utf8");
  assert.ok(open.indexOf("words.opening") < open.indexOf("await build()"));
  const words = JSON.parse(readFileSync(path.join(ROOT, "renderer", "trial-opening.json"), "utf8"));
  assert.match(words.opening.big, /正在打開/);
  assert.match(words.opening.strip, /不用動手/);
});
