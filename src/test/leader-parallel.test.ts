// Three 組員 at the same time, and one 畫面 (ADR 0010 and 0012, VC-655). Everything is fake: the 通話, the 組長, the 組員 and their work.
// Most tests have the real ACP client, 工具關卡 hooks and 夥伴 MCP, because the 工具關卡 decides about each step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { LEAD_RULES } from "../main/team-rules";
import type { FakeStep } from "./fake-acp-agent";
import { ask, atWork, inCall, longWork, ONE_THING, OPEN, permit, register, say, startThing, stopMember, tell } from "./fake-team";

type Work = Awaited<ReturnType<typeof atWork>>;
const queued = (w: Work) => w.said().map((s) => s.text).filter((text) => text.startsWith("排隊："));

// ---- three at the same time ----

test("同一批派 4 個組員：3 個同時做，第 4 個被擋，老師聽到它在排隊；一個做完以後它自己開始", async (t) => {
  const fourth = startThing("寫公告", "m4", [longWork("公告", 50)]);
  const w = await atWork(t, {
    prompts: [[[startThing("打開講義", "m1", [longWork("講義", 500)]), startThing("查天氣", "m2", [longWork("天氣", 1500)]), startThing("找照片", "m3", [longWork("照片", 1500)]), fourth]]],
    ends: [[[fourth]]],
  });
  await w.until(() => w.started.length === 3);
  assert.deepEqual(w.work.done, []);
  assert.deepEqual(w.told(), [TEXT.membersFull]);
  assert.deepEqual(queued(w), ["排隊：「寫公告」等前面的事做完再做。"]);
  await w.until(() => w.work.done.includes("公告"));
  assert.deepEqual(w.work.done, ["講義", "公告"]);
  assert.equal(queued(w).length, 1);
});

test("已經有 3 件在做時，組長叫回做完的組員，那一件也排隊；同一件事只告訴老師一次", async () => {
  const w = await inCall(ONE_THING);
  await w.to(5000);
  const { toolGate } = w.buddy;
  for (const id of ["m1", "m2", "m3"]) {
    assert.equal(await toolGate.mayRun(`a-${id}`, "Agent", "", { description: `${id} 的事` }), null);
    w.buddy.memberChanged(id, true);
    toolGate.ended(`a-${id}`, true);
    toolGate.batchOver([`a-${id}`]);
  }
  w.buddy.memberChanged("m1", false);
  assert.equal(await toolGate.mayRun("a4", "Agent", "", { description: "寫公告" }), null);
  w.buddy.memberChanged("m4", true);
  toolGate.batchOver(["a4"]);
  for (const id of ["c1", "c2"]) {
    assert.equal(await toolGate.mayRun(id, "SendMessage", "", { to: "m1" }), TEXT.membersFull);
    toolGate.batchOver([id]);
  }
  // One that works already gets its 補充.
  assert.equal(await toolGate.mayRun("c3", "SendMessage", "", { to: "m2" }), null);
  toolGate.batchOver(["c3"]);
  assert.deepEqual(w.said().map((s) => s.text).filter(Boolean), ["排隊：「m1 的事」等前面的事做完再做。"]);
  w.buddy.memberChanged("m2", false);
  assert.equal(await toolGate.mayRun("c4", "SendMessage", "", { to: "m1" }), null);
  toolGate.batchOver(["c4"]);
  // It has the place already, before anything told that it works again.
  assert.equal(await toolGate.mayRun("a5", "Agent", "", { description: "查天氣" }), TEXT.membersFull);
});

test("開組員失敗，或叫回組員失敗時，只空出那一個的位置；其他的名稱不會弄錯", async () => {
  const w = await inCall(ONE_THING);
  await w.to(5000);
  const { toolGate } = w.buddy;
  const start = (id: string, description: string) => toolGate.mayRun(id, "Agent", "", { description });
  assert.equal(await start("a1", "打開講義"), null);
  toolGate.ended("a1", true);
  assert.equal(await start("a2", "查天氣"), null);
  toolGate.ended("a2", false);
  toolGate.batchOver(["a1", "a2"]);
  assert.equal(await start("a3", "找照片"), null);
  toolGate.ended("a3", true);
  assert.equal(await start("a4", "寫公告"), null);
  toolGate.ended("a4", true);
  assert.equal(await start("a5", "寄信"), TEXT.membersFull);
  for (const id of ["m1", "m3", "m4"]) w.buddy.memberChanged(id, true);
  assert.match(w.buddy.stopMember("m3"), /「找照片」（組員 m3）/);
});

// ---- the instructions ----

test("組長的說明：最多同時做 3 件，排隊的事之後自己開始；沒有留下一次只做一件", () => {
  for (const part of ["最多 3 件，每一件用自己的組員", "夥伴會擋下，並告訴老師它在排隊", "再馬上派排隊的下一件"]) assert.ok(LEAD_RULES.includes(part), part);
  assert.doesNotMatch(LEAD_RULES, /一次只做一件/);
});
