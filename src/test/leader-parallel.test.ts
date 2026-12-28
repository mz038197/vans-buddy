// Three 組員 at the same time, and one 畫面 (ADR 0010 and 0012, VC-655). Everything is fake: the 通話, the 組長, the 組員 and their work.
// Most tests have the real ACP client, 工具關卡 hooks and 夥伴 MCP, because the 工具關卡 decides about each step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { LEAD_RULES, MEMBER_RULES } from "../main/team-rules";
import type { FakeStep } from "./fake-acp-agent";
import { delegation, teacherSays } from "./fake-call";
import { ask, atWork, inCall, longWork, ONE_THING, OPEN, permit, register, say, startThing, stopMember, tell } from "./fake-team";

type Team = Awaited<ReturnType<typeof working>>;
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
  await third.end();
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

test("不能做的步驟馬上被擋，不等畫面、聽寫或空位，也不佔畫面：組長用畫面的工具，和沒有同意的步驟", async () => {
  const w = await working(2);
  await w.does("m1", FOCUS);
  w.buddy.dictating(true);
  const [leader, close] = [w.step("", CLICK), w.step("m2", "mcp__agent-desktop__desktop_close_app")];
  await w.pass();
  assert.deepEqual([leader.result, close.result], [TEXT.onlyMembersWork, TEXT.needsConsent(["close"])]);
  await close.end(false);
  await leader.end(false);
  w.buddy.dictating(false);
  w.buddy.memberChanged("m1", false);
  await w.step("", OPEN).end(false);
  await w.does("m2", FOCUS);
});

