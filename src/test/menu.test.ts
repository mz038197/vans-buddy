// The menu of the 夥伴 (ticket #10): the tray and the right click on the picture use the same items.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buddyMenu } from "../main/menu";
import { buddyText } from "../core/text";

const noop = () => {};
const actions = { openSettings: noop, setPrivacyMode: (_on: boolean) => {}, newConversation: noop, quit: noop };

test("選單有：設定、隱私模式、開新對話、結束", () => {
  const labels = buddyMenu(actions, false).filter((i) => i.label).map((i) => i.label);
  assert.deepEqual(labels, ["設定", "隱私模式", "開新對話", "結束"]);
});

test("隱私模式是勾選項目，顯示目前的狀態；點一下就切換", () => {
  let set: boolean | null = null;
  const items = buddyMenu({ ...actions, setPrivacyMode: (on) => (set = on) }, true);
  const privacy = items.find((i) => i.label === "隱私模式")!;
  assert.equal(privacy.type, "checkbox");
  assert.equal(privacy.checked, true);
  privacy.click!({ checked: false });
  assert.equal(set, false);
});

test("夥伴語言是 English 時，選單是英文", () => {
  const labels = buddyMenu(actions, false, buddyText("en")).filter((i) => i.label).map((i) => i.label);
  assert.deepEqual(labels, ["Settings", "Privacy mode", "New conversation", "Quit"]);
});
