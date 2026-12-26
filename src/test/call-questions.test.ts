// 新版（通話）: 反問 and 確認點 (VC-345). The test plays the 大腦 with `agent` and asks through the 夥伴核心, as the MCP tool does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBuddy } from "../core/buddy-core";
import type { PermissionAsk } from "../core/permissions";
import type { Dispatch, DispatchWords } from "../core/ports";
import { answerForAgent, type QuestionKind, type TeacherAnswer } from "../core/teacher-question";
import { RouterDispatchReader } from "../main/dispatch-reader";
import { askTeacherTool, TEACHER_WAIT_ENV } from "../main/teacher-tools";
import { delegation, frontSays, frontSaysWithEcho, inAnyOrder, makeCallFakes, sound, teacherSays, type TimedEvent } from "./fake-call";
import { FakeAgent, flush } from "./fakes";

const REQUEST = [...teacherSays(500, ["把舊報告刪掉"]), ...delegation(1900, "a")];
const QUESTION = "要刪除舊報告嗎？";
/** What the 前台 gets. */
const ASKED = `問題：關於「把舊報告刪掉」：${QUESTION}`;
const NOT_CLEAR = `問題：我沒聽清楚。關於「把舊報告刪掉」：${QUESTION}`;
const NO_ANSWER = `問題：我還沒有收到你的回答。關於「把舊報告刪掉」：${QUESTION}`;
/** The 前台 reads the question aloud from 5000 to 8150. */
const READ = frontSays(5000, `關於把舊報告刪掉，${QUESTION}`);
const says = (startMs: number, text: string, id: string) => [...teacherSays(startMs, [text]), ...delegation(startMs + text.length * 150 + 500, id)];

/** The small model: these words are an answer when a question waits. Everything else is a new 指令. */
const ANSWERS = /^(好|不要|可以|左邊|嗯|對|沒關係)/;
const read = async ({ words, question }: DispatchWords): Promise<Dispatch> =>
  question !== undefined && ANSWERS.test(words) ? { kind: "answer" } : { kind: "command", text: words };

type Fakes = Parameters<typeof makeCallFakes>[0];
/** A 指令 is at work in a 通話, 4 seconds after it connected. */
async function atWork(script: TimedEvent[], opts: Fakes = {}) {
  const agent = new FakeAgent();
  const f = makeCallFakes({ ...opts, agent, call: { connectMs: 1700, script: [...REQUEST, ...script] } });
  f.reader.answer = read;
  const buddy = createBuddy(true, f.ports);
  void buddy.start();
  await flush();
  await agent.ready();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  buddy.click();
  await pass(5700);
  assert.deepEqual(agent.prompts, ["把舊報告刪掉"]);
  const ask = (question = QUESTION, kind: QuestionKind = "confirm", signal?: AbortSignal) => {
    const asked: { answer?: TeacherAnswer } = {};
    void buddy.askTeacher({ question, kind, signal }).then((answer) => (asked.answer = answer));
    return asked;
  };
  const askPermission = (extra: Partial<PermissionAsk> = {}) => {
    const asked: { option?: string | null } = {};
    const options: PermissionAsk["options"] = [{ optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }];
    void buddy.permissionRequest({ tool: "PowerShell", options, ...extra }).then((option) => (asked.option = option));
    return asked;
  };
  return { ...f, agent, buddy, pass, ask, askPermission, call: f.calls.started[0] };
}

// ---- 問和回答 ----

test("前台念問題，先說是哪個指令，對話框也顯示；router 的小模型讀老師的原話，一字不改，大腦收到同意", async () => {
  const t = await atWork([...READ, ...says(9000, "好啊，就刪了吧", "b")]);
  const asked = t.ask();
  await flush();
  assert.deepEqual(t.call.said, [{ text: ASKED, delegation: "a" }]);
  assert.equal(t.view.bubble, `通話中 0:04｜關於「把舊報告刪掉」：${QUESTION}`);
  await t.pass(8500);
  assert.deepEqual(asked.answer, { kind: "agree" });
  assert.deepEqual(t.judgeCalls, [{ question: QUESTION, answer: "好啊，就刪了吧" }]);
  assert.equal(t.reader.got.at(-1)!.question, QUESTION);
  assert.deepEqual(t.call.said.slice(1), [{ text: "", delegation: "b" }]);
  assert.deepEqual(t.agent.prompts, ["把舊報告刪掉"]);
  assert.equal(t.buddy.history().length, 1);
  assert.doesNotMatch(t.view.bubble!, /要刪除/);
  await t.agent.reply("舊報告刪掉了。");
  assert.deepEqual(t.call.said.at(-1), { text: "結果：舊報告刪掉了。", delegation: "a" });
});

test("反問：大腦收到老師自己的話；念問題時多說幾個字或分成兩段都可以", async () => {
  const t = await atWork([...frontSays(5000, "好，關於把舊報告刪掉這件事"), ...frontSays(8000, "要關哪一個？"), ...says(10_500, "左邊那個", "b")]);
  const asked = t.ask("要關哪一個？", "ask_back");
  await t.pass(10_000);
  assert.deepEqual(asked.answer, { kind: "reply", text: "左邊那個" });
});