test("還沒報到的組員在等畫面時說「全部停」：它的步驟不做", async () => {
  const w = await working(1);
  await w.does("m1", FOCUS);
  const start = w.step("", "Agent", { description: "打開講義" });
  const early = w.step("m9", FOCUS);
  await w.pass();
  assert.deepEqual([start.result, early.result], [null, undefined]);
  w.buddy.stopAll();
  await w.pass(4000);
  assert.equal(early.result, TEXT.stepsStopped);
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

// ---- a 組員 that waits for the teacher ----

const TEN_MINUTES = 10 * 60_000;
const answer = (startMs: number, text: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + 2000)];
const question = (text: string, member: string | undefined, read = 1, about = 1) => ({ kind: "question" as const, text, about, read, member, thing: `${member} 的事` });
const permission = (tool: string) => ({ tool, title: tool, options: [{ optionId: "no", kind: "reject_once" as const }, { optionId: "yes", kind: "allow_once" as const }] });

test("停下來問老師的組員讓出畫面，也不算在 3 件裡；別人的步驟不用等它的回答", async () => {
  const w = await working(3);
  await w.does("m1", FOCUS);
  const other = w.step("m2", FOCUS);
  w.buddy.memberChanged("m1", false);
  w.buddy.say(question("哪一份講義？", "m1"));
  await w.pass();
  assert.equal(other.result, null);
  await w.begin("寫公告", "m4");
  await w.does("m3", "Read");
});

test("老師回答以後，那個組員排在先問的前面拿畫面，而且先重新讀取視窗才能做同意的那一步", async () => {
  const w = await working(3, [...ONE_THING, ...answer(9000, "第一份")]);
  await w.does("m1", FOCUS);
  w.buddy.memberChanged("m1", false);
  w.buddy.say(question("要按下去嗎？", "m1"));
  await w.does("m2", FOCUS);
  const early = w.step("m3", FOCUS);
  await w.to(13_000);
  await w.call("m1");
  const agreed = w.step("m1", CLICK);
  await w.pass();
  assert.deepEqual([early.result, agreed.result], [undefined, undefined]);
  w.buddy.memberChanged("m2", false);
  await w.pass();
  assert.deepEqual([early.result, agreed.result], [undefined, TEXT.readFirst]);
  await agreed.end();
  // A read that did not work is no read.
  const failed = w.step("m1", SNAPSHOT);
  await w.pass();
  await failed.end(false);
  const again = w.step("m1", CLICK);
  await w.pass();
  assert.equal(again.result, TEXT.readFirst);
  await again.end();
  await w.does("m1", SNAPSHOT);
  await w.does("m1", CLICK);
  assert.equal(early.result, undefined);
  w.buddy.memberChanged("m1", false);
  await w.pass();
  assert.equal(early.result, null);
});

test("讀取視窗和點擊在同一批：點擊先擋下，組員看過讀取的結果，下一批才能做", async () => {
  const w = await working(1, [...ONE_THING, ...answer(9000, "可以")]);
  w.buddy.memberChanged("m1", false);
  w.buddy.say(question("要按下去嗎？", "m1"));
  await w.to(13_000);
  await w.call("m1");
  const { toolGate } = w.buddy;
  const [read, click] = [toolGate.mayRun("r1", SNAPSHOT, "m1"), toolGate.mayRun("c1", CLICK, "m1")];
  assert.equal(await read, null);
  toolGate.ended("r1", true);
  assert.equal(await click, TEXT.lookFirst);
  toolGate.batchOver(["r1", "c1"], "m1");
  // It knows the window now, so later both can come together.
  await w.does("m1", CLICK);
  const [again, next] = [toolGate.mayRun("r2", SNAPSHOT, "m1"), toolGate.mayRun("c2", CLICK, "m1")];
  assert.equal(await again, null);
  toolGate.ended("r2", true);
  assert.equal(await next, null);
});

test("沒有用過畫面就問老師的組員，回答以後也要先讀取視窗；組長沒有填是哪個組員時也一樣", async () => {
  for (const named of ["m1", undefined]) {
    const w = await working(1, [...ONE_THING, ...answer(9000, "可以")]);
    w.buddy.memberChanged("m1", false);
    w.buddy.say(question("要按下去嗎？", named));
    await w.to(13_000);
    await w.call("m1");
    const agreed = w.step("m1", CLICK);
    await w.pass();
    assert.equal(agreed.result, TEXT.readFirst, String(named));
  }
});

test("回答來的時候已經有 3 件在做：那個組員先等，有一件做完才接著做；新的事不能排到它前面", async () => {
  const w = await working(3, [...ONE_THING, ...answer(9000, "第一份")]);
  w.buddy.memberChanged("m1", false);
  w.buddy.say(question("哪一份講義？", "m1"));
  await w.begin("寫公告", "m4");
  await w.to(13_000);
  await w.call("m1");
  const back = w.step("m1", "Read");
  await w.does("m2", "Read");
  assert.equal(back.result, undefined);
  w.buddy.memberChanged("m3", false);
  await w.pass();
  assert.equal(back.result, null);
  const fifth = w.step("", "Agent", { description: "寄信" });
  await w.pass();
  assert.equal(fifth.result, TEXT.membersFull);
});

test("兩個組員都要問：一次問一個；回答第二個以前叫別的組員，不會把第一個問題當成回答過", async () => {
  const w = await working(3, [...ONE_THING, ...answer(9000, "天氣要看明天的")]);
  for (const id of ["m1", "m2"]) w.buddy.memberChanged(id, false);
  w.buddy.say(question("哪一份講義？", "m1"));
  assert.equal(w.buddy.say(question("哪一張照片？", "m2")), TEXT.questionWaits("哪一份講義？", 1));
  await w.does("m3", "Read");
  await w.to(13_000);
  // The words were for m3. All three things came with message 1.
  await w.call("m3");
  assert.equal(w.buddy.say(question("哪一張照片？", "m2", 2)), TEXT.questionWaits("哪一份講義？", 1));
  await w.call("m1");
  assert.equal(w.buddy.say(question("哪一張照片？", "m2", 2)), TEXT.questionAsked);
});

test("等權限的組員讓出畫面，也不算在 3 件裡，組長知道排隊的事可以派了；問別的組員的事不算問過它", async () => {
  const w = await working(3, [...ONE_THING, ...answer(9000, "好")]);
  await w.does("m1", FOCUS);
  const fourth = w.step("", "Agent", { description: "寫公告" });
  await w.pass();
  assert.equal(fourth.result, TEXT.membersFull);
  await fourth.end();
  const other = w.step("m2", FOCUS);
  let result: string | null | undefined;
  void w.buddy.permissionRequest(permission("Bash"), "m1").then((r) => (result = r));
  await w.pass();
  assert.equal(other.result, null);
  assert.match(w.agent.prompts.at(-1)!, /權限請求 1.*現在有空位/);
  await w.begin("寫公告", "m4");
  w.buddy.memberChanged("m3", false);
  w.buddy.say(question("哪一張照片？", "m3"));
  await w.to(13_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionNotAsked);
  await w.pass(TEN_MINUTES);
  assert.equal(result, "no");
});

test("權限開關關掉時，老師同意用畫面的那一步：先擋下，組員重新讀取視窗後再做，不再問老師；同意只用一次", async (t) => {
  const again: FakeStep = tell("m1", [{ tool: CLICK, permission: true }], [{ tool: SNAPSHOT, permission: true }], [{ tool: CLICK, permission: true }], [{ tool: CLICK, permission: true }]);
  const w = await atWork(t, {
    prompts: [[[startThing("按開始", "m1", [{ tool: SNAPSHOT }], [{ tool: CLICK, permission: true }])]], [[{ ...ask("按開始", "要按「開始」嗎？"), input: { ...ask("按開始", "要按「開始」嗎？").input, member: "m1" } }]], [[permit(1, true)], [again]]],
  }, [...ONE_THING, ...answer(9000, "可以")]);
  await w.until(() => w.said().some((s) => s.text.endsWith("要按「開始」嗎？")));
  await w.pass(6000);
  // The second click is a new step, so it needs a new answer.
  await w.until(() => w.prompts().some((text) => text.includes("權限請求 2")));
  assert.ok(w.told().includes(TEXT.permissionLater("m1")));
  assert.deepEqual(w.told().filter((text) => text === TEXT.readFirst), [TEXT.readFirst]);
  assert.deepEqual(w.ran().filter((tool) => tool.startsWith("mcp__agent-desktop")), [SNAPSHOT, SNAPSHOT, CLICK]);
});

test("組長叫組員再做那一步時，組員剛好先結束了，Claude Code 自己再叫它回來：同意還在，也先重新讀取視窗；下一次結束後同意就沒有了", async () => {
  const w = await working(1, [...ONE_THING, ...answer(9000, "可以")]);
  const click = w.step("m1", CLICK);
  await w.pass();
  const first = w.buddy.permissionRequest(permission(CLICK), "m1");
  w.buddy.say(question("要按下去嗎？", "m1"));
  await w.to(13_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionLater("m1"));
  assert.equal(await first, "no");
  await click.end(false);
  await w.step("", "SendMessage", { to: "m1" }).end();
  w.buddy.memberChanged("m1", false);
  w.buddy.memberChanged("m1", true);
  const early = w.step("m1", CLICK);
  await w.pass();
  assert.equal(early.result, TEXT.readFirst);
  assert.equal(await w.buddy.permissionRequest(permission(SNAPSHOT), "m1"), "yes");
  w.buddy.memberChanged("m1", false);
  await w.call("m1");
  const prompts = w.agent.prompts.length;
  void w.buddy.permissionRequest(permission(CLICK), "m1");
  await w.pass();
  assert.equal(w.agent.prompts.length, prompts + 1);
});

/** The teacher agreed to a click of m1, and m1 read the window again. The click did not run yet. */
async function agreedClick() {
  const w = await working(1, [...ONE_THING, ...answer(9000, "可以"), ...answer(16_000, "不要按")]);
  const click = w.step("m1", CLICK);
  await w.pass();
  const first = w.buddy.permissionRequest(permission(CLICK), "m1");
  w.buddy.say(question("要按下去嗎？", "m1"));
  await w.to(13_000);
  w.buddy.answerPermission(1, true);
  assert.equal(await first, "no");
  await click.end(false);
  // It reads the message in the same run.
  await w.step("", "SendMessage", { to: "m1" }).end();
  await w.does("m1", SNAPSHOT);
  return w;
}

for (const how of ["有填組員", "沒有填組員", "新的權限請求"]) {
  test(`老師同意過，內容變了又問一次（${how}），老師說不要：舊的同意沒有了，那一步要重新問`, async () => {
    const w = await agreedClick();
    let other: Promise<string | null> | undefined;
    if (how === "新的權限請求") other = w.buddy.permissionRequest(permission(TYPE), "m1");
    else w.buddy.memberChanged("m1", false);
    if (how !== "新的權限請求") assert.equal(w.buddy.say(question("內容變了，還要按嗎？", how === "有填組員" ? "m1" : undefined, 2)), TEXT.questionAsked);
    await w.to(20_000);
    if (other) {
      w.buddy.answerPermission(2, false);
      assert.equal(await other, "no");
    } else await w.call("m1");
    const prompts = w.agent.prompts.length;
    void w.buddy.permissionRequest(permission(CLICK), "m1");
    await w.pass();
    assert.equal(w.agent.prompts.length, prompts + 1);
    assert.match(w.agent.prompts.at(-1)!, /權限請求/);
  });
}

/** m1 asks for a permission. `asked` is true when the 組長 must ask the teacher for it. */
async function request(w: Team, tool: string) {
  const prompts = w.agent.prompts.length;
  const one = { result: undefined as string | null | undefined, asked: false };
  void w.buddy.permissionRequest(permission(tool), "m1").then((result) => (one.result = result));
  await w.pass();
  one.asked = w.agent.prompts.length > prompts;
  return one;
}

/** The teacher agreed to a click of m1. Then m1 wants to focus the window, and the teacher says `words` to that question. */
async function focusAfterAgreed(words: string, { count = 1, named = "m1" as string | null, before = async (_: Team) => {} } = {}) {
  const w = await working(count, [...ONE_THING, ...answer(9000, "可以"), ...answer(16_000, words), ...answer(23_000, "不要按")]);
  const click = w.step("m1", CLICK);
  await w.pass();
  const first = await request(w, CLICK);
  w.buddy.say(question("要按下去嗎？", "m1"));
  await w.to(13_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionLater("m1"));
  await w.pass();
  assert.equal(first.result, "no");
  await click.end(false);
  await w.step("", "SendMessage", { to: "m1" }).end();
  const focus = w.step("m1", FOCUS);
  await w.pass();
  assert.equal(focus.result, null);
  const second = await request(w, FOCUS);
  assert.equal(second.asked, true);
  assert.equal(w.buddy.say(question("要切換視窗嗎？", named ?? undefined, 2)), TEXT.questionAsked);
  await before(w);
  await w.to(20_000);
  return { ...w, focus, second };
}

/** m1 tries the click before it reads, reads the window, and clicks. Returns if the teacher is asked for the click. */
async function readAndClick(w: Team) {
  const early = w.step("m1", CLICK);
  await w.pass();
  assert.equal(early.result, TEXT.readFirst);
  await early.end();
  const read = w.step("m1", SNAPSHOT);
  assert.deepEqual(await request(w, SNAPSHOT), { result: "yes", asked: false });
  await read.end();
  const click = w.step("m1", CLICK);
  await w.pass();
  assert.equal(click.result, null);
  const { asked, result } = await request(w, CLICK);
  assert.equal(result, asked ? undefined : "yes");
  await click.end(!asked);
  return asked;
}

test("老師同意點擊以後，組員先切換視窗，那一步另外問過老師：點擊不再問一次，也只做一次；第二次點擊要重新問", async () => {
  const w = await focusAfterAgreed("可以");
  assert.equal(w.buddy.answerPermission(2, true), TEXT.permissionAnswered(true));
  await w.pass();
  assert.equal(w.second.result, "yes");
  await w.focus.end();
  assert.equal(await readAndClick(w), false);
  assert.equal((await request(w, CLICK)).asked, true);
});

test("切換視窗也要再做一次時（畫面有人在用），兩個同意都還在，各用一次", async () => {
  const w = await focusAfterAgreed("可以", { count: 2, before: (w) => w.does("m2", FOCUS) });
  assert.equal(w.buddy.answerPermission(2, true), TEXT.permissionLater("m1"));
  await w.pass();
  assert.equal(w.second.result, "no");
  await w.focus.end(false);
  await w.step("", "SendMessage", { to: "m1" }).end();
  w.buddy.memberChanged("m2", false);
  await w.does("m1", FOCUS);
  assert.deepEqual(await request(w, FOCUS), { result: "yes", asked: false });
  assert.equal(await readAndClick(w), false);
  assert.equal((await request(w, FOCUS)).asked, true);
  assert.equal((await request(w, CLICK)).asked, true);
});

test("老師不要切換視窗，或沒有回答：不切換，點擊的同意也沒有了，因為「不要」可能是說整件事", async () => {
  for (const words of ["不要", ""]) {
    const w = await focusAfterAgreed(words || "嗯");
    if (words) w.buddy.answerPermission(2, false);
    else await w.pass(TEN_MINUTES);
    await w.pass();
    assert.equal(w.second.result, "no");
    await w.focus.end(false);
    assert.equal((await request(w, CLICK)).asked, true, words);
  }
});

test("切換視窗的問題沒有填組員，或問過以後又問一個問題：不確定問的是哪一步，點擊的同意就沒有了", async () => {
  for (const named of ["m1", null]) {
    const w = await focusAfterAgreed("可以", { named });
    if (named) {
      assert.equal(w.buddy.say(question("內容變了，還要按嗎？", "m1", 3)), TEXT.questionAsked);
      await w.to(27_000);
    }
    w.buddy.answerPermission(2, true);
    await w.pass();
    assert.equal(w.second.result, "yes");
    await w.focus.end();
    assert.equal((await request(w, CLICK)).asked, true, String(named));
  }
});

test("切換視窗以後內容變了，組長又問一次，老師說不要：點擊的同意沒有了", async () => {
  const w = await focusAfterAgreed("可以");
  w.buddy.answerPermission(2, true);
  await w.pass();
  await w.focus.end();
  assert.equal(w.buddy.say(question("內容變了，還要按嗎？", "m1", 3)), TEXT.questionAsked);
  await w.to(27_000);
  await w.call("m1");
  assert.equal((await request(w, CLICK)).asked, true);
});

const CLOSE = "mcp__agent-desktop__desktop_close_app";
for (const how of ["有填組員", "沒有填組員", "權限請求"]) {
  test(`登記過同意以後又問老師（${how}），老師說不要：舊的登記不算，正在等畫面的那一步也不做`, async () => {
    const w = await working(2, [...ONE_THING, ...answer(9000, "不要關")]);
    await w.does("m2", FOCUS);
    w.buddy.toolGate.registerConsent("m1", ["close"]);
    const waits = w.step("m1", CLOSE);
    await w.pass();
    assert.equal(waits.result, undefined);
    if (how === "權限請求") {
      const request = w.buddy.permissionRequest(permission("Bash"), "m1");
      w.buddy.answerPermission(1, false);
      assert.equal(await request, "no");
    } else assert.equal(w.buddy.say(question("要關掉嗎？", how === "有填組員" ? "m1" : undefined)), TEXT.questionAsked + TEXT.consentsGone);
    w.buddy.memberChanged("m2", false);
    await w.pass();
    assert.equal(waits.result, TEXT.needsConsent(["close"]));
  });
}

test("問題還不能念時，舊的登記也取消，而且組長會知道", async () => {
  const w = await working(2);
  assert.equal(w.buddy.say(question("哪一張照片？", "m2")), TEXT.questionAsked);
  w.buddy.toolGate.registerConsent("m1", ["close"]);
  assert.equal(w.buddy.say(question("要關掉嗎？", "m1")), TEXT.questionWaits("哪一張照片？", 1) + TEXT.consentsGone);
});

test("問一個組員的事，不會取消別的組員的登記", async () => {
  const w = await working(2);
  w.buddy.toolGate.registerConsent("m2", ["close"]);
  assert.equal(w.buddy.say(question("哪一份講義？", "m1")), TEXT.questionAsked);
  const close = w.step("m2", "Bash", { command: "taskkill /IM LINE.exe" });
  await w.pass();
  assert.equal(close.result, null);
});

for (const kind of ["start", "done", "other"] as const) {
  test(`同一則有好幾件事：組長說別件事的 ${kind} 時，那個組員的問題還開著，回答照樣算數`, async () => {
    for (const named of ["m2", undefined]) {
      const w = await working(3, [...ONE_THING, ...answer(9000, "第一份")]);
      for (const id of ["m1", "m2"]) w.buddy.memberChanged(id, false);
      w.buddy.say(question("哪一份講義？", "m1"));
      await w.to(13_000);
      w.buddy.say({ kind, text: "明天會下雨", about: 1, member: named });
      assert.equal(w.said().at(-1)?.text.endsWith("明天會下雨"), true);
      assert.equal(w.buddy.say(question("哪一張照片？", "m3", 2)), TEXT.questionWaits("哪一份講義？", 1));
      await w.begin("寫公告", "m4");
      await w.begin("寄信", "m5");
      // It still waits for this answer, so it does not wait like a new thing, and it reads the window first.
      await w.call("m1");
      w.buddy.memberChanged("m4", false);
      const click = w.step("m1", CLICK);
      await w.pass();
      assert.equal(click.result, TEXT.readFirst);
    }
  });
}

test("組長說那個組員自己的事做完時，它的問題就結束；沒有組員的問題，照舊用那一則結束", async () => {
  const w = await working(2, [...ONE_THING, ...answer(9000, "不要"), ...answer(16_000, "不要")]);
  w.buddy.memberChanged("m1", false);
  w.buddy.say(question("要按下去嗎？", "m1"));
  await w.to(13_000);
  w.buddy.say({ kind: "done", text: "沒有按", about: 1, member: "m1" });
  assert.equal(w.buddy.stopMember("m1"), TEXT.memberIsDone);
  const mail = { kind: "question" as const, text: "要寄嗎？", about: 1, read: 2, thing: "寄信" };
  assert.equal(w.buddy.say(mail), TEXT.questionAsked);
  await w.to(20_000);
  // m2 worked before this question, so the result is about another thing.
  w.buddy.say({ kind: "done", text: "照片找到了", about: 1, member: "m2" });
  assert.equal(w.buddy.say({ ...question("哪一張照片？", "m2", 3), about: 2 }), TEXT.questionWaits("要寄嗎？", 1));
  w.buddy.say({ kind: "done", text: "信沒有寄", about: 1 });
  assert.equal(w.buddy.say({ ...question("哪一張照片？", "m2", 3), about: 2 }), TEXT.questionAsked);
});

test("權限請求回答過、之後做完的組員，不算還在等老師", async () => {
  const w = await working(1, [...ONE_THING, ...answer(9000, "可以")]);
  void w.buddy.permissionRequest(permission("Bash"), "m1");
  w.buddy.say(question("要執行嗎？", "m1"));
  await w.to(13_000);
  assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionAnswered(true));
  await w.pass();
  w.buddy.memberChanged("m1", false);
  assert.equal(w.buddy.stopMember("m1"), TEXT.memberIsDone);
});

