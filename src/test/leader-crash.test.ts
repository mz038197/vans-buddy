// Claude Code ends in the middle of the work (VC-658). All of it goes through the real connection to a fake Claude Code.
import test from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../core/text";
import { delegation, teacherSays } from "./fake-call";
import type { FakeStep } from "./fake-acp-agent";
import { ask, atWork, DELETE, inCall, longWork, ONE_THING, OPEN, register, say, startThing, staysOn } from "./fake-team";

/** What ends: the connection program and Claude Code with it, or only Claude Code. */
const ENDS = [["連線程式結束", "exit"], ["只有 Claude Code 不見了", "gone"]] as const;
/** It ends while a 組員 does this step. */
const inStep = (how: "exit" | "gone"): FakeStep => ({ tool: "Bash", input: { command: "date" }, how });
/** The 組長 can only use some tools, so for it the end comes in one of these. */
const inLead = (how: "exit" | "gone"): FakeStep => ({ tool: "ToolSearch", how });
/** Only Claude Code ends, when nothing is at work and no text is open. */
const GONE_LATER: FakeStep = { tool: "ToolSearch", how: "gone", ms: 100 };
const isGone = (w: Awaited<ReturnType<typeof atWork>>) => new Promise((resolve) => setTimeout(resolve, 300)).then(() => assert.ok(w.ran().includes("ToolSearch")));
/** The teacher asks for a new thing, a long time after the first one. */
const NEXT_THING = [...ONE_THING, ...teacherSays(30_000, ["把音量調小"]), ...delegation(32_000, "b"), ...staysOn(45_000)];
const spoken = (w: Awaited<ReturnType<typeof atWork>>) => w.said().filter(({ text }) => text);

