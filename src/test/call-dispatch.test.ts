// 新版（通話）: a 派工 goes from the words of the teacher to the 大腦, and the 前台 says the result (VC-342). In a messy 假通話.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBuddy } from "../core/buddy-core";
import type { BuddyLanguage } from "../core/language";
import type { AgentPort } from "../core/ports";
import { AcpAgent } from "../main/acp";
import { buddyFolderPaths, ensureBuddyFolder } from "../main/buddy-folder";
import { LiveCalls, type CallPage } from "../main/live-call";
import { loggedAgent } from "../main/logged-agent";
import { BUDDY_RULES, ensureWorkspace, TEAM_WORKSPACE_RULES } from "../main/workspace";
import { delegation, frontSays, frontSaysWithEcho, inAnyOrder, makeCallFakes, MESSY, sound, teacherSays, type TimedEvent } from "./fake-call";
import { FakeLead } from "./fake-lead";
import { FakeAgent, flush } from "./fakes";

/** The 新版 in a 通話 that is connected now, and that gets the events of `script`. The test plays the 大腦 with `agent`. */
async function inCall(script: TimedEvent[] = [], { ready = true, language = "zh-TW" as BuddyLanguage } = {}) {
  const agent = new FakeLead();
  const f = makeCallFakes({ agent, call: { connectMs: 1700, script } });
  const buddy = createBuddy(true, f.ports);
  agent.leads(buddy);
  buddy.languageChanged(language);
  void buddy.start();
  await flush();
  if (ready) await agent.ready();
  /** Let time pass in small steps, so that the answers of the fakes can come in between. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      f.clock.advance(Math.min(left, 100));
      await flush();
    }
  };
  buddy.click();
  await pass(1700);
  return { ...f, agent, buddy, pass, call: f.calls.started[0] };
}
const said = (startMs: number, ...pieces: string[]) => teacherSays(startMs, pieces);

// ---- 整條走通 ----

test("前台說「好」，甚至自己說「做好了」，都不算做完", async () => {
  const t = await inCall([...MESSY.blanksAndPieces, ...frontSays(4200, "好。"), ...frontSays(5500, "水果簡報打開了。")]);
  await t.pass(8000);
  assert.equal(t.view.bubble, "通話中 0:08");
  assert.deepEqual(t.buddy.history(), []);
  assert.deepEqual(t.call.said, []);
});

test("大腦失敗時，前台說沒有做成和原因，指令紀錄也有；下一個指令照樣可以做", async () => {
  const t = await inCall([...MESSY.blanksAndPieces, ...said(8000, "把音量調小"), ...delegation(9200)]);
  await t.pass(5000);
  await t.agent.fail("Claude Code 已結束（代碼 1）");
  assert.deepEqual(t.call.said, [{ text: "沒有做成：Claude Code 已結束（代碼 1）", delegation: "work-3400" }]);
  assert.equal(t.buddy.history()[0].error, "Claude Code 已結束（代碼 1）");
  await t.pass(6000);
  assert.equal(t.agent.prompts.at(-1), "把音量調小");
});

// ---- 從派工到字 ----

test("字比派工晚到時照樣做，也不先問老師", async () => {
  const t = await inCall(MESSY.lateWords);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["夥伴，把音量調小"]);
  assert.deepEqual(t.call.said, []);
});

test("老師真的說兩次一樣的話，就做兩次", async () => {
  const t = await inCall([...said(500, "往下捲"), ...delegation(1300), ...said(3500, "往下捲"), ...delegation(4300)]);
  await t.pass(7000);
  await t.agent.reply("捲好了。");
  assert.deepEqual(t.agent.prompts, ["往下捲", "往下捲"]);
});

// ---- 回音 ----

test("回音不會變成老師的話：組長知道有派工，但是沒有老師的字", async () => {
  const t = await inCall([
    ...frontSaysWithEcho(500, "水果簡報打開了。"), ...delegation(2500),
    ...frontSaysWithEcho(5000, "我沒有聽清楚，請再說一次。"), ...delegation(8000),
  ]);
  await t.pass(12_000);
  assert.deepEqual(t.agent.prompts, ["", ""]);
});

test("前台的「好」和老師的話黏在一起時，只拿掉「好」，照樣做", async () => {
  const t = await inCall([...said(500, "把音量調小"), ...frontSays(1250, "好。"), ...teacherSays(1400, ["好"]), ...delegation(1300)]);
  await t.pass(5000);
  assert.deepEqual(t.agent.prompts, ["把音量調小"]);

  // The echo comes after the 指令 went to the 大腦, and then a second 派工. The 前台 does not ask.
  const late = await inCall([...said(500, "把音量調小"), ...frontSays(1250, "好。"), ...teacherSays(1400, ["好"], { lateMs: 2500 }), ...delegation(1300), ...delegation(2400)]);
  await late.pass(7000);
  assert.deepEqual(late.agent.prompts, ["把音量調小"]);
  assert.deepEqual(late.call.said, [{ text: "", delegation: "work-1300" }]);
});

test("老師的話和前台的話只有幾個字一樣時，整句照樣送給大腦", async () => {
  for (const [front, startMs, words] of [
    ["正在把音量調大一點", 1400, "把燈關掉"], // 「把」 at the same time
    ["正在打開小畫家", 1500, "打開瀏覽器"],
    ["小畫家已經打開了", 2500, "打開瀏覽器"], // 0.3 s after the 前台
    ["已經把音量調大了", 2500, "把音量調小"], // the same 4 characters, but too late for an echo of them
  ] as const) {
    const endMs = startMs + words.length * 150;
    const t = await inCall([...frontSays(1000, front), ...said(startMs, words), ...delegation(endMs + 500)]);
    await t.pass(7000);
    assert.deepEqual(t.agent.prompts, [words], front);
    assert.deepEqual(t.call.said, [], front);
  }
});

test("老師的話的開頭和前台有一個字一樣，後面黏著前台的「好」：只拿掉「好」", async () => {
  const t = await inCall([...frontSays(1000, "把音量調大"), ...said(1100, "把燈關掉"), ...frontSays(1800, "好。"), ...said(1900, "好"), ...delegation(2600)]);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["把燈關掉"]);
});

test("真的回音，只有一部分、切成好幾段、晚一點或有一個字聽錯，都不算老師的話；有字聽錯時，組長最多收到聽錯的那一句", async () => {
  for (const pieces of [["水果簡報打開了"], ["水果", "簡報", "打開了"], ["簡報打", "開"], ["打開了"], ["開了"], ["了"], ["水果檢報", "打開了"], ["隨果簡報打開囉"]])
    for (const lateMs of [0, 200, 400]) {
      const startMs = 1000 + Math.max(0, "水果簡報打開了".indexOf(pieces[0])) * 150 + lateMs;
      const t = await inCall([...frontSays(1000, "水果簡報打開了。"), ...said(startMs, ...pieces), ...delegation(3000)]);
      await t.pass(8000);
      // The echo rule does not know a wrong character. Then the 組長 gets what is left, next to the words of the 前台, and decides.
      assert.equal(t.agent.prompts.length, 1, `${pieces} ${lateMs}`);
      assert.ok(["", "檢", "隨果簡報打開囉"].includes(t.agent.prompts[0]), `${pieces} ${lateMs}: ${t.agent.prompts}`);
      if (!/[檢隨]/.test(pieces.join(""))) assert.equal(t.agent.prompts[0], "", `${pieces} ${lateMs}`);
    }
});

// ---- 沒有字的第二個派工 ----

test("同一個派工事件來兩次，也只做一次，組長只收到一則", async () => {
  const t = await inCall([...said(500, "打開小畫家"), ...delegation(1800, "a"), ...delegation(4000, "a"), ...said(6000, "下一頁"), ...delegation(6900, "b")]);
  await t.pass(12_000);
  assert.deepEqual(t.agent.prompts, ["打開小畫家"]);
  assert.deepEqual(t.slides.turns, ["next"]);
});

test("前台的短回音黏在已經送出的指令後面：第二個派工沒有新的字，同一句話不會再送一次", async () => {
  // The sentence of the teacher ends at 1100, and the echo at 1800.
  const t = await inCall([...said(500, "把燈關掉"), ...delegation(1150), ...frontSays(1300, "馬上"), ...teacherSays(1500, ["馬上"], { lateMs: 2000 }), ...delegation(2900)]);
  await t.pass(7000);
  assert.deepEqual(t.agent.prompts, ["把燈關掉", ""]);
});

// ---- 語言 ----

test("夥伴語言是 English：前台的指示和大腦的指令都用 English，也有結果", async () => {
  const t = await inCall(MESSY.blanksAndPieces, { language: "en" });
  t.buddy.languageChanged("zh-TW"); // it applies to the next 通話
  await t.pass(5000);
  assert.deepEqual(t.agent.promptLanguages, ["en"]);
  await t.agent.reply("The fruit slides are open.");
  assert.deepEqual(t.call.said.map((s) => s.text), ["結果：The fruit slides are open."]);
  assert.match(t.call.setup.instructions, /Always speak English/);
  t.buddy.click();
  t.buddy.click();
  assert.match(t.calls.started[1].setup.instructions, /一律用台灣的繁體中文/);
  assert.doesNotMatch(t.calls.started[1].setup.instructions, /Always speak English/);
});

test("真的通話程式把前台的指示交給 router", async (t) => {
  const bodies: { path: string; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: unknown, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (init?.body) bodies.push({ path: pathname, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ data: [{ id: "live-model" }], call_id: "call-1", sdp: "answer" }));
  }) as typeof globalThis.fetch;
  const page: CallPage = { open: async () => "offer", answer: async () => {}, send: () => {}, hear: () => {}, sendVideo: async () => {}, stopVideo: () => {}, silence: () => {}, close: () => {} };
  const clock = { now: () => Date.now(), setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (h: unknown) => clearTimeout(h as NodeJS.Timeout) };
  const calls = new LiveCalls({ baseUrl: "https://router.test", apiKey: () => "k", fetch, clock, log: () => {}, newPage: () => page, voice: () => "bailin" });
  t.after(() => calls.endAll());
  calls.start(() => {}, { instructions: "只回應老師。" });
  for (let i = 0; i < 20 && !bodies.length; i++) await flush();
  assert.equal(bodies[0].path, "/v1/live/sessions");
  assert.equal(bodies[0].body.instructions, "只回應老師。");
});

/** The connection to Claude Code of the app, with the fake ACP agent behind it. */
async function appAgent(t: TestContext, newVersion: boolean) {
  const acp = new AcpAgent({ command: process.execPath, args: [path.join(__dirname, "fake-acp-agent.js")], cwd: tmpdir() });
  t.after(() => acp.close());
  const agent: AgentPort = loggedAgent(() => {}, acp, newVersion);
  await agent.start();
  return agent;
}

test("真的連線程式：新版把夥伴語言交給 Claude Code，所以 English 有旁白和結果；舊版照舊", async (t) => {
  const run = async (newVersion: boolean) => {
    const narrations: string[] = [];
    const agent = await appAgent(t, newVersion);
    const result = await agent.prompt("draw a picture (English)", { onStep: () => {}, onNarration: (n) => void narrations.push(n) }, "en");
    return { result, narrations };
  };
  const now = await run(true);
  assert.equal(now.result, "Done. The 長方形 is red.");
  assert.ok(now.narrations.length > 0);
  const old = await run(false);
  assert.notEqual(old.result, now.result);
});

// ---- Claude Code 還沒準備好 ----

test("Claude Code 還沒準備好也能通話：前台說還在準備，準備好再做", async () => {
  const t = await inCall(MESSY.blanksAndPieces, { ready: false });
  assert.equal(t.view.state, "in-call");
  await t.pass(6000);
  assert.deepEqual(t.call.said, [{ text: "我還在準備，請稍等一下。", delegation: "work-3400" }]);
  assert.deepEqual(t.agent.prompts, []);
  await t.agent.ready();
  assert.deepEqual(t.agent.prompts, ["夥伴，幫我打開水果簡報"]);
  await t.agent.reply("打開了。");
  assert.deepEqual(t.call.said.at(-1), { text: "結果：打開了。", delegation: "work-3400" });
});

test("Claude Code 不能啟動時，前台說沒有做成和原因，後面的派工也一樣", async () => {
  const t = await inCall([...MESSY.blanksAndPieces, ...said(8000, "把音量調小"), ...delegation(9000)], { ready: false });
  await t.pass(6000);
  await t.agent.failStart("Claude 還沒登入。");
  const failed = "沒有做成：Claude Code 連線失敗：Claude 還沒登入。";
  assert.deepEqual(t.call.said.slice(1), [{ text: failed, delegation: "work-3400" }]);
  await t.pass(6000);
  assert.deepEqual(t.call.said.at(-1), { text: failed, delegation: "work-9000" });
  assert.deepEqual(t.agent.prompts, []);
});

test("不在通話中時看得到準備中；準備好就回到待命", async () => {
  const agent = new FakeAgent();
  const f = makeCallFakes({ agent });
  void createBuddy(true, f.ports).start();
  await flush();
  assert.equal(f.view.state, "starting");
  await agent.ready();
  assert.equal(f.view.state, "idle");
});

// ---- 通話結束 ----

test("前一次通話的指令在新的通話中做完：新的前台說結果，但是不用舊的派工編號", async () => {
  const t = await inCall(MESSY.blanksAndPieces);
  await t.pass(5000);
  t.calls.plan = { connectMs: 1700 };
  t.buddy.click();
  t.buddy.click();
  t.agent.narrate("正在打開。"); // not connected yet
  await t.pass(1700);
  await t.agent.reply("水果簡報打開了。");
  assert.deepEqual(t.call.said, []);
  assert.deepEqual(t.calls.started[1].said, [{ text: "結果：水果簡報打開了。" }]);
});

test("每一種亂的通話：沒有派工就不做事，有派工也最多做一次", async () => {
  for (const [name, script] of Object.entries(MESSY))
    for (const seed of [1, 2, 3]) {
      const t = await inCall(inAnyOrder([...script, ...sound("teacher", 0, 400)], seed));
      await t.pass(9000);
      const work = script.filter(({ event }) => event.type === "delegation").length;
      assert.ok(t.buddy.history().length <= Math.min(work, 1), `${name} ${seed}`);
    }
});

// ---- 規則檔 ----

test("新版關著時，規則檔和以前一模一樣", (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = buddyFolderPaths(home);
  ensureBuddyFolder(folder, path.join(home, "none"));
  const file = path.join(folder.workspace, "CLAUDE.md");
  // The hash of the file before the 新版 (commit 3170581).
  assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), "a76b44ec5bc5273ba6da6fc96a9c2bd420dfcc382bdd9c711ec6096c6fe684b2");
  ensureWorkspace(folder.workspace, TEAM_WORKSPACE_RULES);
  assert.equal(readFileSync(file, "utf8"), TEAM_WORKSPACE_RULES);
});
