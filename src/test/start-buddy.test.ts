// The real scripts/start-buddy.vbs, in a folder of its own with a stand-in for `npm start`. No window opens.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const SCRIPT = path.join(__dirname, "..", "..", "scripts", "start-buddy.vbs");

// Each start leaves a background program that keeps the output of the start open, as Agent Browser does.
const START = `
const fs = require("node:fs");
const left = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "inherit", windowsHide: true });
left.unref();
console.log("started");
fs.appendFileSync("left.txt", left.pid + "\\n");
const wait = setInterval(() => fs.existsSync("end") && clearInterval(wait), 50);
`;

function lab(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "start buddy-"));
  const file = (name: string) => path.join(dir, name);
  mkdirSync(file("scripts"));
  copyFileSync(SCRIPT, file("scripts/start-buddy.vbs"));
  writeFileSync(file("start.js"), START);
  writeFileSync(file("package.json"), JSON.stringify({ name: "lab", scripts: { start: "node start.js" } }));
  const left = () => (existsSync(file("left.txt")) ? readFileSync(file("left.txt"), "utf8").trim().split("\n").map(Number) : []);
  /** The cmd of a start has the path of its log in its command line. */
  const cmdRuns = () => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_Process -Filter \"Name = 'cmd.exe'\").CommandLine"], { windowsHide: true, encoding: "utf8" }).includes(path.basename(dir));
  const end = async () => {
    writeFileSync(file("end"), "");
    await until(() => !cmdRuns());
    rmSync(file("end"));
  };
  t.after(async () => {
    await end();
    for (const pid of left()) process.kill(pid);
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return {
    file,
    starts: () => left().length,
    shortcut: () => void execFileSync("cscript.exe", ["//nologo", file("scripts/start-buddy.vbs")], { windowsHide: true }),
    /** End the running start and wait until its cmd is gone. */
    end,
  };
}

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await sleep(50);
  assert.ok(done(), "it did not happen in 10 seconds");
}

test("the shortcut starts the 夥伴 each time, also when a program from an earlier start still holds the log", async (t) => {
  const { file, starts, shortcut, end } = lab(t);
  for (const [count, log] of [[1, "start-buddy.log"], [2, "start-buddy-2.log"], [3, "start-buddy-3.log"]] as const) {
    shortcut();
    await until(() => starts() === count);
    assert.match(readFileSync(file(log), "utf8"), /started/);
    await end();
  }
});

test("the shortcut does nothing while the 夥伴 starts or runs", async (t) => {
  const { starts, shortcut } = lab(t);
  shortcut();
  await until(() => starts() === 1);
  shortcut();
  await sleep(2500);
  assert.equal(starts(), 1);
});