for (const [what, how] of ENDS) {
  test(`${what}：組長那一輪結束以後 Claude Code 當掉：老師聽到中斷了，不確定做到哪裡，而且只聽到一次；不再顯示處理中`, async (t) => {
    const w = await atWork(t, { prompts: [[[startThing("整理講義", "m1", [longWork("講義", 50)], [inStep(how)])]]] });
    await w.until(() => w.ran().includes("Bash"));
    await w.until(() => spoken(w).length > 0);
    await w.pass(3000);
    assert.deepEqual(spoken(w), [{ text: `關於「整理講義」：${TEXT.interrupted}`, delegation: "a" }]);
    assert.match(TEXT.interrupted, /不確定做到哪裡，請先看一下結果/);
    assert.equal(w.buddy.history()[0].error, TEXT.interrupted);
    w.buddy.click();
    await w.pass(500);
    assert.notEqual(w.f.view.state, "processing");
  });

  test(`${what}：當掉以後老師交代新的事：重新啟動 Claude Code，照樣做；以前的事不自己重做`, async (t) => {
    const w = await atWork(t, {
      prompts: [[[startThing("整理講義", "m1", [inStep(how)])]]],
      again: { prompts: [[[startThing("調音量", "n1", [{ tool: OPEN }])]]], ends: [[[say("done", "音量調小了。", 2)]]] },
    }, NEXT_THING);
    await w.until(() => spoken(w).length > 0);
    assert.equal(w.prompts().length, 1);
    await w.pass(30_000);
    await w.until(() => spoken(w).some(({ text }) => text === "結果：音量調小了。"));
    assert.equal(w.prompts().length, 2);
    assert.match(w.prompts()[1], /把音量調小/);
    assert.doesNotMatch(w.prompts()[1], /^老師：幫我打開講義/m);
    assert.equal(w.ran().filter((tool) => tool === "Bash").length, 1);
  });

  test(`${what}：組長還在讀老師的話時當掉：老師只聽到一次，不說沒有做成`, async (t) => {
    const w = await atWork(t, { prompts: [[[inLead(how)]]] });
    await w.until(() => spoken(w).length > 0);
    await w.pass(3000);
    assert.deepEqual(spoken(w), [{ text: `關於「幫我打開講義」：${TEXT.interrupted}`, delegation: "a" }]);
    assert.deepEqual(w.buddy.history().map(({ error }) => error), [TEXT.interrupted]);
  });

  test(`${what}：兩件事在做、一個問題在等時當掉：一次說完是哪幾件，問題也不再等`, async (t) => {
    const w = await atWork(t, {
      prompts: [[[startThing("整理講義", "m1", [longWork("講義", 5000)]), startThing("找圖片", "m2", [longWork("圖片", 5000)])], [ask("寄信", "要寄給誰？")], [inLead(how)]]],
    });
    await w.until(() => spoken(w).some(({ text }) => text.includes(TEXT.interrupted)));
    await w.pass(3000);
    assert.deepEqual(spoken(w).map(({ text }) => text), ["問題：關於「寄信」：要寄給誰？", `關於「整理講義、找圖片、幫我打開講義」：${TEXT.interrupted}`]);
    await w.until(() => w.work.stopped.length === 2); // The 夥伴 tools of the old 組員 stop too.
    w.buddy.click();
    await w.pass(500);
    assert.equal(w.f.view.state, "idle");
  });

  test(`${what}：已經掛斷時當掉：有聲音提醒，下次通話開始時先念`, async (t) => {
    const w = await atWork(t, { prompts: [[[startThing("整理講義", "m1", [longWork("講義", 300)], [inStep(how)])]]] });
    await w.until(() => w.started.length === 1);
    w.buddy.click();
    await w.until(() => w.cues.length > 0);
    assert.deepEqual(w.cues, ["result"]);
    assert.equal(w.bubble(), `關於「整理講義」：${TEXT.interrupted}`);
    const call = await w.callAgain();
    assert.equal(call.setup.opening?.split("\n").at(-1), `1. 關於「整理講義」：${TEXT.interrupted}`);
  });

  test(`${what}：隱私模式：當掉時不說是哪件事`, async (t) => {
    const w = await atWork(t, { prompts: [[[startThing("整理講義", "m1", [longWork("講義", 300)], [inStep(how)])]]] });
    w.buddy.settingsChanged({ privacyMode: true });
    await w.until(() => spoken(w).length > 0);
    assert.deepEqual(spoken(w).map(({ text }) => text), [TEXT.interrupted]);
  });

  test(`${what}：當掉以前同意過的刪除不算了：新的組長知道，新的組員沒有再問就不能刪`, async (t) => {
    const w = await atWork(t, {
      prompts: [[[startThing("刪除舊名單", "m1", [longWork("找名單", 300)], [inStep(how)])], [register("m1", "delete")]]],
      again: { prompts: [[[startThing("刪除舊名單", "n1", [DELETE])]]] },
    }, NEXT_THING);
    await w.until(() => spoken(w).length > 0);
    assert.ok(w.told().includes(TEXT.consentRegistered(["delete"])));
    const before = w.told().length;
    await w.pass(30_000);
    await w.until(() => w.told().length > before);
    assert.equal(w.ran().filter((tool) => tool === "Bash").length, 1); // Only the one that ended Claude Code.
    assert.ok(w.prompts()[1].startsWith(TEXT.leadIsNew(["刪除舊名單"])));
  });

  test(`${what}：沒有事在做時當掉：不打擾老師，下一件事照樣做；開新對話也可以`, async (t) => {
    for (const renew of [false, true]) {
      const w = await atWork(t, {
        prompts: [[[say("done", "打開了。")], [inLead(how)]]],
        again: { prompts: [[[say("done", "音量調小了。", 2)]]] },
      }, NEXT_THING);
      await w.until(() => w.logged.includes("Claude Code ended by itself"));
      await w.pass(1000);
      assert.deepEqual(spoken(w).map(({ text }) => text), ["結果：打開了。"]);
      if (renew) {
        await w.buddy.newConversation();
        assert.equal(w.f.view.bubble, TEXT.newConversationDone);
        assert.equal(w.lines().filter((line) => line.fakeAgentStarted).length, how === "exit" ? 2 : 1);
        continue;
      }
      await w.pass(30_000);
      await w.until(() => spoken(w).some(({ text }) => text === "結果：音量調小了。"));
    }
  });
}

