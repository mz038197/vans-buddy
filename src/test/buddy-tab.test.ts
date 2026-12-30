// The name of the 夥伴 tab group. adopt_tab: adopt-tab.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buddyGroupName } from "../main/buddy-tab";

test("夥伴的分頁群組名稱：每個對話一個，「夥伴 時:分」，用對話開始的時間", () => {
  assert.equal(buddyGroupName(new Date(2026, 11, 3, 9, 5).getTime()), "夥伴 09:05");
  assert.equal(buddyGroupName(new Date(2026, 11, 3, 14, 30).getTime()), "夥伴 14:30");
});
