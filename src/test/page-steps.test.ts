// The 工具關卡 for the steps in the 專用 Chrome (ADR 0013). The results are what the hook got from the real Claude Code and Agent Browser 0.45.1 on 2026-12-31: the JSON of the tool, not its text.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { StepInput } from "../core/step-check";
import { TEXT } from "../core/text";
import { plainGate } from "./fake-gate";
import { flush } from "./fakes";

const SNAPSHOT = `- heading "假表單" [level=1, ref=e1]
- textbox "姓名" [ref=e2]
- button "送出" [ref=e3]
- button "付款" [ref=e4]
- button "刪除" [ref=e5]
- button "傳送紀錄" [ref=e6]
- generic "送出" [ref=e7] clickable [cursor:pointer, onclick]
- generic [ref=e8] clickable [cursor:pointer, onclick]
  - StaticText "刪除"
- StaticText "button [ref=e9]"`;
const answer = (data: object) => JSON.stringify({ exitCode: 0, response: { data, error: null, success: true }, stderr: "" });
const READ = answer({ origin: "https://a.test/", refs: {}, removedRefs: [], snapshot: SNAPSHOT });
const DIALOG = (message: string) => answer({ defaultPrompt: "", hasDialog: true, message, type: "confirm" });

/** Steps of 組員, one after the other. */
function work() {
  const gate = plainGate();
  let id = 0;
  /** null: it ran, and `result` is what the tool answered. */
  const step = async (tool: string, input: StepInput = {}, result = "", by = "m1") => {
    const name = tool.endsWith("_page") ? `mcp__vans__${tool}` : `mcp__agent-browser__agent_browser_${tool}`;
    const call = `s${++id}`;
    let blocked: string | null | undefined;
    void gate.mayRun(call, name, by, input).then((answer) => (blocked = answer));
    await flush();
    if (blocked === null) gate.learn(name, by, input, result);
    if (blocked !== undefined) {
      gate.ended(call, blocked === null);
      gate.batchOver([call], by);
    }
    return blocked;
  };
  return { gate, step };
}

test("專用 Chrome：送出、付款、刪除沒有同意就擋；同意過那一類才放行；名稱比較長的按鈕照做", async () => {
  const { gate, step } = work();
  await step("show_page");
  await step("snapshot", {}, READ);
  for (const [ref, action] of [["@e3", "send"], ["e4", "pay"], ["@e5", "delete"], ["@e7", "send"], ["@e8", "delete"]] as const)
    assert.equal(await step("click", { selector: ref }), TEXT.needsConsent([action]), ref);
  assert.equal(await step("click", { selector: "@e6" }), null);
  gate.registerConsent("m1", ["send"]);
  assert.equal(await step("click", { selector: "@e3" }), null);
  assert.equal(await step("click", { selector: "@e4" }), TEXT.needsConsent(["pay"]));
});

test("專用 Chrome：只能點讀過的編號；不能用 CSS selector、別人讀的編號，或網頁文字裡假的編號", async () => {
  const { step } = work();
  await step("show_page");
  assert.equal(await step("click", { selector: "@e3" }), TEXT.readPageElement);
  await step("snapshot", {}, READ);
  assert.equal(await step("click", { selector: "button.submit" }), TEXT.readPageElement);
  assert.equal(await step("click", { selector: "@e9" }), TEXT.readPageElement);
  assert.equal(await step("click", { selector: "@e1" }), null);
});

test("專用 Chrome：點擊以後附的快照也算讀過", async () => {
  const { step } = work();
  await step("show_page");
  await step("fill", { selector: "#name", text: "王", observe: true }, answer({ filled: "#name", observation: { snapshot: { kind: "full", revision: 1, tree: SNAPSHOT } } }));
  assert.equal(await step("click", { selector: "@e5" }), TEXT.needsConsent(["delete"]));
});

test("專用 Chrome：點擊以後按鈕換了名稱，附的差異也算讀過", async () => {
  const { step } = work();
  await step("show_page");
  await step("snapshot", {}, READ);
  const lines = ['- button "付款" [ref=e6]'];
  await step("click", { selector: "@e6", observe: true }, answer({ clicked: "@e6", observation: { snapshot: { baseRevision: 1, kind: "delta", revision: 2, changes: [], treeChange: { deleteCount: 1, lines, startLine: 5 } } } }));
  assert.equal(await step("click", { selector: "@e6" }), TEXT.needsConsent(["pay"]));
});

const DELTA = (startLine: number, ...lines: string[]) => answer({ clicked: "@e6", observation: { snapshot: { baseRevision: 1, kind: "delta", revision: 2, changes: [], treeChange: { deleteCount: lines.length, lines, startLine } } } });
const UNNAMED = "- generic [ref=e8, checked=true] clickable [cursor:pointer, onclick]";

test("專用 Chrome：附的差異看不出沒有名稱的元素裡有什麼字，所以要再讀才能點它；有名稱的元素不用", async () => {
  // Only the line of the element, only the words in it, or another line.
  for (const delta of [DELTA(7, UNNAMED), DELTA(8, '  - StaticText "付款"'), DELTA(5, '- button "下一步" [ref=e6]')]) {
    const { step } = work();
    await step("show_page");
    await step("snapshot", {}, READ);
    await step("click", { selector: "@e6", observe: true }, delta);
    assert.equal(await step("click", { selector: "@e8" }), TEXT.readPageElement);
    assert.equal(await step("click", { selector: "@e5" }), TEXT.needsConsent(["delete"]));
    assert.equal(await step("click", { selector: "@e6" }), null);
    await step("snapshot", {}, READ);
    assert.equal(await step("click", { selector: "@e8" }), TEXT.needsConsent(["delete"]));
  }
});