test("權限開關關掉時，只是讀取視窗的那一步同意後馬上做；畫面正在給別人用時就先擋下", async () => {
  for (const busy of [false, true]) {
    const w = await working(2, [...ONE_THING, ...answer(9000, "可以")]);
    const read = w.step("m1", SNAPSHOT);
    await w.pass();
    const result = w.buddy.permissionRequest(permission(SNAPSHOT), "m1");
    if (busy) await w.does("m2", FOCUS);
    w.buddy.say(question("要讀取視窗嗎？", "m1"));
    await w.to(13_000);
    assert.equal(w.buddy.answerPermission(1, true), busy ? TEXT.permissionLater("m1") : TEXT.permissionAnswered(true));
    assert.equal(await result, busy ? "no" : "yes");
    await read.end(!busy);
    if (busy) continue;
    await w.does("m1", CLICK);
    const other = w.step("m2", FOCUS);
    await w.pass();
    assert.equal(other.result, undefined);
  }
});

// ---- 「停」 with several at work ----

test("「停」停掉用畫面的那一件，其他的繼續；老師聽到停了哪一件、哪些還在做，畫面讓給下一個", async (t) => {
  const w = await atWork(t, {
    prompts: [[[
      startThing("畫圖", "m1", [{ tool: FOCUS }], [longWork("圖", 2000)], [{ tool: TYPE }]),
      startThing("查天氣", "m2", [longWork("天氣", 1200)]),
      startThing("打開講義", "m3", [{ tool: "Read", ms: 100 }], [{ tool: OPEN }]),
    ]]],
  }, [...ONE_THING, ...teacherSays(6500, ["停"])]);
  await w.until(() => w.started.length === 2);
  await w.pass(3000);
  await w.until(() => w.work.done.includes("天氣") && w.ran().includes(OPEN));
  assert.deepEqual(w.work, { done: ["天氣"], stopped: ["圖"] });
  assert.deepEqual(w.said().map((s) => s.text).filter((text) => text.startsWith("停掉了")), ["停掉了：已經停下來了。「畫圖」做到第 2 步。「查天氣」、「打開講義」還在做。"]);
  assert.match(w.prompts()[1], /「畫圖」（組員 m1）.*其他的事照樣做/);
  assert.ok(!w.ran().includes(TYPE));
});

