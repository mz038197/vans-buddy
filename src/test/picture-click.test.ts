// The left click that closes the menu of the 夥伴 must not hang up (VC-660). On Windows it also reaches the 夥伴圖案 under the pointer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import { PictureClick } from "../main/picture-click";
import { makeCallFakes } from "./fake-call";

/** A connected 通話, with the 夥伴圖案 and its menu. */
function inCall() {
  const f = makeCallFakes();
  const buddy = createBuddy(true, f.ports);
  const picture = new PictureClick(f.clock, () => buddy.click("picture"), f.ports.log);
  const click = (holdMs = 80) => {
    picture.pressed();
    f.clock.advance(holdMs);
    picture.clicked();
  };
  click();
  f.clock.advance(1700);
  return { ...f, picture, click, call: f.calls.started[0] };
}

test("選單開著，或剛關不到 0.3 秒時點到圖案：通話不斷，按久一點才放開也一樣", () => {
  for (const [afterMs, holdMs] of [[null, 80], [0, 80], [299, 80], [0, 1000]] as const) {
    const { clock, picture, click, call, logLines } = inCall();
    picture.menuOpened();
    clock.advance(2000);
    if (afterMs !== null) {
      picture.menuClosed();
      clock.advance(afterMs);
    }
    click(holdMs);
    assert.equal(call.endCalls, 0, `${afterMs} ${holdMs}`);
    assert.deepEqual(logLines, ["click on the picture ignored: it closed the menu"]);
  }
});

test("沒有開過選單，或選單關了 0.3 秒以後點圖案：照樣掛斷", () => {
  const plain = inCall();
  plain.click();
  assert.equal(plain.call.endCalls, 1);

  const { clock, picture, click, call } = inCall();
  picture.menuOpened();
  clock.advance(2000);
  picture.menuClosed();
  clock.advance(300);
  click();
  assert.equal(call.endCalls, 1);
});
