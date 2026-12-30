// The pages of the 夥伴 in its 專用 Chrome (ADR 0013), with a fake Agent Browser and a fake desktop. No Chrome.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BuddyPages, buddyPageTools, PAGE_REASON } from "../main/buddy-pages";

const PID = 77;
interface FakeTab { tabId: string; targetId: string; url: string; title: string }

/** `redirects`: where an address leads. */
function setup({ redirects = {}, cannotStart = false }: { redirects?: Record<string, string>; cannotStart?: boolean } = {}) {
  let tabs: FakeTab[] = [];
  let active = "";
  let launched = false;
  let next = 1;
  let front = "teacher";
  let focusFails = false;
  let minimized = false;
  let dialog = false;
  const log: string[] = [];
  const add = (url: string) => {
    const tab = { tabId: `t${next++}`, targetId: `T${Math.random()}`, url: redirects[url] ?? url, title: `標題 ${url}` };
    tabs.push(tab);
    active = tab.targetId;
    return tab;
  };
  const shown = () => tabs.find((tab) => tab.targetId === active)!;
  const browser = async (args: string[]): Promise<unknown> => {
    log.push(args.join(" "));
    const [cmd, sub, arg] = args as [string, string?, string?];
    if (cmd === "session") return { runtime: { browserLaunched: launched } };
    if (cannotStart) throw new Error("這台電腦找不到 Chrome，請先安裝。");
    if (!launched) {
      launched = true;
      add("about:blank");
    }
    if (cmd === "tab" && sub === "list") return { tabs: tabs.map((tab) => ({ ...tab, title: "舊的標題", active: tab.targetId === active })) };
    if (cmd === "tab" && sub === "new") return add(arg!);
    if (cmd === "tab" && sub === "close") return void (tabs = tabs.filter((tab) => tab.tabId !== arg));
    if (cmd === "dialog") return { hasDialog: dialog };
    if (cmd === "tab") {
      const tab = tabs.find((one) => one.targetId === sub || one.tabId === sub);
      if (!tab) throw new Error("no tab");
      if (dialog && tab.targetId === active) throw new Error("CDP command timed out: Page.enable");
      active = tab.targetId;
      return tab;
    }
    if (cmd === "get") return { url: shown().url, title: shown().title };
    return {};
  };
  const facts = async () => ({ pid: PID, titles: new Map(tabs.map((tab) => [tab.targetId, tab.title])) });
  const desktop = async (args: string[]): Promise<unknown> => {
    log.push(args.join(" "));
    if (args[0] === "list-windows") return [{ id: "teacher", pid: 11, is_focused: front === "teacher" }, ...(launched ? [{ id: "buddy", pid: PID, is_focused: front === "buddy", minimized }] : [])];
    if (args[0] === "restore") return void (minimized = false);
    if (args[0] === "focus-window" && focusFails) throw new Error("沒有變成前景視窗。");
    front = args[2]!;
    return {};
  };
  const pages = new BuddyPages(browser, facts, desktop);
  return {
    pages, log,
    front: () => front,
    urls: () => tabs.map((tab) => tab.url),
    shown,
    /** The page goes to another address by itself. */
    moves: (url: string, title: string) => Object.assign(shown(), { url, title }),
    /** Another window comes in front. */
    teacherWorks: () => void (front = "teacher"),
    /** The page asks something in a dialog. Then Agent Browser cannot switch to it. */
    asks: () => void (dialog = true),
    minimize: () => void (minimized = true),
    focusFails: (on: boolean) => void (focusFails = on),
    /** The background program of Agent Browser starts again: the tabs stay, but their numbers start at t1. */
    restarts: () => tabs.reverse().forEach((tab, i) => (tab.tabId = `t${i + 1}`)),
    opened: () => log.filter((line) => line.startsWith("tab new")).length,
  };
}

test("打開網頁：馬上在最前面，也關掉 Chrome 一開始的空白分頁", async () => {
  const w = setup();
  assert.match(await w.pages.open("https://a.example/"), /已打開並顯示 t2「標題 https:\/\/a\.example\/」/);
  assert.equal(w.front(), "buddy");
  assert.deepEqual(w.urls(), ["https://a.example/"]);
});

test("轉址又改標題的網頁：後面的兩個指令還是同一頁，馬上在最前面，沒有再開", async () => {
  const w = setup();
  await w.pages.open("https://a.example/go");
  w.moves("https://a.example/land?s=1", "新標題");
  for (let i = 0; i < 2; i++) {
    w.teacherWorks();
    assert.match(await w.pages.show(), /t2「新標題」/);
    assert.equal(w.front(), "buddy");
  }
  assert.equal(w.opened(), 1);
});

test("要的網頁已經開著：切過去，不再開一份；網址只差 www、http 或最後的斜線也算同一頁", async () => {
  const w = setup();
  await w.pages.open("https://a.example/x");
  await w.pages.open("https://b.example");
  for (const url of ["https://a.example/x", "http://www.a.example/x/"]) assert.match(await w.pages.open(url), /已經開著.*t2/);
  assert.equal(w.shown().url, "https://a.example/x");
  await w.pages.open("https://a.example/x?p=2");
  assert.equal(w.opened(), 3);
});

test("會轉址的網址再打開一次：還在轉過去的那一頁就切過去；那個分頁換了網址時先問，again 才再開", async () => {
  const w = setup({ redirects: { "https://a.example/go": "https://a.example/land" } });
  await w.pages.open("https://a.example/go");
  assert.match(await w.pages.open("https://a.example/go"), /已經開著/);
  w.moves("https://a.example/other", "別頁");
  await assert.rejects(w.pages.open("https://a.example/go"), /以前開過[^]*t2「別頁」[^]*show_page[^]*again/);
  assert.equal(w.opened(), 1);
  await w.pages.open("https://a.example/go", true);
  assert.equal(w.opened(), 2);
});

