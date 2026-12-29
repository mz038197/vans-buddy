import { test } from "node:test";
import assert from "node:assert/strict";
import { cameraTrialMenu } from "./camera-trial";

test("本機試驗用正式清單的名稱和裝置。列出選單時不開鏡頭", async () => {
  const selected: string[] = [];
  const labels: string[] = [];
  const items = await cameraTrialMenu({
    cameraList: async () => [
      { id: "camera:a", name: "鏡頭：OV02C10", place: "" },
      { id: "camera:b", name: "鏡頭：USB", place: "" },
    ],
    previewCamera: async (id) => { selected.push(id); },
  }, assert.fail, (name) => labels.push(name));
  assert.deepEqual(items.map((i) => i.label), ["鏡頭：OV02C10", "鏡頭：USB"]);
  assert.deepEqual(selected, []);
  items[0].click!({ checked: true });
  assert.deepEqual(selected, ["camera:a"]);
  assert.deepEqual(labels, ["鏡頭：OV02C10"]);
});

test("列舉失敗與沒有裝置分開回報，不記錄原始例外內容", async () => {
  const problems: string[] = [];
  const page = { previewCamera: async () => assert.fail() };
  for (const cameraList of [async () => [], async () => { throw new Error("private"); }]) {
    const items = await cameraTrialMenu({ ...page, cameraList }, (s) => problems.push(s));
    assert.deepEqual(items, []);
  }
  assert.match(problems[0], /沒有可選/);
  assert.match(problems[1], /無法列出/);
  assert.doesNotMatch(problems.join(""), /private/);
});

test("預覽失敗要說明階段和原因", async () => {
  const problem = new Promise<string>((report) => {
    void cameraTrialMenu({
      cameraList: async () => [{ id: "camera:a", name: "鏡頭：前方", place: "" }],
      previewCamera: async () => { throw new Error("鏡頭無法讀取，可能被其他程式佔用。"); },
    }, report).then((items) => items[0].click!({ checked: true }));
  });
  assert.match(await problem, /本機預覽.*佔用/);
});
