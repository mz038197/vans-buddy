import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { EarphoneKeySource } from "../main/earphone-key";
import { SettingsStore } from "../main/settings";
import type { HelperProcess } from "../main/helper-process";

test("耳機鍵預設關閉；存成開啟後，下次啟動沿用", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
  assert.equal(new SettingsStore(dir).load().earphoneKey, false);
  new SettingsStore(dir).update({ earphoneKey: true });
  assert.equal(new SettingsStore(dir).load().earphoneKey, true);
});

/**
 * A fake 耳機鍵輔助程式: the test writes its stdout lines. With slowExit, kill() does not end the process:
 * the test calls exit() later, as Windows does when the real process takes time to end.
 */
function fakeHelper(slowExit = false) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    killed: false,
    kill() {
      proc.killed = true;
      if (!slowExit) proc.emit("exit", null);
      return true;
    },
  });
  const say = (line: string) => stdout.write(line + "\n");
  return { proc, say, exit: () => proc.emit("exit", null) };
}
const tick = () => new Promise((r) => setImmediate(r));

function startSource(slowExit = false) {
  const helpers: ReturnType<typeof fakeHelper>[] = [];
  const events: string[] = [];
  const source = new EarphoneKeySource(
    () => {
      const h = fakeHelper(slowExit);
      helpers.push(h);
      return h.proc as unknown as HelperProcess;
    },
    {
      pressed: () => events.push("pressed"),
      doublePressed: () => events.push("double"),
      exited: (code) => events.push(`exited ${code}`),
    },
  );
  source.start();
  const current = () => helpers[helpers.length - 1];
  return { source, events, helpers, say: (line: string) => current().say(line), current };
}

test("耳機鍵按一下（PLAY 或 PAUSE）各算一次按壓", async () => {
  const h = startSource();
  h.say("READY");
  h.say("BUTTON PLAY");
  h.say("BUTTON PAUSE");
  await tick();
  assert.deepEqual(h.events, ["pressed", "pressed"]);
});

test("耳機鍵按兩下（NEXT）算一次按兩下；AirPods 的按三下（NEXT 再 PAUSE）是按兩下加按一下", async () => {
  const h = startSource();
  h.say("READY");
  h.say("BUTTON NEXT");
  h.say("BUTTON NEXT");
  h.say("BUTTON PAUSE");
  await tick();
  assert.deepEqual(h.events, ["double", "double", "pressed"]);
});

test("PREVIOUS 和不認得的按鈕不觸發任何事", async () => {
  const h = startSource();
  h.say("READY");
  h.say("BUTTON PREVIOUS");
  h.say("BUTTON STOP");
  h.say("BUTTON");
  h.say("hello");
  await tick();
  assert.deepEqual(h.events, []);
});

test("輔助程式意外結束時通知主程式；stop() 造成的結束不算", () => {
  const a = startSource();
  a.current().proc.emit("exit", 1);
  assert.deepEqual(a.events, ["exited 1"]);
  const b = startSource();
  b.source.stop();
  assert.equal(b.current().proc.killed, true);
  assert.deepEqual(b.events, []);
});

test("停止後再啟動（開關關了又開），耳機鍵照常運作", async () => {
  const h = startSource();
  h.say("READY");
  await tick();
  h.source.stop();
  h.source.start();
  assert.equal(h.helpers.length, 2);
  assert.equal(h.helpers[0].proc.killed, true);
  h.say("READY");
  h.say("BUTTON PAUSE");
  await tick();
  assert.deepEqual(h.events, ["pressed"]);
});

test("開關連續開、關、開（中間多送一次開），最後只有一個輔助程式在執行", async () => {
  const h = startSource();
  h.source.start();
  h.source.stop();
  h.source.start();
  h.source.start();
  const running = h.helpers.filter((x) => !x.proc.killed);
  assert.equal(running.length, 1);
  h.say("READY");
  h.say("BUTTON PAUSE");
  await tick();
  assert.deepEqual(h.events, ["pressed"]);
});

test("輔助程式無法啟動（error 事件）時，當作意外結束通知主程式一次；再開啟會重新啟動", () => {
  const h = startSource();
  h.current().proc.emit("error", new Error("spawn powershell.exe ENOENT"));
  h.current().proc.emit("exit", -4058);
  assert.deepEqual(h.events, ["exited null"]);
  h.source.start();
  assert.equal(h.helpers.length, 2);
});

test("開關快速關了又開：舊的輔助程式結束後才啟動新的，兩個 SMTC 工作階段不會同時存在", async () => {
  const h = startSource(true);
  h.say("READY");
  await tick();
  h.source.stop();
  h.source.start();
  assert.equal(h.helpers.length, 1);
  h.helpers[0].exit();
  assert.equal(h.helpers.length, 2);
  h.say("READY");
  h.say("BUTTON PAUSE");
  await tick();
  assert.deepEqual(h.events, ["pressed"]);
});

test("開關快速關、開、關：舊的輔助程式結束後不啟動新的", () => {
  const h = startSource(true);
  h.source.stop();
  h.source.start();
  h.source.stop();
  h.helpers[0].exit();
  assert.equal(h.helpers.length, 1);
  assert.deepEqual(h.events, []);
});