test("好幾件都沒有用畫面時說「停」：夥伴一件都不停，組長問要停哪一件，再停那一件；別的問題之後再問", async () => {
  const w = await working(3, [...ONE_THING, ...teacherSays(7000, ["停"]), ...answer(12_000, "第二件")]);
  w.buddy.memberChanged("m1", false);
  w.buddy.say(question("哪一份講義？", "m1"));
  const working2 = w.step("m2", "Read");
  await w.to(10_000);
  assert.deepEqual(w.agent.stopped, []);
  assert.equal(w.agent.cancelCalls, 0);
  assert.equal(working2.result, null);
  assert.match(w.agent.prompts.at(-1)!, /一件都沒有停：「第 2 件」（組員 m2）、「第 3 件」（組員 m3）/);
  const which = { kind: "question" as const, text: "要停哪一件？", about: 1, read: 1, thing: "停" };
  assert.equal(w.buddy.say(which), TEXT.questionAsked + TEXT.questionPutOff("哪一份講義？", 1));
  await w.to(16_000);
  w.buddy.stopMember("m2");
  assert.deepEqual(w.agent.stopped, ["m2"]);
  assert.equal(w.buddy.say(question("哪一份講義？", "m1", 2)), TEXT.questionAsked);
  // Only this question went before the others.
  assert.equal(w.buddy.say(which), TEXT.questionWaits("哪一份講義？", 1));
});

