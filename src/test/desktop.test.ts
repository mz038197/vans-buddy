// 操作畫面 (ticket #5): the 夥伴核心 prepares agent-desktop before it starts Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buddy } from "../core/buddy";
import { audio, FakeAgent, makeFakes } from "./fakes";

/** A fake agent-desktop. `fail` makes prepare() reject with that reason. */
function fakeDesktop(log: string[], fail?: string) {
  return {
    prepare: async () => {
      log.push("desktop:prepare");
      if (fail) throw new Error(fail);
    },
  };
}

test("啟動時先準備 agent-desktop，再啟動 Claude Code", async () => {
  const f = makeFakes();
  const order: string[] = [];
  f.ports.desktop = fakeDesktop(order);
  const agentStart = f.agent.start.bind(f.agent);
  f.agent.start = () => (order.push("agent:start"), agentStart());
  const buddy = new Buddy(f.ports);
  await buddy.start();
  assert.deepEqual(order, ["desktop:prepare", "agent:start"]);
  assert.equal(f.view.state, "idle");
});

test("agent-desktop 不存在或啟動失敗時，夥伴顯示清楚的錯誤", async () => {
  const f = makeFakes();
  f.ports.desktop = fakeDesktop([], "找不到 agent-desktop 程式");
  const buddy = new Buddy(f.ports);
  await buddy.start();
  assert.equal(f.view.state, "error");
  assert.match(f.view.bubble ?? "", /agent-desktop/);
  assert.match(f.view.bubble ?? "", /操作畫面/);
  assert.match(f.view.bubble ?? "", /找不到 agent-desktop 程式/);
});

test("agent-desktop 失敗時，Claude Code 仍然啟動，其他指令照常可用", async () => {
  const f = makeFakes({ transcript: "夥伴，現在幾點" });
  f.ports.desktop = fakeDesktop([], "啟動失敗");
  const buddy = new Buddy(f.ports);
  await buddy.start();
  assert.equal(f.agent.startCalls, 1);
  f.clock.advance(10_000); // the error goes away
  assert.equal(f.view.state, "idle");
  buddy.click();
  f.clock.advance(1500);
  buddy.click();
  await buddy.recorded(audio());
  assert.deepEqual(f.agent.prompts, ["現在幾點"]);
});

test("Claude Code 也啟動失敗時，顯示 Claude Code 的錯誤", async () => {
  const agent = new FakeAgent();
  const f = makeFakes({ agent });
  f.ports.desktop = fakeDesktop([], "啟動失敗");
  const buddy = new Buddy(f.ports);
  const started = buddy.start();
  await new Promise((r) => setImmediate(r));
  await agent.failStart("Claude 還沒登入");
  await started;
  assert.equal(f.view.state, "error");
  assert.match(f.view.bubble ?? "", /Claude 還沒登入/);
});
