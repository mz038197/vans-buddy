import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { makeFakes } from "./fakes";

test("耳機鍵輔助程式意外結束：夥伴待機時立刻出錯，顯示並念出原因", () => {
  const f = makeFakes();
  const buddy = new Buddy(f.ports);
  buddy.earphoneKeyLost();
  assert.equal(f.view.state, "error");
  assert.equal(f.view.bubble, "耳機鍵停止運作了，請重新啟動夥伴。");
  assert.deepEqual(f.spoken, ["耳機鍵停止運作了，請重新啟動夥伴。"]);
  f.clock.advance(10000);
  assert.equal(f.view.state, "idle");
});