test("事件順序亂掉時，也收到一樣的回答", async () => {
  for (let seed = 1; seed <= 8; seed++) {
    const t = await atWork(inAnyOrder([...READ, ...says(9000, "好啊，就刪了吧", "b")], seed));
    const asked = t.ask();
    await t.pass(9500);
    assert.deepEqual(asked.answer, { kind: "agree" }, `seed ${seed}`);
  }
});

test("有問題在等時，別的事照樣是新指令，問題還在等", async () => {
  const t = await atWork([...READ, ...says(9000, "把音量調小", "b")]);
  const asked = t.ask();
  await t.pass(8500);
  assert.equal(asked.answer, undefined);
  assert.equal(t.buddy.history().length, 2);
  assert.match(t.call.said.at(-1)!.text, /^排隊：/);
  assert.match(t.view.bubble!, /要刪除舊報告嗎/);
});

test("說完回答馬上掛斷，回答還是有效", async () => {
  const t = await atWork([...READ, ...says(9000, "好啊，就刪了吧", "b")]);
  let reply = (_: Dispatch) => {};
  t.reader.answer = () => new Promise((resolve) => (reply = resolve));
  const asked = t.ask();
  await t.pass(8500);
  t.buddy.click();
  reply({ kind: "answer" });
  await flush();
  assert.deepEqual(asked.answer, { kind: "agree" });
});

// ---- 沒有派工 ----

test("老師說「好」但是沒有派工：確認點還在等，什麼都沒有送給大腦", async () => {
  const t = await atWork([...READ, ...teacherSays(9000, ["好"])]);
  const asked = t.ask();
  await t.pass(12_000);
  assert.equal(asked.answer, undefined);
  assert.match(t.view.bubble!, /要刪除舊報告嗎/);
  assert.equal(t.call.said.length, 1);
});

test("前台說了「好」但是沒有派工：確認點還在等，前台再問一次，之後的回答有效", async () => {
  const t = await atWork([...READ, ...teacherSays(9000, ["好"]), ...frontSays(10_000, "好。"), ...frontSays(14_000, `我還沒有收到你的回答。關於把舊報告刪掉，${QUESTION}`), ...says(20_500, "可以", "c")]);
  const asked = t.ask();
  await t.pass(9800);
  assert.equal(asked.answer, undefined);
  assert.deepEqual(t.call.said.slice(1), [{ text: NO_ANSWER, delegation: "a" }]);
  await t.pass(9500);
  assert.deepEqual(asked.answer, { kind: "agree" });
});

test("前台只念了問題，或是說的話屬於一個派工：不再問一次", async () => {
  const quiet = await atWork(READ);
  quiet.ask();
  await quiet.pass(15_000);
  assert.equal(quiet.call.said.length, 1);
  const other = await atWork([...READ, ...says(9000, "把音量調小", "b"), ...frontSays(12_500, "好，這件事會在前面那件事之後做。")]);
  other.ask();
  await other.pass(17_000);
  assert.equal(other.call.said.filter((s) => s.text.startsWith("問題：")).length, 1);
});

test("前台一直說話又不派工：最多再問 3 次，對話框照樣顯示問題", async () => {
  const t = await atWork([...READ, ...[10, 20, 30, 40, 50, 60].flatMap((s) => frontSays(s * 1000, "好。"))]);
  const asked = t.ask();
  await t.pass(65_000);
  assert.equal(t.call.said.filter((s) => s.text === NO_ANSWER).length, 3);
  assert.equal(asked.answer, undefined);
  assert.match(t.view.bubble!, /要刪除舊報告嗎/);
});

// ---- 念完以前和回音 ----

test("問題念完以前說的「好」不是回答：再問一次", async () => {
  const t = await atWork([...READ, ...says(6000, "好", "b")]);
  const asked = t.ask();
  await t.pass(8000);
  assert.equal(asked.answer, undefined);
  assert.deepEqual(t.call.said.filter((s) => s.text === NOT_CLEAR), [{ text: NOT_CLEAR, delegation: "b" }]);
  assert.equal(t.buddy.history().length, 1);
});

test("前台先念別的旁白、還沒有念問題時，「好」不是回答", async () => {
  const t = await atWork([...frontSays(5000, "我正在整理舊報告的資料夾。"), ...says(9500, "好", "b")]);
  const asked = t.ask();
  await t.pass(8500);
  assert.equal(asked.answer, undefined);
  assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
});

test("喇叭的回音有派工也不是同意", async () => {
  for (const echo of [frontSaysWithEcho(5000, `關於把舊報告刪掉，${QUESTION}好。`), [...READ, ...frontSaysWithEcho(9500, "好。")]]) {
    const t = await atWork([...echo, ...delegation(10_200, "b")]);
    const asked = t.ask();
    await t.pass(12_000);
    assert.equal(asked.answer, undefined);
    assert.equal(t.buddy.history().length, 1);
  }
});

test("前台用別的話念問題：再問一次後，才收下回答", async () => {
  const english = (startMs: number) => frontSays(startMs, "Do you want to delete the old reports now");
  const t = await atWork([...english(5000), ...says(12_000, "可以", "b"), ...english(15_000), ...says(22_000, "可以", "c")]);
  const asked = t.ask();
  await t.pass(12_000);
  assert.equal(asked.answer, undefined);
  assert.deepEqual(t.call.said.at(-1), { text: NOT_CLEAR, delegation: "b" });
  await t.pass(9000);
  assert.deepEqual(asked.answer, { kind: "agree" });
});

