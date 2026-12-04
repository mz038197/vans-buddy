import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { makeFakes } from "./fakes";

test("點一下開始的聽取：老師說完後安靜一下，聽取自動結束（說完自動結束）", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.click();
  f.clock.advance(2000);
  buddy.speechEnded();
  assert.equal(f.view.state, "processing");
  assert.deepEqual(f.log, ["recorder:start", "cue:start", "recorder:stop", "cue:stop"]);
});

test("按住喚醒鍵說話時，安靜下來也不結束聽取；放開才結束", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.wakeKeyDown();
  f.clock.advance(2000);
  buddy.speechEnded();
  assert.equal(f.view.state, "listening");
  buddy.wakeKeyUp();
  assert.equal(f.view.state, "processing");
});