test("指定編號切換；背景程式重開、編號重算以後，舊的編號還是同一頁", async () => {
  const w = setup();
  await w.pages.open("https://a.example/");
  await w.pages.open("https://b.example/");
  w.restarts();
  await w.pages.show("t2");
  assert.equal(w.shown().url, "https://a.example/");
  await assert.rejects(w.pages.show("t9"), /沒有分頁 t9[^]*t1「標題 https:\/\/b\.example\/」[^]*t2「標題 https:\/\/a\.example\/」/);
});

test("清單有真正的標題和目前網頁；專用 Chrome 沒開時不會打開它", async () => {
  const w = setup();
  assert.equal(await w.pages.list(), PAGE_REASON.noPages);
  await assert.rejects(w.pages.show(), { message: PAGE_REASON.noPages });
  assert.equal(await w.pages.chromePid(), null);
  assert.ok(!w.log.includes("tab list"));
  await w.pages.open("https://a.example/");
  w.moves("https://a.example/", "真的標題");
  assert.equal(await w.pages.list(), "t2「真的標題」https://a.example/（目前網頁）");
  assert.equal(await w.pages.chromePid(), PID);
});

test("老師指定他自己開的分頁以後，目前網頁是那一頁；打開或指定夥伴分頁，或開新對話，就換回來", async () => {
  const w = setup();
  await w.pages.open("https://a.example/");
  for (const back of [() => w.pages.show("t2"), () => w.pages.open("https://a.example/"), async () => w.pages.newConversation()]) {
    w.pages.usesTeacherTab("成績");
    await assert.rejects(w.pages.show(), { message: PAGE_REASON.teacherPage("成績") });
    assert.match(await w.pages.list(), /老師自己開的分頁「成績」/);
    await back();
    await w.pages.show();
  }
});

test("拉不到最前面：說網頁開著，再顯示一次就好，不會再開；縮到最小時先還原", async () => {
  const w = setup();
  w.focusFails(true);
  await assert.rejects(w.pages.open("https://a.example/"), /網頁開著，但沒辦法拉到最前面.*show_page 試一次/);
  w.focusFails(false);
  w.minimize();
  await w.pages.show();
  assert.equal(w.front(), "buddy");
  assert.ok(w.log.some((line) => line.startsWith("restore")));
  assert.equal(w.opened(), 1);
});

test("會轉址的網頁拉不到最前面以後，再打開同一個網址也不會開第二份", async () => {
  const c = setup({ redirects: { "https://a.test/go": "https://a.test/land" } });
  c.focusFails(true);
  await assert.rejects(c.pages.open("https://a.test/go"), /網頁開著/);
  c.focusFails(false);
  await assert.rejects(c.pages.open("https://a.test/go"), /以前開過[^]*https:\/\/a\.test\/land/);
  assert.equal(c.opened(), 1);
});

test("目前網頁跳出視窗在問事情時，也能再顯示它，老師回答以後才接得下去", async () => {
  const c = setup();
  await c.pages.open("https://a.test/");
  c.asks();
  c.teacherWorks();
  assert.match(await c.pages.show(), /已顯示 t2「標題 https:\/\/a\.test\/」/);
  assert.equal(c.front(), "buddy");
});

test("專用 Chrome 打不開：說原因，不要改用別的方法", async () => {
  await assert.rejects(setup({ cannotStart: true }).pages.open("https://a.example/"), /專用 Chrome 打不開：.*找不到 Chrome.*不要用別的方法/);
});

test("網址打不開時說出來；再試一次時，不留下錯誤的分頁", async () => {
  const w = setup({ redirects: { "https://no.example/": "chrome-error://chromewebdata/" } });
  await assert.rejects(w.pages.open("https://no.example/"), { message: PAGE_REASON.notLoaded("https://no.example/") });
  await w.pages.open("https://a.example/");
  assert.deepEqual(w.urls(), ["https://a.example/"]);
});

test("組員停掉以後，不打開也不拉視窗", async () => {
  const w = setup();
  await assert.rejects(w.pages.open("https://a.example/", false, AbortSignal.abort()));
  assert.equal(w.opened(), 0);
  assert.equal(w.front(), "teacher");
});

test("HTML 檔：再打開時切過去；檔案改過才重新載入", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "pages-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = path.join(dir, "遊戲 #1.html");
  writeFileSync(file, "a");
  const w = setup();
  await w.pages.openFile(file);
  assert.match(w.urls()[0]!, /^file:\/\/\/.*%231\.html$/);
  await w.pages.openFile(file);
  assert.ok(!w.log.includes("reload"));
  utimesSync(file, new Date(), new Date(Date.now() + 60_000));
  await w.pages.openFile(file);
  assert.ok(w.log.includes("reload"));
  assert.equal(w.opened(), 1);
  await assert.rejects(w.pages.openFile(path.join(dir, "沒有.html")));
});

test("open_page 只接受 http 和 https", async () => {
  const w = setup();
  const open = buddyPageTools(w.pages).find((tool) => tool.name === "open_page")!;
  await assert.rejects(async () => open.run({ url: "file:///C:/a.html" }, { signal: new AbortController().signal }), /不是 http/);
  await open.run({ url: "https://a.example/" }, { signal: new AbortController().signal });
  assert.equal(w.opened(), 1);
});
