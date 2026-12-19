// VC-329 trial C, with a fake clock and no earphone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgePresses, PressTrial, SETTLE_MS, WAIT_MS, type Press } from "../trial/earphone-presses";

/** A teacher who answers each request with `answer(request number)`. Time passes by itself. */
async function play(answer: (n: number, want: Press) => Press[], slips: boolean[] = [], stopAt = Infinity) {
  let requests = 0;
  let heard = 0;
  let timer: { fn: () => void; ms: number } | null = null;
  const waits: number[] = [];
  const trial = new PressTrial({
    clock: { now: () => 0, setTimeout: (fn, ms) => (timer = { fn, ms }), clearTimeout: (h) => void (timer === h && (timer = null)) },
    ask: async (want) => {
      const n = ++requests;
      setImmediate(() => {
        if (n === stopAt) return trial.stop();
        for (const p of answer(n, want)) trial.pressed(p);
        const due = timer!;
        waits.push(due.ms);
        due.fn();
      });
    },
    heard: () => void heard++,
    received: async () => {},
    teacherSlipped: async () => slips.shift() ?? false,
  });
  return { tries: await trial.run(), waits, heard };
}

test("40 次都對時合格；有收到按鍵時多等 1.5 秒看有沒有第二個", async () => {
  const { tries, waits, heard } = await play((_, want) => [want]);
  assert.equal(heard, 40);
  assert.equal(tries.length, 40);
  assert.equal(judgePresses(tries).pass, true);
  assert.ok(waits.every((ms) => ms === SETTLE_MS));
});

test("每種各錯 1 次還合格，其中一種錯 2 次就不合格", async () => {
  const one = await play((n, want) => (n === 3 || n === 25 ? [] : [want]));
  assert.equal(judgePresses(one.tries).pass, true);
  assert.equal(one.waits[2], WAIT_MS);
  const two = judgePresses((await play((n, want) => (n === 25 || n === 30 ? ["single", "single"] : [want]))).tries);
  assert.equal(two.pass, false);
  assert.ok(two.lines.includes("按兩下：18/20 次正確"));
  assert.ok(two.lines.includes("按兩下第 5 次錯：按一下、按一下"));
});

test("老師自己按錯的那次不計算，會重做，也寫在結果裡", async () => {
  const { tries } = await play((n, want) => (n === 1 ? ["double"] : [want]), [true]);
  assert.equal(tries.length, 41);
  const r = judgePresses(tries);
  assert.equal(r.pass, true);
  assert.ok(r.lines.includes("按一下：20/20 次正確"));
  assert.ok(r.lines.includes("Vans 說自己按錯、不計算的：1 次"));
});

test("中途停止時，沒有結論，留下做完的次數", async () => {
  const { tries } = await play((_, want) => [want], [], 4);
  const r = judgePresses(tries);
  assert.equal(r.pass, null);
  assert.ok(r.lines.includes("按一下：3/3 次正確"));
});
