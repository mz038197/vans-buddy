// Runs the trial from the launcher to the result, and checks every step. THROWAWAY code for VC-329.
//
//   node dist/trial/driver.js rehearse            an invisible window and fakes: A on each display, and B and C once
//   node dist/trial/driver.js rehearse-live       an invisible window and fakes: phase 2 and trial D
//   node dist/trial/driver.js real --vans-agreed  trial A on the real desktop: PowerPoint, mouse and keys. Vans must agree each time.
//
// Both use the same steps. Only 「real」 moves the mouse, makes pictures, and checks the foreground, the order of the
// windows and PowerPoint. It also accepts that the window gets the foreground without a click.
// 「real」 refuses to start when the last rehearsal had an error, or when a file of the trial changed after it.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { displayOf, mostlyOn, toDesktop, toPage, type Area, type Point } from "./geometry";
import { FAKE_KEY } from "./live/fake-router";
import type { Seed } from "./live/ports";
import type { TalkData } from "./live/scripts";
import type { LiveState } from "./live/money";
import { RIGHT } from "./page-turns";
import { trialFolder } from "./result";

const ROOT = path.join(__dirname, "..", "..");
const EXE = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");
const LAUNCHER = path.join(ROOT, "開始試用.vbs");
const PASSED = path.join(trialFolder(), "rehearsal", "passed.json");
/** From the open window to the end. The rest of the 3 minutes is for closing. */
const LIMIT_MS = 110_000;
/** For the window to open. With LIMIT_MS it stays below CLEAN_AFTER_SECONDS, so a slow good run is never cut. */
const OPEN_MS = 15_000;
/** When this program hangs, the cleanup starts by itself. It needs up to 40 seconds. */
const CLEAN_AFTER_SECONDS = 130;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The source and the built program. A change after the rehearsal makes the rehearsal worthless. */
function fingerprint(): string {
  const hash = createHash("sha256");
  const files = ["helpers", "renderer", "src", "dist"].flatMap((d) => readdirSync(path.join(ROOT, d), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)));
  for (const f of [LAUNCHER, path.join(ROOT, "package-lock.json"), ...files].sort()) hash.update(f).update(readFileSync(f));
  return hash.digest("hex");
}

interface Rehearsed { fingerprint: string; displays: Area[] }
/** Only after a good rehearsal of exactly this program on exactly these displays. */
export const mayRunReal = (passed: Partial<Rehearsed>, now: Rehearsed): boolean =>
  passed.fingerprint === now.fingerprint && JSON.stringify(passed.displays) === JSON.stringify(now.displays);

interface Look { displays: Area[]; trial: Area | null; client: Area | null; show: Area | null; trialAboveShow: boolean | null; covered: number; foreground: string }

/** helpers/trial-desk.ps1, behind a relay (desk-relay.ts) that lives on when this program is killed. So the cleanup always runs. */
class Desk {
  private readonly proc;
  private readonly waiting: ((line: string) => void)[] = [];
  private readonly ready: Promise<string>;

  constructor(real: boolean) {
    this.proc = spawn(process.execPath, [path.join(__dirname, "desk-relay.js"), String(CLEAN_AFTER_SECONDS), path.join(ROOT, "helpers", "trial-desk.ps1"), "-Exe", EXE, ...(real ? ["-Real"] : [])], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true, detached: true });
    this.ready = new Promise((r) => this.waiting.push(r));
    createInterface({ input: this.proc.stdout }).on("line", (line) => this.waiting.shift()?.(line));
    this.proc.on("close", () => this.waiting.splice(0).forEach((w) => w('{"error":"the desk helper ended"}')));
  }

  async ask<T>(command: object, seconds = 10): Promise<T> {
    await this.ready;
    const line = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("看桌面的程式沒有回答")), seconds * 1000);
      this.waiting.push((answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      this.proc.stdin.write(`${JSON.stringify(command)}\n`);
    });
    const answer = JSON.parse(line) as T & { error?: string };
    if (answer.error) throw new Error(answer.error);
    return answer;
  }
  look = () => this.ask<Look>({ do: "look" });
  end = () => void this.proc.stdin.end();
}

