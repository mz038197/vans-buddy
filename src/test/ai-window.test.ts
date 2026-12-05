// 移到或切到 AI 窗 (VC-55), tested with the fake Orca. It never runs the real program or moves the real cursor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { aiWindowTools } from "../main/ai-window";
import type { DesktopCommand } from "../main/desktop-types";
import { fakeOrca, inputCentre, ORCA_ID, type FakeCell } from "./fake-orca";

function goToAiWindow(command: DesktopCommand) {
  const tool = aiWindowTools(command).find((t) => t.name === "go_to_ai_window");
  assert.ok(tool, "go_to_ai_window exists");
  return async (input: { position?: string; click?: boolean }) => tool.run(input, { signal: new AbortController().signal });
}

test("只有一個 AI 窗：不用名字，游標移到它的輸入框中心，不點", async () => {
  const cell: FakeCell = { x: 220, y: 36, width: 1700, height: 972 };
  const d = fakeOrca([cell]);
  const reply = await goToAiWindow(d.command)({});
  assert.deepEqual(d.cursor(), inputCentre(cell));
  assert.deepEqual(d.clicks(), []);
  assert.match(reply, /AI 窗/);
});

/** The cells of the real Orca (2026-12-05), in physical pixels. */
const TOP = 36;
const BOTTOM = 1008;
const cell = (x: number, y: number, right: number, bottom: number): FakeCell => ({ x, y, width: right - x, height: bottom - y });

const LAYOUTS: [string, Record<string, FakeCell>][] = [
  ["2×2", { 左上: cell(221, TOP, 920, 531), 右上: cell(920, TOP, 1920, 533), 右下: cell(920, 565, 1920, BOTTOM), 左下: cell(221, 564, 920, BOTTOM) }],
  [
    "左邊兩格，中間和右邊各一格",
    { 左上: cell(221, TOP, 920, 531), 左下: cell(221, 564, 920, BOTTOM), 中間: cell(920, TOP, 1420, BOTTOM), 右邊: cell(1420, TOP, 1920, BOTTOM) },
  ],
  ["左右兩個", { 左邊: cell(221, TOP, 1070, BOTTOM), 右邊: cell(1070, TOP, 1920, BOTTOM) }],
  ["上下兩個", { 上面: cell(221, TOP, 1920, 520), 下面: cell(221, 520, 1920, BOTTOM) }],
  ["上二下一", { 左上: cell(221, TOP, 1070, 520), 右上: cell(1070, TOP, 1920, 520), 下面: cell(221, 520, 1920, BOTTOM) }],
  // A name that occurs more than once gets a number, in reading order: left to right, then top to bottom.
  [
    "四個並排",
    { 左邊: cell(221, TOP, 650, BOTTOM), "中間 1": cell(650, TOP, 1070, BOTTOM), "中間 2": cell(1070, TOP, 1500, BOTTOM), 右邊: cell(1500, TOP, 1920, BOTTOM) },
  ],
  [
    "四個上下疊",
    { 上面: cell(221, TOP, 1920, 280), "中間 1": cell(221, 280, 1920, 520), "中間 2": cell(221, 520, 1920, 760), 下面: cell(221, 760, 1920, BOTTOM) },
  ],
  [
    "4×4",
    Object.fromEntries(
      [
        ["左上", "中上 1", "中上 2", "右上"],
        ["左中 1", "中中 1", "中中 2", "右中 1"],
        ["左中 2", "中中 3", "中中 4", "右中 2"],
        ["左下", "中下 1", "中下 2", "右下"],
      ].flatMap((row, r) => row.map((name, c) => [name, cell(221 + c * 425, TOP + r * 243, 221 + (c + 1) * 425, TOP + (r + 1) * 243)])),
    ),
  ],
];

for (const [layout, cells] of LAYOUTS) {
  test(`AI 窗的名字照畫面上的位置（${layout}）：每個名字都把游標移到那一格`, async () => {
    for (const [name, target] of Object.entries(cells)) {
      // The order of the tree is not the order of the names.
      const d = fakeOrca(Object.values(cells).reverse());
      const reply = await goToAiWindow(d.command)({ position: name });
      assert.deepEqual(d.cursor(), inputCentre(target), name);
      assert.match(reply, new RegExp(name));
    }
  });
}

const [, TWO_BY_TWO] = LAYOUTS[0]!;

test("不點時只移游標；要點時移過去再點一下，點的位置和游標位置一樣", async () => {
  const d = fakeOrca(Object.values(TWO_BY_TWO));
  const reply = await goToAiWindow(d.command)({ position: "右下", click: true });
  assert.deepEqual(d.cursor(), inputCentre(TWO_BY_TWO.右下!));
  assert.deepEqual(d.clicks(), [inputCentre(TWO_BY_TWO.右下!)]);
  assert.match(reply, /右下/);

  const move = fakeOrca(Object.values(TWO_BY_TWO));
  await goToAiWindow(move.command)({ position: "右下", click: false });
  assert.deepEqual(move.cursor(), inputCentre(TWO_BY_TWO.右下!));
  assert.deepEqual(move.clicks(), []);
});