test("沒有事在做時只有 Claude Code 不見了：老師的下一句話照樣送到新的組長一次，不說沒有做成，也不多開連線程式", async (t) => {
  const w = await atWork(t, {
    prompts: [[[say("done", "打開了。")], [GONE_LATER]]],
    again: { prompts: [[[startThing("調音量", "n1", [{ tool: OPEN }])]]], ends: [[[say("done", "音量調小了。", 2)]]] },
  }, NEXT_THING);
  await w.until(() => w.ran().includes("ToolSearch"));
  await isGone(w);
  await w.pass(30_000);
  await w.until(() => spoken(w).some(({ text }) => text === "結果：音量調小了。"));
  assert.deepEqual(spoken(w).map(({ text }) => text), ["結果：打開了。", "結果：音量調小了。"]);
  const [, refused, sentAgain, ...more] = w.prompts();
  assert.deepEqual(more, []);
  assert.equal(sentAgain, `${TEXT.leadIsNew([])}\n${refused}`);
  assert.equal(w.lines().filter((line) => line.fakeAgentStarted).length, 1);
  assert.deepEqual(w.buddy.history().map(({ error }) => error), [undefined, undefined]);
});

test("問題在等時只有 Claude Code 不見了：老師回答時才知道中斷了，回答照樣送到新的組長", async (t) => {
  const w = await atWork(t, { prompts: [[[ask("寄信", "要寄給誰？")], [GONE_LATER]]], again: { prompts: [[]] } }, NEXT_THING);
  await w.until(() => w.ran().includes("ToolSearch"));
  await isGone(w);
  await w.pass(30_000);
  await w.until(() => w.prompts().length === 3);
  await w.until(() => spoken(w).some(({ text }) => text.includes(TEXT.interrupted)));
  assert.equal(spoken(w).filter(({ text }) => text.includes(TEXT.interrupted)).length, 1);
  assert.match(w.prompts()[2], /把音量調小/);
});

test("新的 Claude Code 每次都馬上不見：只再試一次，老師聽到沒有做成", async (t) => {
  const w = await inCall(ONE_THING);
  let starts = 0;
  const start = w.agent.start.bind(w.agent);
  w.agent.start = () => (starts++, start());
  w.agent.prompt = async (_text, progress) => {
    progress.onNotSent?.();
    w.buddy.claudeCodeEnded();
    throw new Error(TEXT.claudeCodeNotRunning);
  };
  await w.to(8000);
  assert.equal(starts, 1);
  assert.deepEqual(w.said().filter(({ text }) => text).map(({ text }) => text), [`沒有做成：${TEXT.claudeCodeNotRunning}`]);
});

test("重新啟動也失敗：老師聽到原因，下一件事再試一次；兩則話一起等時都送得到", async () => {
  const w = await inCall([...ONE_THING, ...teacherSays(8000, ["把音量調小"]), ...delegation(10_000, "b"), ...teacherSays(12_000, ["打開小畫家"]), ...delegation(14_000, "c")]);
  const start = w.agent.start.bind(w.agent);
  w.buddy.claudeCodeEnded();
  w.agent.start = () => Promise.reject(new Error(TEXT.claudeCodeNotRunning));
  await w.to(6000);
  assert.ok(w.said().some(({ text, delegation }) => delegation === "a" && text === `沒有做成：${TEXT.claudeCodeFailed(TEXT.claudeCodeNotRunning)}`));
  assert.equal(w.agent.prompts.length, 0);
  let ready = () => {};
  w.agent.start = () => new Promise<void>((resolve) => (ready = resolve)).then(start);
  await w.to(17_000);
  assert.ok(w.said().some(({ text, delegation }) => delegation === "b" && text === TEXT.stillStarting));
  ready();
  await w.pass(500);
  assert.equal(w.agent.prompts.length, 2);
  assert.match(w.agent.prompts[0], /把音量調小/);
  assert.match(w.agent.prompts[1], /打開小畫家/);
});