interface PageState { id: string; hand: string; strip: string; time: string; big: string; lines: string[]; buttons: { name: string; x: number; y: number }[]; middle: Point; scale: number; width: number; height: number }

/** The page of the trial window, through the DevTools port. Names and places come from the page, not from colours. */
class Page {
  private constructor(private readonly socket: WebSocket) {}
  private next = 0;

  static async open(port: number, until: number): Promise<Page> {
    for (;;) {
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
        const target = targets.find((t) => t.type === "page" && t.url.endsWith("/renderer/trial.html"));
        if (target) {
          const socket = new WebSocket(target.webSocketDebuggerUrl);
          await new Promise((done, fail) => {
            socket.onopen = done;
            socket.onerror = fail;
          });
          const page = new Page(socket);
          if (await page.run<boolean>("document.readyState === 'complete' && !!document.body.dataset.screen")) return page;
          page.close();
        }
      } catch {
        // Not open yet.
      }
      if (Date.now() > until) throw new Error("試用視窗沒有打開");
      await sleep(50);
    }
  }

  send<T>(method: string, params: object = {}): Promise<T> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("試用視窗關掉了"));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const end = (fn: () => void) => {
        clearTimeout(timer);
        this.socket.removeEventListener("message", onMessage);
        this.socket.removeEventListener("close", onClose);
        fn();
      };
      const timer = setTimeout(() => end(() => reject(new Error(`${method}: no answer`))), 5000);
      const onMessage = (e: MessageEvent) => {
        const m = JSON.parse(String(e.data)) as { id?: number; result: T; error?: { message: string } };
        if (m.id === id) end(() => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      };
      const onClose = () => end(() => reject(new Error("試用視窗關掉了")));
      this.socket.addEventListener("message", onMessage);
      this.socket.addEventListener("close", onClose);
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async run<T>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", { expression, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  state = () =>
    this.run<PageState>(`(() => {
      const text = (s) => document.querySelector(s).textContent;
      const middle = (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
      return { id: document.body.dataset.screen ?? "", hand: document.body.dataset.hand ?? "", strip: text("#hand"), time: text("#time"), big: text("#big"),
        lines: [...document.querySelectorAll("#lines p")].map((p) => p.textContent),
        buttons: [...document.querySelectorAll("#buttons button")].map((b) => ({ name: b.firstChild.textContent, ...middle(b) })),
        middle: middle(document.querySelector("#big")), scale: devicePixelRatio, width: innerWidth, height: innerHeight };
    })()`);

  close = () => this.socket.close();
}

class Wrong extends Error {}

class Run {
  readonly steps: { ok: boolean; what: string; detail: string }[] = [];
  readonly foregrounds: string[] = [];
  private readonly startedAt = Date.now();
  private deadline = Infinity;
  private shots = 0;
  private page!: Page;

  constructor(private readonly desk: Desk, private readonly port: number, private readonly rehearse: number, private readonly out: string) {}

  private check(ok: boolean, what: string, detail = ""): void {
    this.note(ok, what, detail);
    if (!ok) throw new Wrong(what);
  }

  /** A check that does not stop the run when it is wrong. */
  private note(ok: boolean, what: string, detail = ""): void {
    this.steps.push({ ok, what, detail });
    console.log(`${ok ? "對" : "錯"}  ${((Date.now() - this.startedAt) / 1000).toFixed(1).padStart(5)} 秒  ${what}${detail ? `（${detail}）` : ""}`);
  }

  private async look(): Promise<Look> {
    const look = await this.desk.look();
    if (this.foregrounds.at(-1) !== look.foreground) {
      this.foregrounds.push(look.foreground);
      if (!this.rehearse) console.log(`    ${((Date.now() - this.startedAt) / 1000).toFixed(1).padStart(5)} 秒  前景：${look.foreground}`);
    }
    return look;
  }

  private async shot(name: string): Promise<void> {
    if (this.rehearse) return; // Windows draws nothing for an invisible window. src/trial/screenshots.ts shows the screens.
    const file = path.join(this.out, `${String(++this.shots).padStart(2, "0")}-${name}`);
    try {
      await this.desk.ask({ do: "shot", path: file });
    } catch (err) {
      this.note(false, `截圖 ${name}`, (err as Error).message);
    }
  }