test("在左邊的螢幕上（座標是負的），游標也移到那一格", async () => {
  const left = { 左邊: cell(-1700, TOP, -900, BOTTOM), 右邊: cell(-900, TOP, -20, BOTTOM) };
  const d = fakeOrca(Object.values(left), { window: { x: -1928, y: -8, width: 1936, height: 1048 } });
  await goToAiWindow(d.command)({ position: "左邊", click: true });
  assert.deepEqual(d.cursor(), inputCentre(left.左邊));
  assert.deepEqual(d.clicks(), [inputCentre(left.左邊)]);
});

test("名字不對時，工具失敗，回傳的文字列出現在的名字，游標不動", async () => {
  const d = fakeOrca(Object.values(TWO_BY_TWO));
  await assert.rejects(goToAiWindow(d.command)({ position: "中下", click: true }), (err: Error) => {
    assert.match(err.message, /中下/);
    for (const name of ["左上", "右上", "左下", "右下"]) assert.match(err.message, new RegExp(name));
    return true;
  });
  assert.equal(d.cursor(), null);
  assert.deepEqual(d.clicks(), []);
});

test("重複的名字加上號碼：沒有空格的「中間2」也可以，名字不對時列出有號碼的名字", async () => {
  const [, fourInARow] = LAYOUTS.find(([layout]) => layout === "四個並排")!;
  const d = fakeOrca(Object.values(fourInARow));
  await goToAiWindow(d.command)({ position: "中間2" });
  assert.deepEqual(d.cursor(), inputCentre(fourInARow["中間 2"]!));
  await assert.rejects(goToAiWindow(d.command)({ position: "中間" }), (err: Error) => {
    assert.match(err.message, /左邊、中間 1、中間 2、右邊/);
    return true;
  });
});

test("有好幾個 AI 窗但沒有給名字時，工具失敗，列出現在的名字", async () => {
  const [, sideBySide] = LAYOUTS[2]!;
  const d = fakeOrca(Object.values(sideBySide));
  await assert.rejects(goToAiWindow(d.command)({}), /左邊.*右邊|右邊.*左邊/);
  assert.equal(d.cursor(), null);
});

test("隱藏的分頁不算 AI 窗：有分頁藏在後面，名字和位置照看得到的格子", async () => {
  const cells = Object.entries(TWO_BY_TWO).map(([name, c]) => (name === "左上" ? { ...c, hiddenTabs: 3 } : c));
  const d = fakeOrca(cells);
  await goToAiWindow(d.command)({ position: "左上" });
  assert.deepEqual(d.cursor(), inputCentre(TWO_BY_TWO.左上!));
  await assert.rejects(goToAiWindow(d.command)({ position: "沒有這格" }), (err: Error) => {
    assert.equal(err.message.match(/、/g)?.length, 3, "four names, no more");
    return true;
  });

  const one = fakeOrca([{ ...cell(221, TOP, 1920, BOTTOM), hiddenTabs: 2 }]);
  await goToAiWindow(one.command)({});
  assert.deepEqual(one.cursor(), inputCentre(cell(221, TOP, 1920, BOTTOM)), "one visible AI 窗 needs no name");
});

// VC-56: Orca is not in front.

test("Orca 被別的視窗蓋住時，先把 Orca 叫到最前面，再移過去", async () => {
  const d = fakeOrca(Object.values(TWO_BY_TWO), { covered: true });
  await goToAiWindow(d.command)({ position: "左上", click: true });
  assert.deepEqual(d.cursor(), inputCentre(TWO_BY_TWO.左上!));
  assert.equal(d.underCursor(), ORCA_ID, "Orca is in front when the cursor arrives, not Chrome");
  assert.deepEqual(d.clicks(), [inputCentre(TWO_BY_TWO.左上!)]);
});

test("Orca 縮到最小時，先還原，再移過去", async () => {
  const d = fakeOrca(Object.values(TWO_BY_TWO), { minimized: true });
  await goToAiWindow(d.command)({ position: "右下" });
  assert.deepEqual(d.cursor(), inputCentre(TWO_BY_TWO.右下!));
  assert.equal(d.underCursor(), ORCA_ID, "Orca is restored and in front when the cursor arrives");
});

test("開了好幾個 Orca 視窗時，用最上層、沒有縮到最小的那一個", async () => {
  const [, sideBySide] = LAYOUTS[2]!;
  const other = Object.values(sideBySide);
  // Chrome covers all of them. Above the main Orca there is a minimized Orca; below it there is one more Orca.
  const d = fakeOrca(Object.values(TWO_BY_TWO), {
    covered: true,
    more: [
      { id: "w-min", cells: other, minimized: true, above: true },
      { id: "w-below", cells: other },
    ],
  });
  await goToAiWindow(d.command)({ position: "左上", click: true });
  assert.deepEqual(d.cursor(), inputCentre(TWO_BY_TWO.左上!));
  assert.equal(d.underCursor(), ORCA_ID);
});

test("Orca 沒有開時，工具失敗，回傳老師看得懂的原因，游標不動", async () => {
  const d = fakeOrca([], { open: false });
  await assert.rejects(goToAiWindow(d.command)({ position: "左上", click: true }), /Orca 沒有開/);
  assert.equal(d.cursor(), null);
  assert.deepEqual(d.clicks(), []);
  assert.deepEqual(d.log.filter((c) => !c.startsWith("list-windows")), [], "no focus change, no snapshot, no mouse");
});
