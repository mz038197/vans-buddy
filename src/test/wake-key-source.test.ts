import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { SettingsStore } from "../main/settings";
import type { HelperProcess } from "../main/helper-process";
import { WakeKeySource } from "../main/wake-key";

test("喚醒鍵存在設定 JSON，下次啟動沿用", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
  assert.equal(new SettingsStore(dir).load().wakeKey, null);
  new SettingsStore(dir).update({ wakeKey: 0x22 });
  assert.equal(new SettingsStore(dir).load().wakeKey, 0x22);
});

/** A fake hook helper: the test writes its stdout lines and reads its stdin commands. */
function fakeHook() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const commands: string[] = [];
  let buffer = "";
  stdin.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    commands.push(...lines);
  });
  const proc = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    killed: false,
    kill() {
      proc.killed = true;
      proc.emit("exit", null);
      return true;
    },
  });
  const say = (line: string) => stdout.write(line + "\n");
  return { proc, commands, say };
}
const tick = () => new Promise((r) => setImmediate(r));

function startSource(wakeKey: number | null) {
  const hook = fakeHook();
  const events: string[] = [];
  const source = new WakeKeySource(() => hook.proc as unknown as HelperProcess, {
    down: () => events.push("down"),
    up: () => events.push("up"),
    seen: (vk) => events.push(`seen ${vk}`),
  });
  source.start(wakeKey);
  return { ...hook, events, source };
}

test("輔助程式準備好後，送出目前的喚醒鍵；按下與放開變成事件", async () => {
  const h = startSource(0x22);
  h.say("READY");
  await tick();
  assert.deepEqual(h.commands, ["key 34"]);
  h.say("DOWN 34");
  h.say("DOWN 34");
  h.say("UP 34");
  await tick();
  assert.deepEqual(h.events, ["down", "down", "up"]);
});

test("沒有設定喚醒鍵時，輔助程式不攔任何按鍵", async () => {
  const h = startSource(null);
  h.say("READY");
  await tick();
  assert.deepEqual(h.commands, ["key 0"]);
});

test("偵測模式：開啟後才回報其他按鍵；設成喚醒鍵後關閉偵測", async () => {
  const h = startSource(null);
  h.say("READY");
  await tick();
  h.source.detect(true);
  h.say("SEEN 34");
  await tick();
  assert.deepEqual(h.events, ["seen 34"]);
  h.source.setKey(34);
  await tick();
  assert.deepEqual(h.commands, ["key 0", "detect 1", "detect 0", "key 34"]);
});

test("輔助程式還沒準備好時收到的設定，等準備好再送", async () => {
  const h = startSource(null);
  h.source.setKey(0x21);
  await tick();
  assert.deepEqual(h.commands, []);
  h.say("READY");
  await tick();
  assert.deepEqual(h.commands, ["key 33"]);
});

test("結束時關掉輔助程式，喚醒鍵不再被攔下", () => {
  const h = startSource(0x22);
  h.source.stop();
  assert.equal(h.proc.killed, true);
});

test("不認得的輸出行被略過", async () => {
  const h = startSource(0x22);
  h.say("READY");
  h.say("hello");
  h.say("DOWN abc");
  await tick();
  assert.deepEqual(h.events, []);
});

test("喚醒鍵輔助程式無法啟動（error 事件）時，當作意外結束通知主程式一次", () => {
  const hook = fakeHook();
  const events: string[] = [];
  const source = new WakeKeySource(() => hook.proc as unknown as HelperProcess, {
    down: () => events.push("down"),
    up: () => events.push("up"),
    seen: (vk) => events.push(`seen ${vk}`),
    exited: (code) => events.push(`exited ${code}`),
  });
  source.start(0x22);
  hook.proc.emit("error", new Error("spawn powershell.exe ENOENT"));
  hook.proc.emit("exit", -4058);
  assert.deepEqual(events, ["exited null"]);
});

test("輔助程式只攔喚醒鍵：其他鍵的按下與放開不算數", async () => {
  const h = startSource(0x22);
  h.say("READY");
  h.say("DOWN 33");
  h.say("UP 33");
  h.say("DOWN 34");
  await tick();
  assert.deepEqual(h.events, ["down"]);
});

test("改喚醒鍵馬上生效，不用重新啟動；舊的鍵不再算數", async () => {
  const h = startSource(0x22);
  h.say("READY");
  await tick();
  h.source.setKey(0x74);
  await tick();
  assert.deepEqual(h.commands, ["key 34", "key 116"]);
  h.say("DOWN 34");
  h.say("DOWN 116");
  await tick();
  assert.deepEqual(h.events, ["down"]);
});

test("按住舊的喚醒鍵時改了設定：舊的鍵當作放開，新的鍵下次按下照常算數", async () => {
  const h = startSource(0x22);
  h.say("READY");
  h.say("DOWN 34");
  await tick();
  h.source.setKey(0x74);
  h.say("UP 34");
  h.say("DOWN 116");
  await tick();
  assert.deepEqual(h.events, ["down", "up", "down"]);
});

test("沒有按住時改了設定，不多送放開", async () => {
  const h = startSource(0x22);
  h.say("READY");
  h.say("DOWN 34");
  h.say("UP 34");
  await tick();
  h.source.setKey(0x74);
  assert.deepEqual(h.events, ["down", "up"]);
});
