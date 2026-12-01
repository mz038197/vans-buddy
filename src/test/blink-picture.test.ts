// 預設的眨眼圖 (ticket SCRUM-13): the default blink picture pairs with the default picture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";

const ASSETS = path.join(__dirname, "..", "..", "assets");

type Png = { width: number; height: number; channels: number; pixels: Buffer };

/** Read an 8-bit, non-interlaced RGB or RGBA PNG into raw pixels. */
function readPng(file: string): Png {
  const data = readFileSync(file);
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (pos < data.length) {
    const length = data.readUInt32BE(pos);
    const type = data.toString("ascii", pos + 4, pos + 8);
    const body = data.subarray(pos + 8, pos + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const bitDepth = body[8];
      const colorType = body[9];
      const interlace = body[12];
      assert.equal(bitDepth, 8, `${file}: bit depth`);
      assert.equal(interlace, 0, `${file}: interlace`);
      channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
      assert.ok(channels, `${file}: color type ${colorType} is not RGB or RGBA`);
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      pixels[y * stride + x] = (line[x] + predictor) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** RGBA of one pixel; RGB pictures count as opaque. */
function rgba(png: Png, x: number, y: number): number[] {
  const i = (y * png.width + x) * png.channels;
  const p = png.pixels;
  return [p[i], p[i + 1], p[i + 2], png.channels === 4 ? p[i + 3] : 255];
}

// The two eye boxes (inside the glasses) on the 1024 x 1024 default picture, with a small margin.
const MARGIN = 4;
const EYES = [
  { x0: 298, y0: 336, x1: 374, y1: 390 },
  { x0: 496, y0: 344, x1: 574, y1: 398 },
];
const inEye = (x: number, y: number) =>
  EYES.some((e) => x >= e.x0 - MARGIN && x <= e.x1 + MARGIN && y >= e.y0 - MARGIN && y <= e.y1 + MARGIN);

test("預設的眨眼圖和預設主圖案的畫布一樣大，只有眼睛範圍的像素不一樣（眨眼時顏色、大小和位置都不跳）", () => {
  const main = readPng(path.join(ASSETS, "fadou-superhero.png"));
  const blink = readPng(path.join(ASSETS, "fadou-superhero-blink.png"));
  assert.deepEqual([blink.width, blink.height], [main.width, main.height]);
  assert.deepEqual([main.width, main.height], [1024, 1024]);

  const outside: string[] = [];
  let changedInEyes = 0;
  for (let y = 0; y < main.height; y++) {
    for (let x = 0; x < main.width; x++) {
      const a = rgba(main, x, y);
      const b = rgba(blink, x, y);
      if (a.every((v, i) => v === b[i])) continue;
      if (inEye(x, y)) changedInEyes++;
      else if (outside.length < 5) outside.push(`(${x},${y})`);
    }
  }
  assert.deepEqual(outside, [], "pixels outside the eye boxes changed");
  assert.ok(changedInEyes > 0, "the blink picture must close the eyes");
});