test("「全部停」：在做的、等畫面的、正要開始的、等老師回答的都停；排隊的也不做，之後說的新事照樣能派", async () => {
  const w = await working(3, [...ONE_THING, ...teacherSays(7000, ["全部停"])]);
  w.buddy.memberChanged("m3", false);
  w.buddy.say(question("哪一張照片？", "m3"));
  await w.does("m1", FOCUS);
  const waits = w.step("m2", FOCUS);
  const starting = w.step("", "Agent", { description: "寫公告" });
  await w.pass();
  assert.equal(starting.result, null);
  await starting.end();
  const fifth = w.step("", "Agent", { description: "寄信" });
  await w.pass();
  assert.equal(fifth.result, TEXT.membersFull);
  await fifth.end();
  w.agent.hold();
  await w.to(10_000);
  assert.equal(waits.result, TEXT.stepsStopped);
  assert.deepEqual(w.agent.stopped, ["m1", "m2"]);
  const notice = w.agent.prompts.at(-1)!;
  for (const name of ["「第 1 件」（組員 m1）", "「第 2 件」（組員 m2）", "「第 3 件」（組員 m3）", "「寫公告」（還沒開始的組員）", "還沒做的事"]) assert.ok(notice.includes(name), notice);
  assert.doesNotMatch(notice, /寄信/);
  // Its own turn after the end of a 組員 starts nothing that waited.
  for (const id of ["m1", "m2"]) w.buddy.memberChanged(id, false, true);
  const late = w.step("", "Agent", { description: "寄信" });
  await w.pass();
  assert.equal(late.result, TEXT.leaderStopped);
  await late.end();
  w.agent.release();
  await w.pass();
  w.buddy.memberChanged("m4", true);
  assert.deepEqual(w.agent.stopped, ["m1", "m2", "m4"]);
  for (const id of ["m5", "m6", "m7"]) await w.begin(`新的 ${id}`, id);
  await w.does("m5", FOCUS);
});