test("先說「不要」又說「好了」，而且只有一個派工：不清楚，再問一次", async () => {
  const t = await atWork([...READ, ...teacherSays(9000, ["不要刪"]), ...says(10_400, "好了", "b")]);
  const asked = t.ask();
  await t.pass(9500);
  assert.equal(asked.answer, undefined);
  assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
});

// ---- 回答以前說的話 (VC-334) ----

test("念完問題後先說條件，停一下才說「好」，只有一個派工：確認點再問一次；反問時，大腦也收到前面的每一句", async () => {
  for (const first of ["只刪第一份", "先等一下"]) {
    const t = await atWork([...READ, ...teacherSays(9000, [first]), ...says(9900 + first.length * 150, "好", "b")]);
    const asked = t.ask();
    await t.pass(9500);
    assert.equal(asked.answer, undefined, first);
    assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
  }
  const back = await atWork([...frontSays(5000, "關於把舊報告刪掉，要關哪一個？"), ...teacherSays(8000, ["不是現在這個"]), ...says(10_000, "左邊那個", "b")]);
  const asked = back.ask("要關哪一個？", "ask_back");
  await back.pass(9500);
  assert.deepEqual(asked.answer, { kind: "reply", text: "左邊那個", before: ["不是現在這個"] });
  assert.match(answerForAgent(asked.answer!), /「左邊那個」.*「不是現在這個」/);
});

test("條件和「好」之間隔了很久，中間還有別的指令：確認點再問一次；反問時，大腦還是收到條件，但是不收到那個指令", async () => {
  for (const kind of ["confirm", "ask_back"] as const) {
    const t = await atWork([...READ, ...teacherSays(9000, ["只刪第一份"]), ...says(11_500, "把音量調小", "b"), ...teacherSays(16_000, ["我們看課本"]), ...says(26_000, "好", "c")]);
    const asked = t.ask(QUESTION, kind);
    await t.pass(25_000);
    assert.deepEqual(asked.answer, kind === "confirm" ? undefined : { kind: "reply", text: "好", before: ["只刪第一份", "我們看課本"] });
    if (kind === "confirm") assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
  }
});

test("講課的話沒有派工：不會變成回答；反問時，大腦知道那些話不算同意", async () => {
  const lecture = [...teacherSays(9000, ["可以送出答案了"]), ...teacherSays(12_000, ["好很棒"])];
  const none = await atWork([...READ, ...lecture]);
  const waits = none.ask();
  await none.pass(15_000);
  assert.equal(waits.answer, undefined);
  const t = await atWork([...READ, ...lecture, ...says(14_500, "嗯我想想", "b")]);
  const asked = t.ask();
  await t.pass(14_000);
  assert.equal(asked.answer, undefined);
  assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
  const back = await atWork([...READ, ...lecture, ...says(14_500, "嗯我想想", "b")]);
  const reply = back.ask(QUESTION, "ask_back");
  await back.pass(14_000);
  assert.deepEqual(reply.answer, { kind: "reply", text: "嗯我想想", before: ["可以送出答案了", "好很棒"] });
  assert.match(answerForAgent(reply.answer!), /不能當作同意/);
});

test("大腦的確認點：講課一直有「不要」時，再問 3 次以後不再問，也不會通過", async () => {
  const round = (s: number) => [...teacherSays(s * 1000, ["不要講話"]), ...says(s * 1000 + 2000, "好", `w${s}`), ...frontSays(s * 1000 + 6000, `我沒聽清楚。關於把舊報告刪掉，${QUESTION}`)];
  const t = await atWork([...READ, ...[9, 24, 39, 54].flatMap(round)]);
  const asked = t.ask();
  await t.pass(50_000);
  assert.equal(asked.answer, undefined);
  await t.pass(7000);
  assert.equal(t.call.said.filter((s) => s.text === NOT_CLEAR).length, 3);
  assert.equal(asked.answer, undefined);
  assert.match(t.view.bubble!, /要刪除舊報告嗎/);
});

// ---- 條件不會不見 (VC-334) ----

const PERMISSION = "「執行指令」被關掉了，要臨時允許一次嗎？";
const PERMISSION_READ = frontSays(5000, `關於把舊報告刪掉，${PERMISSION}`);
const PERMISSION_AGAIN = `問題：我沒聽清楚。關於「把舊報告刪掉」：${PERMISSION}`;
/** The small model needs `ms`. Only 「把…」 is a 指令, and the words in `fails` make it fail. */
const slowly = (t: Awaited<ReturnType<typeof atWork>>, ms: number, fails: string[] = []) => {
  t.reader.answer = ({ words }) =>
    new Promise((resolve, reject) =>
      t.clock.setTimeout(() => (fails.includes(words) ? reject(new Error("router 回應 500")) : resolve(words.startsWith("把") ? { kind: "command", text: words } : { kind: "answer" })), ms));
};

