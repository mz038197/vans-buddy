// The three 組員 at work (ADR 0014), with a fake Claude Code behind the real ACP client, the real HTTP hooks and the real 夥伴 MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { aMoment } from "./fake-gate";
import { teacherSays } from "./fake-call";
import { atWork, DELETE, LONG, longWork, ONE_THING, reads, register, say, wants } from "./fake-team";

const turns = (w: Awaited<ReturnType<typeof atWork>>) => w.lines().filter((line) => line.promptOver).length;

test("三件事同時做：每個組員做自己的，也只用自己的名字說話", async (t) => {
  const one = (name: string) => [[[say("start", `正在做${name}。`, name)], [longWork(name, 900)], [say("done", `${name}好了。`, name)]]];
  const w = await atWork(t, { m1: one("講義"), m2: one("音樂"), m3: one("計時器") }, [...ONE_THING, ...wants(4000, "放音樂"), ...wants(7500, "開計時器")], { passMs: 12_500 });
  await w.until(() => w.ran().filter((tool) => tool === LONG).length === 3);
  assert.deepEqual(w.work.done, []);
  await w.until(() => turns(w) === 3);
  await w.pass(3000);
  assert.deepEqual(w.work.done.sort(), ["計時器", "講義", "音樂"].sort());
  for (const name of ["講義", "音樂", "計時器"]) assert.ok(w.said().some((text) => text.includes(`${name}好了。`)), name);
});

test("改一件：話插進正在做的那一輪，組員讀了以後照新的話做；別的組員沒有收到", async (t) => {
  const w = await atWork(t, { m1: [[[longWork("第一章", 700)]]], m2: [[[longWork("音樂", 1500)]]], steered: { m1: [[[longWork("第二章", 50)]]] } },
    [...ONE_THING, ...wants(4000, "放音樂"), ...wants(7500, "講義改成第二章")], { passMs: 8500 });
  w.jev.answer = (said) => ({ choice: said === "講義改成第二章" ? 1 : "新的事" });
  await w.until(() => w.ran().length === 2);
  await w.pass(4000);
  await w.until(() => turns(w) === 2);
  assert.deepEqual(w.work.done, ["第一章", "第二章", "音樂"]);
  assert.equal(w.got("_session/steering").length, 1);
  assert.match(w.got("_session/steering")[0], /老師：講義改成第二章/);
});

test("停：正在跑的工具馬上停，後面的步驟不做；同一個組員接著做下一件事", async (t) => {
  const w = await atWork(t, { m1: [[[longWork("講義", 60_000)], [longWork("下一步", 10)]], [[longWork("音樂", 10)]]] }, [...ONE_THING, ...teacherSays(5000, ["停"]), ...wants(8000, "放音樂")], { passMs: 5400 });
  await w.until(() => w.begun.length === 1);
  await w.pass(3500);
  await w.until(() => w.work.stopped.length === 1);
  assert.ok(w.said().some((text) => text.includes("停掉了")), w.said().join());
  await w.pass(4000);
  await w.until(() => w.work.done.length === 1);
  assert.deepEqual(w.work, { done: ["音樂"], stopped: ["講義"] });
});

test("問和回答：刪除以前先問，老師同意以後才登記，然後才刪；別的組員沒有這個同意", async (t) => {
  const w = await atWork(t, {
    m1: [[[DELETE], [say("question", "要刪除舊名單嗎？", "舊名單")]], [[register("delete")], [DELETE]]],
    m2: [[[{ tool: "Read", ms: 100 }], [DELETE]]],
  }, [...ONE_THING, ...wants(4000, "整理別的"), ...reads(9000, "舊名單", "要刪除舊名單嗎？"), ...wants(15_000, "好，刪掉")], { passMs: 5400 });
  w.jev.answer = (said) => ({ choice: said === "好，刪掉" ? 1 : "新的事" });
  await w.pass(4000);
  await w.until(() => turns(w) === 2);
  assert.match(w.told()[0], /老師還沒有同意/);
  assert.ok(!w.ran().includes("Bash"));
  assert.ok(w.said().some((text) => text.includes("要刪除舊名單嗎？")));
  await w.pass(12_000);
  await w.until(() => turns(w) === 3);
  assert.equal(w.ran().filter((tool) => tool === "Bash").length, 1);
  assert.equal(w.told().filter((text) => /老師還沒有同意/.test(text)).length, 2);
});

test("一個組員的 Claude Code 不見了：老師知道哪一件停了，別的照樣做完，那個組員之後能再做事", async (t) => {
  const w = await atWork(t, { m1: [[[{ tool: "Bash", how: "gone", ms: 0 }]]], m2: [[[longWork("音樂", 800)]]], again: { m1: [[[longWork("新的", 10)]]], m2: [], m3: [[[longWork("新的", 10)]]] } },
    [...ONE_THING, ...wants(4000, "放音樂"), ...wants(12_000, "再做一件")], { passMs: 9000 });
  await w.until(() => w.logged.some((line) => line.includes("ended by itself: m1")));
  await w.pass(3000);
  assert.ok(w.said().some((text) => /講義/.test(text)), w.said().join());
  await w.until(() => w.work.done.includes("音樂"));
  await w.pass(9000);
  await w.until(() => w.work.done.includes("新的"));
  assert.equal(w.lines().filter((line) => line.method === "session/new").length, 4);
});

test("技能開的幫手也受停的影響：它的步驟不再做", async (t) => {
  const w = await atWork(t, { m1: [[[{ tool: "Skill", inside: [[{ tool: "Read", ms: 500 }], [{ tool: "Edit" }]] }], [{ tool: "Write" }]]] }, [...ONE_THING, ...teacherSays(5000, ["停"])], { passMs: 5400 });
  await w.until(() => w.ran().includes("Read"));
  await w.pass(3500);
  await w.until(() => turns(w) === 1);
  await new Promise((resolve) => setTimeout(resolve, 700));
  await aMoment();
  assert.deepEqual(w.ran(), ["Skill", "Read"]);
});

test("Jev 沒有回答時：話交給有空的組員，它用 pass_on 把原話轉給做那件事的組員", async (t) => {
  const passOn = { tool: "mcp__vans__pass_on", input: { to: "m1" } };
  const w = await atWork(t, { m1: [[[longWork("第一章", 900)]]], m2: [[[passOn]]], steered: { m1: [[[longWork("第二章", 10)]]] } }, [...ONE_THING, ...wants(4000, "改成第二章")], { passMs: 5400 });
  w.jev.answer = () => Promise.reject(new Error("no answer"));
  await w.until(() => w.ran().length === 1);
  await w.pass(4500);
  await w.until(() => turns(w) === 2);
  assert.deepEqual(w.work.done, ["第一章", "第二章"]);
  assert.match(w.got("_session/steering")[0], /老師：改成第二章/);
});
