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

test("前台念問題，先說是哪個指令，對話框也顯示；大腦收到老師的原話，一字不改", async () => {
  const t = await atWork([...READ, ...says(9000, "好啊，就刪了吧", "b")]);
  const asked = t.ask();
  await flush();
  assert.deepEqual(t.call.said, [{ text: ASKED, delegation: "a" }]);
  assert.equal(t.view.bubble, `通話中 0:04｜關於「把舊報告刪掉」：${QUESTION}`);
  await t.pass(8500);
  assert.deepEqual(asked.answer, { kind: "confirm_reply", text: "好啊，就刪了吧" });
  assert.equal(t.reader.got.at(-1)!.question, QUESTION);
  assert.deepEqual(t.call.said.slice(1), [{ text: "", delegation: "b" }]);
  assert.deepEqual(t.agent.prompts, ["把舊報告刪掉"]);
  assert.equal(t.buddy.history().length, 1);
  assert.doesNotMatch(t.view.bubble!, /要刪除/);
  await t.agent.reply("舊報告刪掉了。");
  assert.deepEqual(t.call.said.at(-1), { text: "結果：舊報告刪掉了。", delegation: "a" });
});