test("條件和「好」各有一個派工，小模型很慢：「好」不會單獨通過", async () => {
  for (const first of ["只允許讀檔案", "先等一下"]) {
    const t = await atWork([...PERMISSION_READ, ...says(11_500, first, "b"), ...says(14_000, "好", "c")]);
    slowly(t, 2500);
    t.ports.answerJudge.judge = (_q, answer) => new Promise((resolve) => t.clock.setTimeout(() => resolve(answer === "好" ? "agree" : "unclear"), 2500));
    const asked = t.askPermission();
    await t.pass(20_000);
    assert.equal(asked.option, undefined, first);
    assert.equal(t.call.said.at(-1)!.text, PERMISSION_AGAIN);
  }
});

test("小模型讀不到條件，再念完以前就說「好」：條件還在", async () => {
  const permission = await atWork([...PERMISSION_READ, ...says(11_500, "只允許讀檔案", "b"), ...says(15_500, "好", "c")], { verdict: "agree" });
  slowly(permission, 100, ["只允許讀檔案"]);
  const waits = permission.askPermission();
  await permission.pass(16_000);
  assert.equal(waits.option, undefined);

  const t = await atWork([...READ, ...says(9000, "只刪第一份", "b"), ...says(13_000, "好", "c")]);
  slowly(t, 100, ["只刪第一份"]);
  const asked = t.ask();
  await t.pass(13_000);
  assert.equal(asked.answer, undefined);
  assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
});

test("問題還在念時說的指令：反問的回答沒有它；確認點多問一次", async () => {
  const brain = await atWork([...READ, ...says(6500, "把音量調小", "b"), ...says(11_500, "好", "c")]);
  slowly(brain, 2500);
  const reply = brain.ask(QUESTION, "ask_back");
  await brain.pass(13_000);
  assert.deepEqual(reply.answer, { kind: "reply", text: "好" });

  const t = await atWork([...PERMISSION_READ, ...says(8000, "把音量調小", "b"), ...says(12_500, "好", "c"), ...frontSays(19_000, `關於把舊報告刪掉，${PERMISSION}`), ...says(26_000, "好", "d")], { verdict: "agree" });
  slowly(t, 2500);
  const asked = t.askPermission();
  await t.pass(14_000);
  assert.equal(asked.option, undefined);
  assert.equal(t.call.said.at(-1)!.text, PERMISSION_AGAIN);
  await t.pass(14_000);
  assert.equal(asked.option, "yes");
});

test("再問以後，前台沒有念問題，只說了別的話：條件還在", async () => {
  const t = await atWork([...PERMISSION_READ, ...teacherSays(11_500, ["只允許讀檔案"]), ...says(13_500, "好", "b"), ...frontSays(17_500, "好的，沒問題，我等你決定要怎麼做。"), ...says(22_000, "好", "c")], { verdict: "agree" });
  const asked = t.askPermission();
  await t.pass(21_000);
  assert.equal(asked.option, undefined);
});

test("問題還沒有念完時說「不要」，沒有派工，念完再說「好」：不清楚，再問一次", async () => {
  const t = await atWork([...READ, ...teacherSays(7000, ["不要"]), ...says(9000, "好", "b")]);
  const asked = t.ask();
  await t.pass(9000);
  assert.equal(asked.answer, undefined);
  assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
});

test("講課時再問了 3 次以後：老師停一下再清楚地回答，會再問一次，之後的回答有效", async () => {
  const round = (s: number) => [...teacherSays(s * 1000, ["同學看這裡"]), ...says(s * 1000 + 2000, "好", `w${s}`), ...frontSays(s * 1000 + 6000, `我沒聽清楚。關於把舊報告刪掉，${PERMISSION}`)];
  // The last round gets no reading, because the 夥伴 does not ask then.
  const rounds = [...[12, 27, 42].flatMap(round), ...round(57).slice(0, -3)];
  for (const laterMs of [13_000, 33_000]) {
    const at = 59_000 + laterMs;
    // A word of the 前台 stops the 20 秒 rule in the longer pause.
    const t = await atWork([...PERMISSION_READ, ...rounds, ...(laterMs > 20_000 ? frontSays(75_000, "好。") : []), ...says(at, "好，可以", "x"), ...frontSays(at + 5000, `我沒聽清楚。關於把舊報告刪掉，${PERMISSION}`), ...says(at + 13_000, "好，可以", "y")], { verdict: "agree" });
    const asked = t.askPermission();
    const asks = () => t.call.said.filter((s) => s.text === PERMISSION_AGAIN).length;
    await t.pass(at - 4500);
    assert.equal(asks(), 3);
    await t.pass(4000);
    assert.equal(asks(), 4);
    assert.equal(asked.option, undefined);
    await t.pass(14_000);
    assert.equal(asked.option, "yes", String(laterMs));
  }
});

// ---- 清楚的回答一定能通過，條件一定擋得住 (VC-334) ----

/** A 確認點 of the 夥伴 and one of the 大腦, with the words that the 前台 reads. `passed`: the 同意 of the teacher arrived. */
const KINDS = [
  { name: "permission", whole: `關於把舊報告刪掉，${PERMISSION}`, other: "現在不能執行指令，這一次要不要讓我先用一下？" },
  { name: "brain", whole: `關於把舊報告刪掉，${QUESTION}`, other: "那些以前的舊檔案，我現在可以清掉了嗎？" },
] as const;
async function askKind(name: "permission" | "brain", script: TimedEvent[]) {
  const t = await atWork(script);
  t.reader.answer = async ({ words }) => (words.startsWith("把") ? { kind: "command", text: words } : { kind: "answer" });
  const permission = name === "permission" ? t.askPermission() : null;
  const brain = name === "brain" ? t.ask() : null;
  const passed = () => (permission ? permission.option === "yes" : brain!.answer?.kind === "agree");
  return { ...t, permission, brain, passed };
}