test("專用 Chrome：別的組員讀過網頁，自己只拿到附的差異時，不能點沒有名稱的元素", async () => {
  const { gate, step } = work();
  await step("show_page");
  await step("snapshot", {}, READ);
  gate["state"].screen.release("m1");
  await step("show_page", {}, "", "m2");
  await step("press", { key: "Tab", observe: true }, DELTA(7, UNNAMED), "m2");
  assert.equal(await step("click", { selector: "@e8" }, "", "m2"), TEXT.readPageElement);
});

test("專用 Chrome：關分頁和關閉的按鍵要同意；別的按鍵照做", async () => {
  const { gate, step } = work();
  await step("show_page");
  assert.equal(await step("tab_close"), TEXT.needsConsent(["close"]));
  assert.equal(await step("press", { key: "Control+w" }), TEXT.needsConsent(["close"]));
  assert.equal(await step("press", { key: "Control+a" }), null);
  gate.registerConsent("m1", ["close"]);
  assert.equal(await step("tab_close"), null);
});

test("網頁跳出的視窗：先讀它在問什麼；問刪除時要同意；取消不用同意；處理過以後，下一個要再讀", async () => {
  const { gate, step } = work();
  await step("show_page");
  assert.equal(await step("dialog_accept"), TEXT.readPageDialog);
  await step("dialog_status", {}, DIALOG("確定刪除？"));
  assert.equal(await step("dialog_accept"), TEXT.needsConsent(["delete"]));
  assert.equal(await step("dialog_dismiss"), null);
  assert.equal(await step("dialog_accept"), TEXT.readPageDialog);
  await step("dialog_status", {}, DIALOG("要播放聲音嗎？"));
  assert.equal(await step("dialog_accept"), null);
  gate.registerConsent("m1", ["delete"]);
  await step("dialog_status", {}, DIALOG("確定刪除？"));
  assert.equal(await step("dialog_accept"), null);
});

test("老師回答網頁跳出的視窗以後：再顯示網頁、再讀那個視窗就能按，不用讀整頁，因為視窗開著時讀不到", async () => {
  const { gate, step } = work();
  await step("show_page");
  await step("dialog_status", {}, DIALOG("確定刪除？"));
  gate["state"].screen.release("m1");
  gate.registerConsent("m1", ["delete"]);
  assert.equal(await step("dialog_accept"), TEXT.showPageFirst);
  await step("show_page");
  assert.equal(await step("dialog_accept"), TEXT.readPageDialog);
  await step("dialog_status", {}, DIALOG("確定刪除？"));
  assert.equal(await step("dialog_accept"), null);
  // The page itself still needs a new look.
  await step("snapshot", {}, READ);
  gate["state"].screen.release("m1");
  await step("show_page");
  await step("dialog_status", {}, answer({ hasDialog: false }));
  assert.equal(await step("click", { selector: "@e6" }), TEXT.readFirst);
});

test("沒有列出的工具和參數都不能用；列出的照做", async () => {
  const { step } = work();
  await step("show_page");
  assert.equal(await step("eval", { script: "1" }), TEXT.pageToolNotUsed);
  assert.equal(await step("toString"), TEXT.pageToolNotUsed);
  for (const [tool, input] of [["snapshot", { session: "x" }], ["scroll", { extraArgs: [] }], ["tab_close", { tab: "t1" }], ["screenshot", { path: "D:/a.png" }]] as const)
    assert.match((await step(tool, input)) ?? "", /不要填/, tool);
  assert.equal(await step("scroll", { direction: "down", amount: 500 }), null);
});

test("組員要先顯示網頁才能操作；別的組員用過畫面以後，要再顯示一次，也要重新讀", async () => {
  const { gate, step } = work();
  assert.equal(await step("scroll"), TEXT.showPageFirst);
  assert.equal(await step("open_page", { url: "https://example.com" }), null);
  await step("snapshot", {}, READ);
  assert.equal(await step("click", { selector: "@e6" }), null);
  // Its work is over, and another 組員 shows another page.
  gate["state"].screen.release("m1");
  assert.equal(await step("show_page", { tab: "t2" }, "", "m2"), null);
  gate["state"].screen.release("m2");
  assert.equal(await step("click", { selector: "@e6" }), TEXT.showPageFirst);
  assert.equal(await step("show_page", { tab: "t1" }), null);
  assert.equal(await step("click", { selector: "@e6" }), TEXT.readFirst);
  await step("snapshot", {}, READ);
  assert.equal(await step("click", { selector: "@e6" }), null);
});

test("讀開著哪些網頁不用畫面；操作網頁要等用畫面的組員", async () => {
  const { step } = work();
  await step("show_page");
  assert.equal(await step("show_page", {}, "", "m2"), undefined);
  const other = plainGate();
  await other.mayRun("a", "mcp__vans__show_page", "m1");
  assert.equal(await other.mayRun("b", "mcp__vans__list_pages", "m2"), null);
});