test("只有一件在做，另一件在等權限時說「停」：停掉在做的那一件", async () => {
  const w = await working(2, [...ONE_THING, ...teacherSays(7000, ["停"])]);
  void w.buddy.permissionRequest(permission("Bash"), "m1");
  await w.to(10_000);
  assert.deepEqual(w.agent.stopped, ["m2"]);
});

test("停掉一件以後，組長知道排隊的事可以派了", async () => {
  const w = await working(3);
  await w.step("", "Agent", { description: "寫公告" }).end(false);
  assert.match(w.buddy.stopMember("m2"), /現在有空位/);
});

test("排隊的事換個說法派出去以後，或老師取消以後，夥伴不會再叫組長派它", async () => {
  const w = await working(3);
  await w.step("", "Agent", { description: "寫公告" }).end(false);
  assert.doesNotMatch(w.buddy.stopMember("m2"), /寫公告/);
  await w.begin("寫期末公告", "m4");
  void w.buddy.permissionRequest(permission("Bash"), "m1");
  await w.pass();
  assert.match(w.agent.prompts.at(-1)!, /權限請求 1.*現在有空位.*已經派過.*不要再派/);
  assert.doesNotMatch(w.agent.prompts.at(-1)!, /寫公告/);
});

test("沒有人在做，兩個以上的組員在等老師回答時說「停」：組長問要停哪一件；只有一個在等時就停它", async () => {
  for (const byPermission of [false, true]) {
    const w = await working(2, [...ONE_THING, ...teacherSays(7000, ["停"])]);
    if (byPermission) void w.buddy.permissionRequest(permission("Bash"), "m1");
    else w.buddy.memberChanged("m1", false);
    w.buddy.memberChanged("m2", false);
    w.buddy.say(question("哪一份講義？", "m1"));
    // It must wait for the first question, but its work is not over.
    w.buddy.say(question("哪一張照片？", "m2"));
    await w.to(10_000);
    assert.deepEqual(w.agent.stopped, []);
    assert.equal(w.agent.cancelCalls, 0);
    assert.match(w.agent.prompts.at(-1)!, /在等老師回答.*「第 1 件」（組員 m1）、「第 2 件」（組員 m2）/);
    assert.match(w.buddy.stopMember("m2"), /^已經停掉/);
    assert.equal(await w.buddy.toolGate.mayRun("late", "Read", "m2"), TEXT.stepsStopped);
  }
  const one = await working(2, [...ONE_THING, ...teacherSays(7000, ["停"])]);
  for (const id of ["m1", "m2"]) one.buddy.memberChanged(id, false);
  one.buddy.say(question("哪一份講義？", "m1"));
  await one.to(10_000);
  assert.match(one.agent.prompts.at(-1)!, /「第 1 件」（組員 m1）.*都停了/);
});

