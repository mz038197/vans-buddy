// 掛斷, the next 通話 and 開新對話 with a 組長 (ADR 0008 and 0012, VC-656). Everything is fake: the 通話, the 組長, the 組員 and their work.
// The first parts need only the words of the 通話. The others have the real ACP client, 工具關卡 hooks and 夥伴 MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { delegation, type FakeCall, frontSays, teacherSays } from "./fake-call";
import { inCall, ONE_THING } from "./fake-team";

type Words = Awaited<ReturnType<typeof inCall>>;
/** Message 1 is 「幫我打開講義」, and 組員 m1 does it. The teacher hung up. */
async function hungUp(script = ONE_THING) {
  const w = await inCall(script);
  await w.to(4000);
  startMember(w, "m1", "打開講義");
  await w.pass(100);
  w.buddy.click();
  return w;
}
/** The 組長 starts a 組員. */
function startMember({ buddy }: Words, id: string, thing: string) {
  void buddy.toolGate.mayRun(`start-${id}`, "Agent", "", { description: thing });
  buddy.memberChanged(id, true);
  buddy.toolGate.ended(`start-${id}`, true);
  buddy.toolGate.batchOver([`start-${id}`]);
}
const DONE = "關於「打開講義」：講義打開了。";
const done = (w: Words, text = "講義打開了。", member = "m1", about = 1) => w.buddy.say({ kind: "done", text, about, member });

// ---- 掛斷以後 ----

test("掛斷以後組員繼續做；做完只有一聲結果的提示音和文字，不說話；組長知道不用重說", async () => {
  const w = await hungUp();
  assert.deepEqual(w.agent.stopped, []);
  assert.equal(await w.buddy.toolGate.mayRun("s1", "mcp__vans__open_file", "m1"), null);
  w.buddy.memberChanged("m1", false);
  assert.equal(done(w), TEXT.resultKept);
  assert.deepEqual(w.cues, ["result"]);
  assert.equal(w.bubble(), DONE);
  await w.pass(3_600_000);
  assert.equal(w.bubble(), DONE);
  assert.deepEqual(w.cues, ["result"]);
  assert.deepEqual(w.said(), [{ text: "", delegation: "a" }]);
  assert.equal(w.calls.started.length, 1);
});

test("掛斷以後，組長說的「正在…」和其他的話不念、不響，也不留下來", async () => {
  const w = await hungUp();
  for (const kind of ["start", "other"] as const) assert.equal(w.buddy.say({ kind, text: "正在打開講義", about: 1 }), TEXT.callIsOver);
  assert.deepEqual(w.cues, []);
  assert.equal(w.bubble(), null);
});

test("Claude Code 出錯時也一樣：掛斷以後有提示音和原因，下次通話會念", async () => {
  const w = await inCall(ONE_THING);
  let fail = (_: Error) => {};
  w.agent.prompt = () => new Promise((_, reject) => (fail = reject));
  await w.to(4000);
  w.buddy.click();
  fail(new Error("Claude Code 已結束（代碼 4）"));
  await w.pass();
  const text = "關於「幫我打開講義」：Claude Code 已結束（代碼 4）";
  assert.deepEqual(w.cues, ["result"]);
  assert.equal(w.bubble(), text);
  assert.equal(waitingOf(await w.callAgain()), `1. 沒有做成：${text}`);
});

/** The 待回報 that a 通話 starts with. */
const waitingOf = ({ setup }: FakeCall) => setup.opening?.split("待回報：\n")[1] ?? "";