test("照原文念完，老師清楚同意：第一次就通過", async () => {
  for (const { name, whole } of KINDS)
    for (const yes of ["同意", "沒問題，允許", "Yes, go ahead"]) {
      const t = await askKind(name, [...frontSays(5000, whole), ...says(12_000, yes, "b")]);
      await t.pass(14_000);
      assert.equal(t.passed(), true, `${name} ${yes}`);
    }
});

test("前台用別的話或英文念：老師清楚同意，最晚第二次通過", async () => {
  for (const { name, other } of KINDS)
    for (const read of [other, "May I run this command one time for the old reports now?"])
      for (const yes of ["同意", "沒問題，同意", "Yes, go ahead"]) {
        const t = await askKind(name, [...frontSays(5000, read), ...says(15_000, yes, "b"), ...frontSays(20_000, read), ...says(30_000, yes, "c")]);
        await t.pass(32_000);
        assert.equal(t.passed(), true, `${name} ${read} ${yes}`);
      }
});

test("先說講課的話再同意：再問一次，完整念完以後的同意有效", async () => {
  for (const { name, whole } of KINDS) {
    const t = await askKind(name, [...frontSays(5000, whole), ...teacherSays(11_500, ["同學看這裡"]), ...says(13_500, "同意", "b"), ...frontSays(18_000, `我沒聽清楚。${whole}`), ...says(25_500, "同意", "c")]);
    await t.pass(13_500);
    assert.equal(t.passed(), false, name);
    await t.pass(11_000);
    assert.equal(t.passed(), true, name);
  }
});

test("條件以後的「好」：沒有完整再念一次，就不會單獨通過", async () => {
  const condition = [teacherSays(11_500, ["只允許讀檔案"]), says(11_500, "只允許讀檔案", "b")];
  for (const { name, whole, other } of KINDS)
    for (const first of condition) {
      const t = await askKind(name, [...frontSays(5000, whole), ...first, ...says(15_000, "好", "c"), ...frontSays(20_000, other), ...says(27_000, "好", "d")]);
      await t.pass(28_000);
      assert.equal(t.passed(), false, name);
    }
});

test("回音有簡體字，而且問題自己有「不要」：不算老師說的", async () => {
  const echo = (startMs: number, text: string, heard: string): TimedEvent[] => {
    const endMs = startMs + text.length * 150;
    return [...frontSays(startMs, text), { at: endMs + 300, event: { type: "words", who: "teacher", text: heard, startMs, endMs } }];
  };
  const t = await atWork([...echo(5000, "關於把舊報告刪掉，要不要刪除舊報告？", "關於把舊報告删掉，要不要删除舊報告？"), ...says(12_000, "好", "b")]);
  const asked = t.ask("要不要刪除舊報告？");
  await t.pass(12_000);
  assert.deepEqual(asked.answer, { kind: "agree" });
});

test("小模型把條件當成指令：權限開關和大腦的確認點都不會因為後面的「好」通過", async () => {
  for (const first of ["只允許讀檔案", "不要執行"]) {
    const t = await atWork([...PERMISSION_READ, ...says(11_500, first, "b"), ...says(15_500, "好", "c")], { verdict: "agree" });
    t.reader.answer = async ({ words }) => (words === "好" ? { kind: "answer" } : { kind: "command", text: words });
    const asked = t.askPermission();
    await t.pass(15_000);
    assert.equal(asked.option, undefined, first);
  }
  const t = await atWork([...READ, ...says(9000, "不要刪除", "b"), ...says(13_000, "好", "c")]);
  t.reader.answer = async ({ words }) => (words === "好" ? { kind: "answer" } : { kind: "command", text: words });
  const asked = t.ask();
  await t.pass(13_000);
  assert.equal(asked.answer, undefined);
  assert.equal(t.call.said.at(-1)!.text, NOT_CLEAR);
});

test("大腦的確認點用別的話念，前面有一句「不要講話」：沒有照原文再念完，就不會通過", async () => {
  const other = KINDS[1].other;
  const rounds = [25, 40, 55, 70, 85].flatMap((s) => [...says(s * 1000, "好", `w${s}`), ...frontSays(s * 1000 + 5000, other)]);
  const t = await atWork([...frontSays(5000, other), ...says(12_000, "好", "a1"), ...frontSays(16_000, other), ...teacherSays(19_700, ["不要講話"]), ...rounds]);
  const asked = t.ask();
  await t.pass(90_000);
  assert.equal(asked.answer, undefined);
  assert.match(t.view.bubble!, /要刪除舊報告嗎/);
});

// ---- 權限開關 ----

