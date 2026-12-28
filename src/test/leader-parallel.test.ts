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
  await w.until(() => w.started.length === 3 && w.told().length > 0);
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

// ---- one 畫面 ----

const CLICK = "mcp__agent-desktop__desktop_click";
const TYPE = "mcp__agent-desktop__desktop_type";
const SNAPSHOT = "mcp__agent-desktop__desktop_snapshot";
const FOCUS = "mcp__agent-desktop__desktop_focus_window";

/** 組員 m1, m2 … work, and the test does their steps itself, through the 工具關卡. */
async function working(count: number, script = ONE_THING) {
  const w = await inCall(script);
  await w.to(5000);
  const { toolGate } = w.buddy;
  let n = 0;
  /** A step: `result` is undefined while it waits, and null when it runs. */
  const step = (member: string, tool: string, input = {}) => {
    const id = `s${++n}`;
    const one = { result: undefined as string | null | undefined, end: async (ok = true) => (toolGate.ended(id, ok), toolGate.batchOver([id], member), await w.pass()) };
    void toolGate.mayRun(id, tool, member, input).then((result) => (one.result = result));
    return one;
  };
  const begin = async (thing: string, id: string) => {
    const one = step("", "Agent", { description: thing });
    w.buddy.memberChanged(id, true);
    await one.end();
  };
  for (let i = 1; i <= count; i++) await begin(`第 ${i} 件`, `m${i}`);
  /** The step runs, and is over. */
  const does = async (member: string, tool: string) => {
    const one = step(member, tool);
    await w.pass();
    assert.equal(one.result, null, `${member} ${tool}`);
    await one.end();
  };
  /** The 組長 calls it again. */
  const call = async (member: string) => {
    const one = step("", "SendMessage", { to: member });
    await w.pass();
    assert.equal(one.result, null);
    await one.end();
    w.buddy.memberChanged(member, true);
  };
  return { ...w, step, does, begin, call };
}

test("一次只有一個組員用畫面：它做完以前，別的組員用畫面的步驟都等；不用畫面的步驟不用等", async (t) => {
  const w = await atWork(t, {
    prompts: [[[
      startThing("畫圖", "m1", [{ tool: FOCUS, ms: 100 }], [{ tool: "Read", ms: 300 }], [{ tool: TYPE, ms: 100 }]),
      startThing("打開講義", "m2", [{ tool: OPEN }]),
      startThing("查天氣", "m3", [{ tool: "WebSearch", ms: 50 }], [{ tool: "WebFetch" }]),
    ]]],
  });
  await w.until(() => w.ran().includes(OPEN));
  const ran = w.ran().filter((tool) => tool !== "Agent");
  assert.deepEqual(ran.filter((tool) => [FOCUS, TYPE, OPEN].includes(tool)), [FOCUS, TYPE, OPEN]);
  assert.ok(ran.indexOf("WebFetch") < ran.indexOf(TYPE), ran.join());
  assert.deepEqual(w.told(), []);
});

test("先到先用；一個組員失敗或被停掉時，畫面讓給下一個", async () => {
  const w = await working(3);
  await w.does("m1", FOCUS);
  const [third, second] = [w.step("m3", FOCUS), w.step("m2", FOCUS)];
  await w.pass();
  assert.deepEqual([third.result, second.result], [undefined, undefined]);
  // The step fails, and so does the work of m1.
  await w.step("m1", CLICK).end(false);
  assert.equal(third.result, undefined);
  w.buddy.memberChanged("m1", false);
  await w.pass();
  assert.deepEqual([third.result, second.result], [null, undefined]);
  w.buddy.stopMember("m3");
  await w.pass();
  assert.equal(second.result, null);
});

test("在等畫面的組員被停掉：那一步不做，也不擋住後面的", async () => {
  const w = await working(3);
  await w.does("m1", FOCUS);
  const [second, third] = [w.step("m2", FOCUS), w.step("m3", FOCUS)];
  w.buddy.stopMember("m2");
  await w.pass();
  assert.deepEqual([second.result, third.result], [TEXT.stepsStopped, undefined]);
  w.buddy.memberChanged("m1", false);
  await w.pass();
  assert.equal(third.result, null);
});

test("被關卡擋下的步驟不佔畫面", async () => {
  const w = await working(2);
  const close = w.step("m1", "mcp__agent-desktop__desktop_close_app");
  const other = w.step("m2", FOCUS);
  await w.pass();
  assert.deepEqual([close.result, other.result], [TEXT.needsConsent(["close"]), null]);
});

test("老師聽寫時，用畫面的步驟等它做完，其他的照做；聽寫完，先給原來用畫面的那一個", async () => {
  const w = await working(2);
  await w.does("m1", FOCUS);
  w.buddy.dictating(true);
  const [other, own] = [w.step("m2", FOCUS), w.step("m1", TYPE)];
  await w.pass();
  assert.deepEqual([other.result, own.result], [undefined, undefined]);
  w.buddy.dictating(false);
  await w.pass();
  assert.deepEqual([other.result, own.result], [undefined, null]);
});

test("聽寫時，不用畫面的步驟不等", async () => {
  const w = await working(1);
  w.buddy.dictating(true);
  await w.does("m1", "Read");
});

test("佔著畫面的組員 2 分鐘沒有用，而且有人在等時才讓出；它回來時要先重新讀取視窗", async () => {
  const w = await working(2);
  await w.does("m1", FOCUS);
  await w.pass(5 * 60_000);
  // Nobody waits, so it still has it.
  await w.does("m1", TYPE);
  const other = w.step("m2", FOCUS);
  await w.pass(119_000);
  assert.equal(other.result, undefined);
  await w.pass(2000);
  assert.equal(other.result, null);
  await other.end();
  const back = w.step("m1", TYPE);
  w.buddy.memberChanged("m2", false);
  await w.pass();
  assert.equal(back.result, TEXT.readFirst);
  await back.end();
  await w.does("m1", SNAPSHOT);
  await w.does("m1", TYPE);
});

test("用畫面的那一步做很久時，不算沒有用；掛斷也不讓出畫面", async () => {
  const w = await working(2);
  const long = w.step("m1", TYPE);
  const other = w.step("m2", FOCUS);
  w.buddy.click();
  await w.pass(5 * 60_000);
  assert.equal(other.result, undefined);
  await long.end();
  await w.pass(121_000);
  assert.equal(other.result, null);
});

test("等畫面等了 9 分鐘：夥伴先回答，組員知道再呼叫一次；之後照樣輪得到", async () => {
  const w = await working(2);
  const long = w.step("m1", TYPE);
  const other = w.step("m2", FOCUS);
  await w.pass(9 * 60_000 + 100);
  assert.equal(other.result, TEXT.waitedTooLong);
  await other.end();
  const again = w.step("m2", FOCUS);
  await long.end();
  w.buddy.memberChanged("m1", false);
  await w.pass();
  assert.equal(again.result, null);
});

// ---- the instructions ----

test("組長的說明：最多同時做 3 件，排隊的事之後自己開始；沒有留下一次只做一件", () => {
  for (const part of ["最多 3 件，每一件用自己的組員", "夥伴會擋下，並告訴老師它在排隊", "再馬上派排隊的下一件"]) assert.ok(LEAD_RULES.includes(part), part);
  assert.doesNotMatch(LEAD_RULES, /一次只做一件/);
});