test("通話中的結果，前台沒有念完就掛斷：響一聲，留到下次；念完的不響也不再念。斷線和按掉一樣", async () => {
  for (const [script, waits] of [[[], true], [frontSays(6000, "講義"), true], [frontSays(6000, "講義打開了。"), false]] as const)
    for (const lost of [false, true]) {
      const w = await inCall([...ONE_THING, ...script]);
      await w.to(5000);
      assert.equal(done(w), TEXT.saidIt);
      await w.to(9000);
      assert.deepEqual(w.cues, []);
      if (lost) w.calls.started[0].emit({ type: "ended", problem: "通話中斷了。" });
      else w.buddy.click();
      assert.equal(w.calls.started[0].endCalls, 1);
      assert.deepEqual(w.cues, waits ? ["result"] : []);
      assert.equal(w.bubble(), waits ? "關於「幫我打開講義」：講義打開了。" : null);
      assert.equal(waitingOf(await w.callAgain()), waits ? "1. 結果：關於「幫我打開講義」：講義打開了。" : "");
    }
});

// ---- 下次通話 ----

test("下次通話先念結果；念完的不再念，沒有念完的留到再下一次", async () => {
  const w = await hungUp();
  done(w);
  done(w, "天氣查好了。", "m2");
  const WEATHER = "關於「幫我打開講義」：天氣查好了。";
  assert.equal(w.bubble(), `${WEATHER}｜${TEXT.moreReports(1)}`);
  const next = await w.callAgain(frontSays(500, DONE));
  assert.equal(waitingOf(next), `1. 結果：${DONE}\n2. 結果：${WEATHER}`);
  assert.equal(w.bubble(), null);
  // 0.5 to 3.4 s. Then the 前台 is quiet, so the 夥伴 gives it the next one, with no 派工 of the earlier 通話.
  await w.pass(6000);
  assert.deepEqual(next.said, [{ text: `結果：${WEATHER}` }]);
  await w.pass(10_000);
  assert.equal(next.said.length, 1);
  w.buddy.click();
  // Two results, and the one that this 通話 did not read.
  assert.deepEqual(w.cues, ["result", "result", "result"]);
  assert.equal(waitingOf(await w.callAgain()), `1. 結果：${WEATHER}`);
});

test("前台念待回報時，不算它自己回應老師：之後的講課不會送給組長", async () => {
  const w = await hungUp();
  done(w);
  await w.callAgain([...frontSays(500, DONE), ...teacherSays(5000, ["同學們翻到第三頁"])]);
  await w.pass(15_000);
  assert.equal(w.agent.prompts.length, 1);
});

test("說「停」叫前台不要念：這次通話不再念，下次再念", async () => {
  const w = await hungUp();
  w.buddy.memberChanged("m1", false);
  done(w);
  const next = await w.callAgain([...frontSays(500, "關於打開"), ...teacherSays(1300, ["停"])]);
  await w.pass(12_000);
  assert.ok(!next.said.some((s) => s.text.startsWith("結果：")));
  w.buddy.click();
  assert.equal(w.bubble(), DONE);
});

test("正在接通時來的結果：不響，接通以後請前台念；沒有接通就取消時，這時才響", async () => {
  for (const cancel of [false, true]) {
    const w = await hungUp();
    w.calls.plan = {};
    w.buddy.click();
    done(w);
    assert.deepEqual(w.cues, []);
    if (cancel) w.buddy.click();
    await w.pass(6000);
    assert.deepEqual(w.cues, cancel ? ["result"] : []);
    assert.deepEqual(w.calls.started[1].said, cancel ? [] : [{ text: `結果：${DONE}` }]);
  }
});

test("掛斷以前交代的事，在新的通話做完：前台收到結果，但不用舊通話的派工編號；新的事用新的編號", async () => {
  const w = await hungUp();
  const next = await w.callAgain([...teacherSays(500, ["再查天氣"]), ...delegation(2000, "b")]);
  await w.pass(5000);
  assert.equal(done(w), TEXT.saidIt);
  w.buddy.say({ kind: "done", text: "今天晴天", about: 2 });
  assert.deepEqual(next.said.filter((s) => s.text), [{ text: "結果：講義打開了。" }, { text: "結果：今天晴天", delegation: "b" }]);
});