const STOPS = {
  "stop_member": (w: Team) => void w.buddy.stopMember("m1"),
  "全部停": (w: Team) => w.buddy.stopAll(),
  "Claude Code 停掉": (w: Team) => w.buddy.memberChanged("m1", false, true),
  "停": (w: Team) => w.to(10_000),
};
for (const [how, stop] of Object.entries(STOPS)) {
  test(`${how}：停的時候正在做用畫面的那一步時，3 秒後才把畫面給下一個；沒有在做就馬上給`, async () => {
    for (const running of [true, false]) {
      const w = await working(2, how === "停" ? [...ONE_THING, ...teacherSays(7000, ["停"])] : ONE_THING);
      const typing = w.step("m1", TYPE);
      if (!running) {
        await w.pass();
        await typing.end();
      }
      if (how === "停") {
        // The stop comes in this time. It is one of the moments in it.
        while (!w.agent.stopped.length) await w.pass(100);
      } else await stop(w);
      if (how === "全部停") {
        w.buddy.memberChanged("m1", false, true);
        await w.pass();
        await w.begin("新的事", "m5");
      }
      const next = w.step(how === "全部停" ? "m5" : "m2", FOCUS);
      // Claude Code says at once that the step is over. That does not mean that the tool stopped.
      if (running) await typing.end(false);
      await w.pass(2800);
      assert.equal(next.result, running ? undefined : null, String(running));
      await w.pass(300);
      assert.equal(next.result, null);
    }
  });
}

