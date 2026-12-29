// The menu of the 夥伴 (ticket #10): the tray and the right click on the picture use the same items.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buddyMenu } from "../main/menu";

const noop = () => {};
const actions = { stopAll: noop, openSettings: noop, setPrivacyMode: (_on: boolean) => {}, newConversation: noop, quit: noop };

const noVideo = { sources: [], control: { canSend: false, chosen: null, cameras: async () => [], send: noop, stop: noop } };

test("選單有：全部停止、傳視訊、設定、隱私模式、開新對話、結束", () => {
  const labels = buddyMenu(actions, false, noVideo).filter((i) => i.label).map((i) => i.label);
  assert.deepEqual(labels, ["全部停止", "傳視訊", "設定", "隱私模式", "開新對話", "結束"]);
});

test("隱私模式是勾選項目，顯示目前的狀態；點一下就切換", () => {
  let set: boolean | null = null;
  const items = buddyMenu({ ...actions, setPrivacyMode: (on) => (set = on) }, true, noVideo);
  const privacy = items.find((i) => i.label === "隱私模式")!;
  assert.equal(privacy.type, "checkbox");
  assert.equal(privacy.checked, true);
  privacy.click!({ checked: false });
  assert.equal(set, false);
});

// ---- 傳視訊 (VC-765) ----

const SCREENS = [
  { id: "11", name: "螢幕 1", place: "" },
  { id: "22", name: "螢幕 2", place: "" },
];
function videoMenu(control: { canSend: boolean; chosen: string | null }, sources = SCREENS) {
  const did: string[] = [];
  const video = { sources, control: { ...control, cameras: async () => [], send: ({ name }: { name: string }) => void did.push(name), stop: () => void did.push("stop") } };
  return { did, item: buddyMenu(actions, false, video).find((i) => i.label === "傳視訊")! };
}

test("「傳視訊」列出每一個螢幕，沒有鏡頭；點一個就傳那個", () => {
  const { did, item } = videoMenu({ canSend: true, chosen: null });
  assert.deepEqual(item.submenu!.filter((i) => i.label).map((i) => [i.label, i.checked ?? false, i.enabled ?? true]), [["螢幕 1（主要）", false, true], ["螢幕 2", false, true], ["停止傳視訊", false, false]]);
  item.submenu![1].click!({ checked: true });
  assert.deepEqual(did, ["螢幕 2"]);
  // With one screen, the teacher also chooses it.
  assert.equal(videoMenu({ canSend: true, chosen: null }, [SCREENS[0]]).item.submenu![0].label, "螢幕 1（主要）");
});

test("正在傳時，那個螢幕有打勾，也可以停止", () => {
  const { did, item } = videoMenu({ canSend: true, chosen: "22" });
  assert.deepEqual(item.submenu!.map((i) => i.checked ?? false), [false, true, false, false]);
  const stop = item.submenu!.at(-1)!;
  assert.equal(stop.enabled, true);
  stop.click!({ checked: false });
  assert.deepEqual(did, ["stop"]);
});

test("不在通話中，或隱私模式開著時，「傳視訊」是灰色的，也打不開", () => {
  const { item } = videoMenu({ canSend: false, chosen: null });
  assert.equal(item.enabled, false);
  assert.equal(item.submenu, undefined);
});

test("選單列出鏡頭並勾選正在傳的那個", () => {
  const cameras = ["前方", "桌面"].map((name) => ({ id: "camera:" + name, name: "鏡頭：" + name, place: "" }));
  const { did, item } = videoMenu({ canSend: true, chosen: cameras[0].id }, [...SCREENS, ...cameras]);
  assert.equal(item.submenu![2].checked, true);
  assert.equal(item.submenu![3].label, "鏡頭：桌面");
  item.submenu![3].click!({ checked: true });
  assert.deepEqual(did, ["鏡頭：桌面"]);
});
