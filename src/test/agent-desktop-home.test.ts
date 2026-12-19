// VC-303: the real agent-desktop program, in a temp user home.
// Codex's sandbox gives its own Windows group read access to most folders directly under the user home.
// agent-desktop then refuses its default state folder.
// HOME and USERPROFILE point at the temp home, so no test here can touch the real ~/.agent-desktop.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AgentDesktop, findAgentDesktop } from "../main/agent-desktop";
import { buddyFolderPaths } from "../main/buddy-folder";

/** Give another group read access, inherited by new children, as Codex does. BUILTIN\Users stands in for its group. */
function grantLikeCodex(dir: string): void {
  execFileSync("icacls", [dir, "/grant", "*S-1-5-32-545:(OI)(CI)RX"]);
}

/** A temp user home where Codex already changed .agent-desktop and .vansbuddy. */
function homeAfterCodex(t: TestContext): string {
  const home = mkdtempSync(path.join(tmpdir(), "home-test-"));
  const old = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  for (const name of [".agent-desktop", ".vansbuddy"]) {
    mkdirSync(path.join(home, name));
    grantLikeCodex(path.join(home, name));
  }
  return home;
}

test("Codex 開放了使用者目錄下的資料夾：agent-desktop 還是準備好，Codex 之後再開放一次也一樣", async (t) => {
  const folder = buddyFolderPaths(homeAfterCodex(t));
  const exe = findAgentDesktop();
  assert.ok(exe, "agent-desktop is not installed");
  const desktop = new AgentDesktop({ exe, home: folder.agentDesktop, overlay: () => false });

  await desktop.prepare();
  assert.equal(desktop.mcpServers().length, 1);
  await desktop.close();

  grantLikeCodex(folder.root);
  await desktop.prepare();
  await desktop.close();
});