test("權限開關的確認點：沒有派工不會通過；有派工時由 router 的模型判斷", async () => {
  const none = await atWork([...PERMISSION_READ, ...teacherSays(11_500, ["可以"])]);
  const waits = none.askPermission();
  await none.pass(12_000);
  assert.equal(waits.option, undefined);
  assert.deepEqual(none.judgeCalls, []);

  for (const [words, verdict, option] of [["可以啊", "agree", "yes"], ["不要", "disagree", "no"]] as const) {
    const t = await atWork([...PERMISSION_READ, ...says(11_500, words, "b")], { verdict });
    const asked = t.askPermission();
    await t.pass(11_000);
    assert.equal(asked.option, option);
    assert.deepEqual(t.judgeCalls, [{ question: PERMISSION, answer: words }]);
  }
});

test("權限開關的確認點：模型說不清楚時再問一次", async () => {
  const t = await atWork([...PERMISSION_READ, ...says(11_500, "嗯，我想想", "b")], { verdict: "unclear" });
  const asked = t.askPermission();
  await t.pass(11_000);
  assert.equal(asked.option, undefined);
  assert.equal(t.call.said.at(-1)!.text, `問題：我沒聽清楚。關於「把舊報告刪掉」：${PERMISSION}`);
});

test("權限開關的確認點：模型失敗時不用詞表猜，同意和不同意都再問一次", async () => {
  for (const words of ["嗯，我想想", "好險還沒刪", "可以", "不要"]) {
    const t = await atWork([...PERMISSION_READ, ...says(11_500, words, "b")], { failJudge: "router 回應 500" });
    const asked = t.askPermission();
    await t.pass(11_000);
    assert.equal(asked.option, undefined, words);
    assert.equal(t.call.said.at(-1)!.text, `問題：我沒聽清楚。關於「把舊報告刪掉」：${PERMISSION}`, words);
    assert.match(t.logLines.join("\n"), /answer judge failed: router 回應 500/);
  }
});

test("權限開關的確認點：模型失敗後再問，模型好了以後的「可以」有效", async () => {
  const t = await atWork([...PERMISSION_READ, ...says(11_500, "可以", "b"), ...frontSays(15_000, `我沒聽清楚。關於把舊報告刪掉，${PERMISSION}`), ...says(22_500, "可以", "c")]);
  let fail = true;
  t.ports.answerJudge.judge = async () => {
    if (fail) throw new Error("router 回應 500");
    return "agree";
  };
  const asked = t.askPermission();
  await t.pass(11_000);
  assert.equal(asked.option, undefined);
  fail = false;
  await t.pass(11_000);
  assert.equal(asked.option, "yes");
});

test("權限開關的確認點：前面那句的模型失敗了，以後也不算同意", async () => {
  const t = await atWork([...says(5500, "好險還沒刪", "b"), ...PERMISSION_READ, ...says(11_500, "好", "c")]);
  t.ports.answerJudge.judge = async (_q, answer) => {
    if (answer === "好險還沒刪") throw new Error("router 回應 500");
    return "agree";
  };
  const asked = t.askPermission();
  await t.pass(11_000);
  assert.equal(asked.option, undefined);
  assert.equal(t.call.said.filter((s) => s.text.startsWith("問題：我沒聽清楚")).length, 2);
});

test("權限開關的確認點：模型一直失敗，老師一直回答：最多再問 3 次，不會同意；模型好了以後的回答照樣有效", async () => {
  const answers = [11_500, 15_500, 19_500, 23_500, 27_500].flatMap((s, i) => says(s, "可以", `w${i}`));
  const t = await atWork([...PERMISSION_READ, ...answers, ...says(31_500, "可以", "ok")]);
  let fail = true;
  t.ports.answerJudge.judge = async () => {
    if (fail) throw new Error("router 回應 500");
    return "agree";
  };
  const asked = t.askPermission();
  await t.pass(25_000);
  assert.equal(asked.option, undefined);
  assert.equal(t.call.said.filter((s) => s.text.startsWith("問題：我沒聽清楚")).length, 3);
  assert.match(t.view.bubble!, /要臨時允許一次嗎/);
  fail = false;
  await t.pass(4000);
  assert.equal(asked.option, "yes");
});

test("權限開關的確認點：模型一直失敗：再問 3 次以後問題還在，10 分鐘到了當作不同意", async () => {
  const answers = [11_500, 15_500, 19_500, 23_500, 27_500].flatMap((s, i) => says(s, "可以", `w${i}`));
  const t = await atWork([...PERMISSION_READ, ...answers], { failJudge: "router 回應 500" });
  const asked = t.askPermission();
  await t.pass(25_000);
  assert.equal(t.call.said.filter((s) => s.text.startsWith("問題：我沒聽清楚")).length, 3);
  await t.pass(570_000);
  assert.equal(asked.option, undefined);
  assert.match(t.view.bubble!, /要臨時允許一次嗎/);
  await t.pass(10_000);
  assert.equal(asked.option, "no");
  assert.equal(t.call.said.filter((s) => s.text.startsWith("問題：我沒聽清楚")).length, 3);
});

test("模型還在判斷「好」時，老師又說「不要」：以後面的為準", async () => {
  const t = await atWork([...PERMISSION_READ, ...says(11_500, "好", "b"), ...says(15_000, "不要", "c")]);
  const verdicts: (() => void)[] = [];
  t.ports.answerJudge.judge = (_q, answer) => new Promise((resolve) => verdicts.push(() => resolve(answer === "好" ? "agree" : "disagree")));
  const asked = t.askPermission();
  await t.pass(14_500);
  assert.equal(verdicts.length, 2);
  verdicts[0]();
  await flush();
  assert.equal(asked.option, undefined);
  verdicts[1]();
  await flush();
  assert.equal(asked.option, "no");
});

