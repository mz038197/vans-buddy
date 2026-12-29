// The screens that the menu lists for the 視訊 (VC-765).
import { test } from "node:test";
import assert from "node:assert/strict";
import { videoSources } from "../main/screens";

const at = (id: number, x: number, y: number, width = 1920, height = 1080) => ({ id, bounds: { x, y, width, height } });

test("主要螢幕是螢幕 1，其他的從左到右、從上到下；同一組螢幕每次的號碼都一樣", () => {
  const displays = [at(5, 1920, 0), at(7, -1920, 0), at(3, 0, 0), at(9, -1920, 1080)];
  const names = (list: typeof displays) => videoSources(list, 3).map(({ id, name }) => `${name}=${id}`);
  assert.deepEqual(names(displays), ["螢幕 1=3", "螢幕 2=7", "螢幕 3=9", "螢幕 4=5"]);
  assert.deepEqual(names([...displays].reverse()), names(displays));
});

test("位置是實際的像素，和 desktop_list_displays 的一樣", () => {
  const [, two] = videoSources([at(1, 0, 0), at(2, -238, 1080, 1440, 900)], 1, (b) => (b.y ? { x: -475, y: 1080, width: 2880, height: 1800 } : b));
  assert.equal(two.place, "左上角 (-475, 1080)，2880×1800");
});