test("Claude Code 先報那一步失敗，才說組員停掉了：畫面也等 3 秒", async () => {
  const w = await working(2);
  const typing = w.step("m1", TYPE);
  const next = w.step("m2", FOCUS);
  await typing.end(false);
  w.buddy.memberChanged("m1", false, true);
  await w.pass(2800);
  assert.equal(next.result, undefined);
  await w.pass(300);
  assert.equal(next.result, null);
});

test("老師同意以後直接做的那一步，停的時候也等 3 秒；還在等權限的那一步不用等", async () => {
  for (const agreed of [true, false]) {
    const w = await working(2, [...ONE_THING, ...answer(9000, "可以")]);
    w.step("m1", "mcp__vans__open_url");
    await w.pass();
    void w.buddy.permissionRequest(permission("mcp__vans__open_url"), "m1");
    w.buddy.say(question("要打開網頁嗎？", "m1"));
    await w.to(13_000);
    if (agreed) assert.equal(w.buddy.answerPermission(1, true), TEXT.permissionAnswered(true));
    await w.pass();
    w.buddy.stopMember("m1");
    const next = w.step("m2", FOCUS);
    await w.pass(2800);
    assert.equal(next.result, agreed ? undefined : null);
    await w.pass(300);
    assert.equal(next.result, null);
  }
});

// ---- the instructions ----

test("組長的說明：最多同時做 3 件，排隊的事之後自己開始；沒有留下一次只做一件", () => {
  for (const part of ["最多 3 件，每一件用自己的組員", "夥伴會擋下，並告訴老師它在排隊", "再馬上派排隊的下一件", "照通知問老師要停哪一件", "要它先重新讀取視窗", "member 一定要填"]) assert.ok(LEAD_RULES.includes(part), part);
  assert.doesNotMatch(LEAD_RULES, /一次只做一件/);
});

test("組員的說明：畫面要輪流，等太久時再做一次；老師回答後先重新讀取視窗，內容變了就告訴組長", () => {
  for (const part of ["一次只有一個用畫面", "再呼叫一次同一步", "先重新讀取視窗，再做同意的那一步", "不要做，停下來告訴組長"]) assert.ok(MEMBER_RULES.includes(part), part);
});