  /** Wait until one of the screens shows. Any other end is an error. */
  private async until(what: string, ids: string[], seconds: number): Promise<PageState> {
    const end = Math.min(Date.now() + seconds * 1000, this.deadline);
    for (;;) {
      const now = await this.page.state();
      if (ids.includes(now.id)) {
        this.check(true, what, now.big);
        return now;
      }
      if (Date.now() > end) this.check(false, what, `畫面停在 ${now.id}「${now.big}」`);
      if (!this.rehearse) await this.look();
      await sleep(60);
    }
  }

  /** The window must be whole on one display, and the page must have the scale of that display. */
  private async place(where: string, withShow = false): Promise<Look> {
    let look = await this.look();
    let now = await this.page.state();
    const good = () => !!look.trial && !!look.client && displayOf(look.trial, look.displays) >= 0 && Math.abs(look.client.width - now.width * now.scale) <= 2 && (!withShow || (!!look.show && displayOf(look.trial, look.displays) === mostlyOn(look.show, look.displays) && (!!this.rehearse || look.trialAboveShow === true)));
    // The window needs a moment after a move to another display.
    for (let i = 0; i < 12 && !good(); i++) {
      await sleep(100);
      [look, now] = [await this.look(), await this.page.state()];
    }
    const at = look.trial ? `第 ${displayOf(look.trial, look.displays) + 1} 個螢幕，${look.trial.x},${look.trial.y} ${look.trial.width}x${look.trial.height}，縮放 ${now.scale * 100}%` : "找不到視窗";
    this.check(good(), `${where}：${withShow ? "提示和投影片在同一個螢幕，而且" : ""}視窗整個在畫面裡`, withShow && look.show ? `${at}；投影片在第 ${mostlyOn(look.show, look.displays) + 1} 個螢幕` : at);
    if (withShow && !this.rehearse) this.check(look.trialAboveShow === true, `${where}：小視窗在投影片前面`);
    return look;
  }

  /** Click a point of the page. `expect`: the name of the button, or null for the whole window. */
  private async click(css: Point, expect: string | null): Promise<void> {
    const look = await this.look();
    const { scale } = await this.page.state();
    const at = toDesktop(css, look.client!, scale);
    // Go back from the desktop point to the page, and ask the page what is there.
    const back = toPage(at, look.client!, scale);
    const hit = await this.page.run<string | null>(`document.elementFromPoint(${back.x}, ${back.y})?.closest("button")?.firstChild.textContent ?? null`);
    this.check(hit === expect && displayOf({ ...at, width: 1, height: 1 }, look.displays) >= 0, expect ? `要點的位置就是「${expect}」` : "要點的位置在黃底視窗上", `${at.x},${at.y}`);
    if (!this.rehearse) return this.check((await this.desk.ask<{ ok: boolean }>({ do: "click", ...at })).ok, "滑鼠點在試用視窗上");
    for (const type of ["mousePressed", "mouseReleased"]) await this.page.send("Input.dispatchMouseEvent", { type, x: back.x, y: back.y, button: "left", clickCount: 1 });
  }

  /** Press one button, once, and wait for the next screen. */
  private async press(name: string, next: string[], seconds = 4): Promise<PageState> {
    const before = await this.page.state();
    const button = before.buttons.find((b) => b.name.startsWith(name));
    if (!button) this.check(false, `找到按鈕「${name}」`, before.buttons.map((b) => b.name).join("、"));
    // The page ignores clicks for 500 ms after a change of the screen.
    await sleep(700);
    await this.click(button!, button!.name);
    return this.until(`按了「${button!.name}」，畫面換了`, next, seconds);
  }

  /** The slide show is open. Click 「請用滑鼠點這裡」 when it shows, and wait for `next`. `ends`: the stage did not start. */
  private async slidesReady(next: string, seconds: number, ends: string[]): Promise<{ now: PageState; display: number }> {
    // The fake slide show always asks for the click. The real one asks only when the window did not get the foreground.
    let now = await this.until(`拿到前景（${next}），或黃底提示出現`, ["A-click-here", ...(this.rehearse ? [] : [next]), ...ends], seconds);
    if (ends.includes(now.id)) return { now, display: -1 };
    if (now.id === "A-click-here") {
      this.check(/點這裡/.test(now.big) && now.hand === "you", "黃底提示說要點哪裡", now.big);
      await this.place("黃底提示", true);
      await this.shot("A-click-here");
      await sleep(700);
      await this.click(now.middle, null);
      now = await this.until("點了黃底提示，就開始", [next], 6);
    } else this.note(true, "不用點，小視窗自己拿到前景");
    const look = await this.place("進行中", true);
    return { now, display: mostlyOn(look.show!, look.displays) };
  }