test("權限開關的確認點：「好」以前還說了別的話，就再問一次；再念完以後的「好」有效", async () => {
  for (const first of ["只允許讀檔案", "先等一下", "同學看這裡"]) {
    const t = await atWork([...PERMISSION_READ, ...teacherSays(11_500, [first]), ...says(13_500, "好", "b"), ...frontSays(18_000, `我沒聽清楚。關於把舊報告刪掉，${PERMISSION}`), ...says(25_500, "好", "c")], { verdict: "agree" });
    const asked = t.askPermission();
    await t.pass(13_500);
    assert.equal(asked.option, undefined, first);
    assert.deepEqual(t.call.said.filter((s) => s.text.startsWith("問題：我沒聽清楚")), [{ text: `問題：我沒聽清楚。關於「把舊報告刪掉」：${PERMISSION}`, delegation: "b" }]);
    await t.pass(11_000);
    assert.equal(asked.option, "yes", first);
  }
});

test("權限開關的確認點：再念完以前就說「好」，前面的條件還在，所以不通過", async () => {
  const t = await atWork([...PERMISSION_READ, ...teacherSays(11_500, ["只允許讀檔案"]), ...says(13_500, "好", "b"), ...says(17_500, "可以", "c")], { verdict: "agree" });
  const asked = t.askPermission();
  await t.pass(18_000);
  assert.equal(asked.option, undefined);
});

test("權限開關的確認點：先說「好」沒有派工，再說一次就通過；前面說過別的話時，「不要」也馬上有效", async () => {
  for (const [first, words, verdict, option] of [["好", "好", "agree", "yes"], ["先等一下", "不要", "disagree", "no"]] as const) {
    const t = await atWork([...PERMISSION_READ, ...teacherSays(11_500, [first]), ...says(13_200, words, "b")], { verdict });
    const asked = t.askPermission();
    await t.pass(13_000);
    assert.equal(asked.option, option);
  }
});

test("老師一直講課，前台又一直派工「好」：最多再問 3 次，不會通過，對話框照樣顯示問題", async () => {
  const round = (s: number) => [...teacherSays(s * 1000, ["同學看這裡"]), ...says(s * 1000 + 2000, "好", `w${s}`), ...frontSays(s * 1000 + 6000, `我沒聽清楚。關於把舊報告刪掉，${PERMISSION}`)];
  const t = await atWork([...PERMISSION_READ, ...[12, 27, 42, 57, 72, 87].flatMap(round)], { verdict: "agree" });
  const asked = t.askPermission();
  await t.pass(96_000);
  assert.equal(asked.option, undefined);
  assert.equal(t.call.said.filter((s) => s.text.startsWith("問題：我沒聽清楚")).length, 3);
  assert.match(t.view.bubble!, /要臨時允許一次嗎/);
});

// ---- 一個一個問，10 分鐘 ----

test("兩個問題一個一個問，先到先問", async () => {
  const t = await atWork([...READ, ...says(9000, "好啊，就刪了吧", "b"), ...frontSays(13_000, "關於把舊報告刪掉，備份也要刪嗎？"), ...says(17_500, "不要", "c")]);
  const first = t.ask();
  const second = t.ask("備份也要刪嗎？");
  await t.pass(5000);
  assert.deepEqual(t.call.said.map((s) => s.text), [ASKED]);
  await t.pass(3500);
  assert.deepEqual(first.answer, { kind: "agree" });
  assert.equal(second.answer, undefined);
  assert.equal(t.call.said.at(-1)!.text, "問題：關於「把舊報告刪掉」：備份也要刪嗎？");
  assert.match(t.view.bubble!, /備份也要刪嗎/);
  await t.pass(8000);
  assert.deepEqual(second.answer, { kind: "disagree", reason: "said" });
});

/** Hang up, and call again `beforeEndMs` before the 10 minutes of a question that was asked just now are over. */
async function callAgain(t: Awaited<ReturnType<typeof atWork>>, beforeEndMs: number, script: TimedEvent[]) {
  await t.pass(1000);
  t.buddy.click();
  await t.pass(600_000 - 1000 - beforeEndMs - 1700);
  t.calls.plan = { connectMs: 1700, script };
  t.buddy.click();
  await t.pass(1700);
  return t.calls.started[1];
}

test("9 分 59 秒還能回答：下一次通話再問一次，原來的 10 分鐘照算", async () => {
  const t = await atWork([]);
  const asked = t.ask();
  // Connected at 9:40. The answer is complete at 9:59.
  const call = await callAgain(t, 20_000, [...frontSays(1000, `關於把舊報告刪掉，${QUESTION}`), ...says(18_500, "可以", "b")]);
  // The 通話 starts with the question, so nobody has to ask for it again (VC-347).
  assert.ok(call.setup.opening!.endsWith(ASKED));
  await t.pass(19_900);
  assert.deepEqual(call.said, []);
  assert.equal(asked.answer, undefined); // it is still on its way
  await t.pass(1500);
  assert.deepEqual(asked.answer, { kind: "agree" });
});

