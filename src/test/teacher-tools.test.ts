// ask_teacher on the 夥伴 MCP (ticket #7), over real HTTP with the MCP SDK client. The 夥伴 is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startBuddyMcp } from "../main/buddy-mcp";
import { askTeacherTool } from "../main/teacher-tools";
import type { TeacherAnswer, TeacherQuestion } from "../core/teacher-question";

function fakeTeacher() {
  const asked: TeacherQuestion[] = [];
  let answer: (a: TeacherAnswer) => void = () => {};
  const teacher = {
    askTeacher: (q: TeacherQuestion) => {
      asked.push(q);
      return new Promise<TeacherAnswer>((resolve) => (answer = resolve));
    },
  };
  return { teacher, asked, answer: (a: TeacherAnswer) => answer(a) };
}

async function setup(t: { after(fn: () => unknown): void }, teacher: ReturnType<typeof fakeTeacher>["teacher"]) {
  const mcp = await startBuddyMcp([askTeacherTool(teacher)]);
  t.after(() => mcp.close());
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: { Authorization: `Bearer ${mcp.token}` } } }),
  );
  t.after(() => client.close());
  return client;
}

const text = (r: any) => r.content.map((c: any) => c.text).join("");

test("夥伴 MCP 有 ask_teacher，而且不會延後載入", async (t) => {
  const client = await setup(t, fakeTeacher().teacher);
  const { tools } = await client.listTools();
  const tool = tools.find((x) => x.name === "ask_teacher");
  assert.ok(tool);
  assert.equal(tool._meta?.["anthropic/alwaysLoad"], true);
  assert.deepEqual(Object.keys((tool.inputSchema as any).properties).sort(), ["kind", "question"]);
});

test("ask_teacher 等到老師回答後才回傳；同意", async (t) => {
  const f = fakeTeacher();
  const client = await setup(t, f.teacher);
  let returned = false;
  const call = client.callTool({ name: "ask_teacher", arguments: { question: "要送出表單嗎？", kind: "confirm" } });
  void call.then(() => (returned = true));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(f.asked.length, 1);
  assert.equal(f.asked[0]!.question, "要送出表單嗎？");
  assert.equal(f.asked[0]!.kind, "confirm");
  assert.equal(returned, false);

  f.answer({ kind: "agree" });
  const result = await call;
  assert.match(text(result), /老師同意/);
  assert.notEqual(result.isError, true);
});

test("ask_teacher：不同意與 60 秒逾時都告訴 Claude Code 不要做", async (t) => {
  const f = fakeTeacher();
  const client = await setup(t, f.teacher);
  let call = client.callTool({ name: "ask_teacher", arguments: { question: "要刪除嗎？", kind: "confirm" } });
  await new Promise((r) => setTimeout(r, 50));
  f.answer({ kind: "disagree", reason: "said" });
  assert.match(text(await call), /老師不同意.*不要做/);

  call = client.callTool({ name: "ask_teacher", arguments: { question: "要付款嗎？" } });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(f.asked[1]!.kind, "confirm"); // the default kind is a 確認點
  f.answer({ kind: "disagree", reason: "timeout" });
  assert.match(text(await call), /60 秒.*不同意/);
});

test("ask_teacher 反問：回傳老師說的話", async (t) => {
  const f = fakeTeacher();
  const client = await setup(t, f.teacher);
  const call = client.callTool({ name: "ask_teacher", arguments: { question: "關哪一個？", kind: "ask_back" } });
  await new Promise((r) => setTimeout(r, 50));
  f.answer({ kind: "reply", text: "左邊那個" });
  assert.match(text(await call), /左邊那個/);
});