  private async closed(seconds: number): Promise<{ powerPoint: number; trial: number }> {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      const left = await this.desk.ask<{ powerPoint: number; trial: number }>({ do: "left" });
      if ((!left.trial && (this.rehearse || !left.powerPoint)) || Date.now() > end) return left;
      await sleep(200);
    }
  }

  async play(): Promise<void> {
    const results = path.join(trialFolder(), ...(this.rehearse ? ["rehearsal"] : []), "results");
    const old = new Set(readdirSync(results, { withFileTypes: true }).map((f) => f.name));
    spawn("wscript.exe", [LAUNCHER, ...(this.rehearse ? [`--rehearse=${this.rehearse}`] : [])], { env: { ...process.env, TRIAL_PORT: String(this.port) }, stdio: "ignore" });
    this.page = await Page.open(this.port, Date.now() + OPEN_MS);
    // A rehearsal of B and C takes longer, and it borrows nothing.
    this.deadline = Date.now() + (this.rehearse ? 125_000 : LIMIT_MS);
    await this.until("「正在打開」的畫面出現", ["opening"], 2);
    await this.place("正在打開");
    await this.shot("opening");
    await this.until("選單出現", ["menu"], 40);
    let menu = await this.place("選單");
    if (!this.rehearse) {
      this.check(menu.covered === 0, "選單整個看得到，沒有被別的視窗蓋住", `被蓋住的點：${menu.covered}/25`);
      // The menu works with clicks only. So the foreground is information, not a check.
      for (let i = 0; i < 20 && menu.foreground !== "trial"; i++) {
        await sleep(100);
        menu = await this.look();
      }
      const log = path.join(trialFolder(), "front.log");
      console.log(`      鍵盤在：${menu.foreground}。輔助程式：${(existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => Date.parse(l.split(" ")[0]) > this.startedAt).at(-1) : null) ?? "還沒有回答"}`);
    }
    await this.shot("menu");

    await this.press("A", ["A-intro"]);
    await this.shot("A-intro");
    await this.press("開始", ["A-checking", "A-countdown"]);
    await this.until("倒數出現", ["A-countdown"], 20);
    await this.shot("A-countdown");
    await this.until("說正在打開投影片", ["A-opening"], 10);

    const main = await this.slidesReady("A-running", 40, ["A-bad"]);
    let end = main.now;
    if (end.id === "A-running") {
      await sleep(this.rehearse ? 300 : 3000);
      await this.shot("A-running");
      await this.until("主螢幕的 20 次做完", ["A-changing", "A-closing", "A-good", "A-bad"], 50);
      const other = await this.slidesReady("A-other", 25, ["A-closing", "A-good", "A-bad"]);
      if (other.now.id === "A-other") {
        this.check(other.display !== main.display, "第二次的投影片在另一個螢幕", `第 ${other.display + 1} 個螢幕`);
        await sleep(this.rehearse ? 300 : 2500);
        await this.shot("A-other");
      }
      end = await this.until("A 結束", ["A-good", "A-bad"], 30);
    }
    const pages = end.id === "A-good";
    await this.shot(end.id);
    const file = readdirSync(results).find((f) => !old.has(f));
    const saved = file ? readFileSync(path.join(results, file), "utf8") : "";
    for (const line of saved.split("\n").filter((l) => l.startsWith("- "))) console.log(`      結果檔 ${line}`);
    for (const [, words] of Object.entries(RIGHT)) this.note(saved.includes(`- ${words}`), words);
    this.note(saved.includes("前景視窗被搶走 0 次"), "沒有別的視窗跳到前面");
    this.note(pages, "結果畫面說「成功」", end.lines[0]);
    await this.place("結果");

    if (this.rehearse === 1) await this.chromeAndEarphone(old);
    else await this.press("先休息", ["menu"]);
    await sleep(700);
    const quit = (await this.page.state()).buttons.find((b) => b.name === "關掉")!;
    await this.click(quit, "關掉");
    const left = await this.closed(15);
    this.check(left.trial === 0, "按了「關掉」，試用視窗和程式都關了");
    if (!this.rehearse) this.check(left.powerPoint === 0, "PowerPoint 關好了");
  }

  /** B and C from the first to the last screen, with the fakes of src/trial/fake-desktop.ts. */
  private async chromeAndEarphone(old: Set<string>): Promise<void> {
    const again = "做好了，再檢查一次";
    const steps: [string, string, number][] = [
      ["做下一項：B", "B-intro", 4],
      ["開始", "B-chrome-closed", 4],
      [again, "B-extension", 8], // Claude has no Chrome tools.
      [again, "B-countdown", 8],
      ["", "B-running", 8],
      ["", "B-good", 20],
      ["做下一項：C", "C-intro", 4],
      ["開始", "C-buddy-key", 4],
      [again, "C-playing", 4], // Windows gave no value for the sound.
      [again, "C-microphone", 4],
      [again, "C-output", 4],
      ["再檢查一次", "C-wear", 4],
      ["戴好了", "C-countdown", 8],
      ["", "C-press-single", 8],
      ["", "C-press-double", 40],
      ["", "C-good", 40],
      ["回到選單", "menu", 4],
    ];
    for (const [button, next, seconds] of steps) {
      if (button) await this.press(button, [next], seconds);
      else await this.until(`${next} 出現`, [next], seconds);
      if (!["C-press-single", "C-press-double", "menu"].includes(next)) await this.place(next);
    }
    const results = path.join(trialFolder(), "rehearsal", "results");
    for (const [item, words] of [["B", "做完的輪數：5/5"], ["C", "按一下：20/20 次正確"], ["C", "按兩下：20/20 次正確"]]) {
      const file = readdirSync(results).find((f) => !old.has(f) && f.startsWith(item));
      this.note(!!file && readFileSync(path.join(results, file), "utf8").includes(words), `${item} 的結果檔：${words}`);
    }
  }

  /** Open the window, and go to the list of phase 2. `seed`: where it starts, see live/ports.ts. */
  private async openLive(seed: string): Promise<void> {
    spawn("wscript.exe", [LAUNCHER, "--rehearse=1"], { env: { ...process.env, TRIAL_PORT: String(this.port), TRIAL_SEED: seed, VCR_API_KEY: "" }, stdio: "ignore" });
    this.page = await Page.open(this.port, Date.now() + OPEN_MS);
    this.deadline = Date.now() + 150_000;
    await this.until("選單出現", ["menu"], 40);
    // The second try of trial E goes on at once, without the list.
    await this.press("跟新夥伴通話", [seed === "E" ? "T-E-retest-intro" : "T-home"]);
    await this.place("清單");
  }

  /** Click and wait, one after the other. An empty name only waits. 「key」 pastes the made-up key first. */
  private async walk(steps: [string, string, number?][]): Promise<void> {
    for (const [button, next, seconds = 6] of steps) {
      if (button === "用這個 Key") {
        await this.page.send("Input.insertText", { text: FAKE_KEY });
        this.check((await this.page.run<string>(`document.querySelector("#secret").type + document.querySelector("#secret").value.length`)) === `password${FAKE_KEY.length}`, "Key 貼進格子，而且看不到");
      }
      if (button) await this.press(button, [next], seconds);
      else await this.until(`${next} 出現`, [next], seconds);
      const money = await this.page.run<string>(`document.querySelector("#money").textContent`);
      if (next !== "menu") this.check(/^已經用了 US\$\d/.test(money), `${next}：看得到已經花多少錢`, money);
    }
  }

  async playLive(seed: Seed): Promise<void> {
    await this.openLive(seed);
    if (seed === "JK")
      await this.walk([
        ["做下一項", "T-JK-intro"],
        ["開始", "T-key"],
        ["用這個 Key", "T-JK-running", 15],
        ["", "T-JK-good", 45],
        ["做下一項", "T-E-intro"],
        ["開始", "T-E-ready-1", 10],
        ["開始", "T-E-mic"],
        ["", "T-E-say", 25],
        ["", "T-E-wait", 10],
        ["", "T-E-say", 12],
        ["", "T-E-wait", 10],
        ["停止", "T-home", 10],
      ]);
    else if (seed === "E")
      await this.walk([
        ["開始", "T-key"],
        ["用這個 Key", "T-E-retest-again", 15],
        ["開始", "T-E-mic"],
        ["", "T-E-say", 25],
        ["", "T-E-again", 12],
        ["", "T-E-wait", 10],
        ...Array.from({ length: 4 }, (): [string, string, number][] => [["", "T-E-say", 15], ["", "T-E-wait", 12]]).flat(),
        ["", "T-E-retest-second", 20],
        ["開始", "T-E-mic"],
        ["", "T-E-say", 25],
        ["", "T-E-wait", 10],
        ["", "T-E-say", 15],
        ["停止", "T-home", 10],
      ]);
    else
      await this.walk([
        ["做下一項", "D-intro"],
        ["現在錄講課", "D-mic"],
        ["麥克風 (範例音效卡)", "D-ready", 10],
        ["開始錄", "D-recording"],
        ["", "D-cues", 15],
        ["開始", "D-cue-good", 10],
        ...Array.from({ length: 9 }, (): [string, string, number] => ["下一句", "D-cue-good", 10]),
        ["好了，合在一起", "D-listen", 30],
        ["開始聽", "D-playing"],
        ["", "D-decide", 10],
        ["只有我的聲音", "T-D-good"],
        ["做下一項", "T-H-intro"],
        ["開始", "T-key"],
        ["用這個 Key", "T-H-running", 15],
      ]);
    if (seed === "D") {
      await sleep(8000);
      await this.walk([["停止", "T-home", 10]]);
    }
    const folder = path.join(trialFolder(), "rehearsal", "live");
    const saved = readFileSync(path.join(folder, "state.json"), "utf8");
    const state = JSON.parse(saved) as LiveState;
    this.note(state.openCalls.length === 0, "停止以後，沒有通話還開著");
    if (seed === "E") {
      const missing = (id: string) => (state.items.E!.parts[id].data as TalkData).lines.filter((l) => l.missed).length;
      this.note(missing("1") === 0 && missing("2") === 19, "補念的 5 句和念好的第 1 句都存好了", `還沒念 ${missing("1")} 句和 ${missing("2")} 句`);
    } else this.note(state.items[seed]?.pass === true, `${seed === "D" ? "錄音" : "接通、掛斷、聽寫"}的結果存好了`);
    const spent = (state.items[seed === "D" ? "H" : "E"]?.minutes ?? 0) - (state.retest?.from ?? 0);
    this.note(spent > 0 && spent < (seed === "E" ? 2.5 : 1), "停止的那一次，只算用掉的分鐘", `${spent.toFixed(2)} 分鐘`);
    this.note(!saved.includes(FAKE_KEY), "檔案裡沒有 Key");
    await this.press("回到選單", ["menu"]);
    await sleep(700);
    await this.click((await this.page.state()).buttons.find((b) => b.name === "關掉")!, "關掉");
    this.check((await this.closed(15)).trial === 0, "按了「關掉」，試用視窗和程式都關了");
  }

  /** Press 「停止」 when there is one, and close what is left. */
  async clean(): Promise<void> {
    try {
      const now = await this.page.state();
      const stop = now.buttons.find((b) => b.name === "停止");
      if (stop) {
        await this.click(stop, "停止");
        await this.until("按了「停止」", ["A-bad", "menu", "T-home"], 8);
      }
    } catch {
      // The window is gone or does not answer. The desk closes the rest.
    }
    // In a rehearsal the window is invisible, so nobody can close it.
    if (this.rehearse) await this.page?.send("Page.close").catch(() => {});
    else await this.desk.ask({ do: "clean" }, 40);
    const left = await this.closed(this.rehearse ? 15 : 5);
    this.note(left.trial === 0 && (!!this.rehearse || left.powerPoint === 0), "畫面還給 Vans：沒有留下視窗", `試用程式 ${left.trial}，PowerPoint ${this.rehearse ? "沒有用到" : left.powerPoint}`);
  }
}