test("10 分鐘到：當作不同意，大腦收到沒有回答；第二個問題從問的時候開始算", async () => {
  const t = await atWork([]);
  const asked = t.ask();
  const second = t.ask("備份也要刪嗎？");
  await t.pass(1000);
  t.buddy.click();
  assert.equal(t.view.state, "confirming");
  assert.equal(t.view.bubble, `關於「把舊報告刪掉」：${QUESTION}`);
  await t.pass(598_900);
  assert.equal(asked.answer, undefined);
  await t.pass(100);
  assert.deepEqual(asked.answer, { kind: "disagree", reason: "timeout" });
  await t.pass(599_900);
  assert.equal(second.answer, undefined);
  await t.pass(100);
  assert.deepEqual(second.answer, { kind: "disagree", reason: "timeout" });
  assert.equal(t.view.state, "processing");
});

test("ask_teacher：新版說 10 分鐘，舊版照舊是 60 秒；Claude Code 等 1 小時", async () => {
  const teacher = { askTeacher: async (): Promise<TeacherAnswer> => ({ kind: "disagree", reason: "timeout" }) };
  const run = async (newVersion?: boolean) => {
    const tool = askTeacherTool(teacher, newVersion);
    return `${tool.description} ${JSON.stringify(await tool.run({ question: "要送出報名表嗎？", kind: "confirm", ...(newVersion && { action: "send", targets: [{ name: "報名表" }] }) }, { signal: new AbortController().signal } as never))}`;
  };
  assert.match(await run(true), /up to 10 minutes.*老師 10 分鐘沒有回答，當作不同意/);
  assert.match(await run(), /up to 60 s.*老師 60 秒沒有回答，當作不同意/);
  assert.equal(answerForAgent({ kind: "disagree", reason: "timeout" }).includes("60 秒"), true);
  assert.deepEqual(TEACHER_WAIT_ENV, { CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "3600000" });
});

// ---- 小模型 ----

test("小模型失敗或太慢：請老師再說一次，沒有新指令", async () => {
  for (const answer of [() => Promise.reject(new Error("router 回應 500")), () => new Promise<Dispatch>(() => {})]) {
    const t = await atWork([...READ, ...says(9000, "好啊，就刪了吧", "b")]);
    t.reader.answer = answer;
    const asked = t.ask();
    await t.pass(16_500);
    assert.equal(asked.answer, undefined);
    assert.equal(t.call.said.filter((s) => s.text === NOT_CLEAR).length, 1);
    assert.equal(t.buddy.history().length, 1);
    await t.agent.reply("沒有刪除。");
    assert.deepEqual(t.agent.prompts, ["把舊報告刪掉"]);
  }
});

test("router 的小模型看得到問題，只回答它是不是回答；沒有問題時，「answer」是失敗", async () => {
  const bodies: { messages: { content: string }[] }[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"kind":"answer"}' } }] }));
  }) as typeof globalThis.fetch;
  const reader = new RouterDispatchReader({ baseUrl: "https://router.test", apiKey: () => "k", fetch });
  assert.deepEqual(await reader.read({ words: "好", before: [], question: QUESTION }), { kind: "answer" });
  assert.equal(JSON.parse(bodies[0].messages[1].content).question, QUESTION);
  await assert.rejects(reader.read({ words: "好", before: [] }));
});

// ---- 結束問題 ----

test("「停」、「全部停」和選單的「全部停止」：等著的問題都當作不同意", async () => {
  for (const stop of ["停", "全部停", "menu"]) {
    const t = await atWork([...READ, ...(stop === "menu" ? [] : teacherSays(9000, [stop]))]);
    const asked = [t.ask(), t.ask("備份也要刪嗎？")];
    await t.pass(7500);
    if (stop === "menu") t.buddy.stopAll!();
    await flush();
    for (const { answer } of asked) assert.deepEqual(answer, { kind: "disagree", reason: "cancelled" }, stop);
    assert.equal(t.agent.cancelCalls, 1);
    assert.doesNotMatch(t.view.bubble!, /嗎？/);
    assert.equal(t.call.said.filter((s) => s.text.startsWith("問題：")).length, 1);
  }
});

test("補充、Claude Code 取消，或指令先結束：問題也結束，當作不同意", async () => {
  const added = await atWork([...READ, ...says(9000, "只刪去年的", "b")]);
  added.reader.answer = async ({ words, commands }) => ({ kind: "addition", to: commands![0].id, text: words });
  const first = added.ask();
  await added.pass(8500);
  assert.deepEqual(first.answer, { kind: "disagree", reason: "cancelled" });

  const t = await atWork(READ);
  const abort = new AbortController();
  const one = t.ask(QUESTION, "confirm", abort.signal);
  const permission = t.askPermission();
  abort.abort();
  await flush();
  assert.deepEqual(one.answer, { kind: "disagree", reason: "cancelled" });
  assert.equal(permission.option, undefined);
  await t.agent.reply("沒有刪除。");
  assert.equal(permission.option, "no");
  const late = t.ask();
  await flush();
  assert.deepEqual(late.answer, { kind: "disagree", reason: "cancelled" });
});

test("前台的指示：照念問題，而且回答問題一定要派工", async () => {
  const { instructions } = (await atWork([])).call.setup;
  assert.match(instructions, /「問題：」.*照原文念/);
  assert.match(instructions, /老師回答問題時，一定要派工/);
});