async function once(rehearse: number, seed?: Seed): Promise<boolean> {
  const out = path.join(trialFolder(), "screens-real", new Date().toISOString().replace(/[:.]/g, "-"));
  if (!rehearse) mkdirSync(out, { recursive: true });
  mkdirSync(path.join(trialFolder(), ...(rehearse ? ["rehearsal"] : []), "results"), { recursive: true });
  const desk = new Desk(!rehearse);
  const run = new Run(desk, 9300 + Math.floor(Math.random() * 600), rehearse, out);
  try {
    const left = await desk.ask<{ powerPoint: number; trial: number }>({ do: "left" });
    if (left.trial) throw new Error("試用程式還開著，所以沒有開始");
    if (!rehearse && left.powerPoint) throw new Error("PowerPoint 開著，所以沒有開始");
    await desk.ask({ do: "arm" });
    try {
      await (seed ? run.playLive(seed) : run.play());
    } catch (err) {
      if (!(err instanceof Wrong)) {
        run.steps.push({ ok: false, what: (err as Error).message, detail: "" });
        console.log(`錯  ${(err as Error).message}`);
      }
    }
    await run.clean();
  } catch (err) {
    console.log(`錯  ${(err as Error).message}`);
    return false;
  } finally {
    desk.end();
  }
  const bad = run.steps.filter((s) => !s.ok);
  console.log(`${bad.length ? "錯" : "對"}：${run.steps.length - bad.length}/${run.steps.length} 步正確${rehearse ? "" : `。截圖：${out}`}`);
  if (!rehearse) writeFileSync(path.join(out, "steps.json"), JSON.stringify({ steps: run.steps, foregrounds: run.foregrounds }, null, 1));
  return !bad.length;
}

async function main(): Promise<number> {
  const [mode, agreed] = process.argv.slice(2);
  if (mode === "rehearse") {
    rmSync(PASSED, { force: true });
    const desk = new Desk(false);
    const { displays } = await desk.look();
    desk.end();
    const before = fingerprint();
    let ok = true;
    for (let n = 1; n <= displays.length; n++) {
      console.log(`\n== 排練：假的投影片在第 ${n} 個螢幕（${displays[n - 1].width}x${displays[n - 1].height}）`);
      ok = (await once(n)) && ok;
    }
    if (fingerprint() !== before) {
      console.log("錯：排練時程式改過或重新建置過。再排練一次。");
      ok = false;
    }
    if (ok) writeFileSync(PASSED, JSON.stringify({ fingerprint: before, displays }));
    console.log(ok ? "\n對：排練全部正確，可以進行正式測試" : "\n錯：排練有錯，不可以進行正式測試");
    return ok ? 0 : 1;
  }
  if (mode === "rehearse-live") {
    let ok = true;
    for (const seed of (["JK", "E", "D"] as const).filter((s) => !agreed || s === agreed)) {
      console.log(`\n== 排練：${{ JK: "通話", E: "補念和第二次，有喇叭回音", D: "錄講課" }[seed]}`);
      ok = (await once(1, seed)) && ok;
    }
    console.log(ok ? "\n對：排練全部正確" : "\n錯：排練有錯");
    return ok ? 0 : 1;
  }
  if (mode === "real" && agreed === "--vans-agreed") {
    let passed: Partial<Rehearsed> = {};
    try {
      passed = JSON.parse(readFileSync(PASSED, "utf8"));
    } catch {
      // No rehearsal passed.
    }
    const desk = new Desk(false);
    const { displays } = await desk.look();
    desk.end();
    if (!mayRunReal(passed, { fingerprint: fingerprint(), displays })) {
      console.log("錯：排練沒有通過，或程式、螢幕在排練後改過。先跑 rehearse。沒有動畫面。");
      return 2;
    }
    return (await once(0)) ? 0 : 1;
  }
  console.log("用法：node dist/trial/driver.js rehearse、rehearse-live，或 real --vans-agreed（Vans 每一次都要先同意）");
  return 2;
}

if (require.main === module) void main().then((code) => process.exit(code));
