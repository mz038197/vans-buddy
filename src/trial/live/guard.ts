// A small program of its own that ends the 通話 when the trial program is gone, for example after a crash.
// The router also does this, but only after 45 seconds. The key comes through the pipe and stays in memory.
// As a program: node guard.js <address>. Lines on stdin: {"key"}, {"arm": id}, {"disarm": id}. It works when stdin ends.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Guard } from "./call";
import { HttpLiveRouter } from "./router";

export class GuardProcess implements Guard {
  private readonly proc;
  constructor(base: string, key: string) {
    // detached: Windows must not end it together with this program.
    this.proc = spawn(process.execPath, [__filename, base], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "ignore", "ignore"], windowsHide: true, detached: true });
    this.proc.on("error", () => {});
    this.proc.stdin.on("error", () => {});
    this.proc.unref();
    this.write({ key });
  }
  private write(line: object): void {
    if (this.proc.stdin.writable) this.proc.stdin.write(`${JSON.stringify(line)}\n`);
  }
  arm = (callId: string) => this.write({ arm: callId });
  disarm = (callId: string) => this.write({ disarm: callId });
  end = () => void this.proc.stdin.end();
}

async function main(base: string): Promise<void> {
  let key = "";
  const calls = new Set<string>();
  for await (const line of createInterface({ input: process.stdin })) {
    const m = JSON.parse(line) as { key?: string; arm?: string; disarm?: string };
    if (m.key) key = m.key;
    if (m.arm) calls.add(m.arm);
    if (m.disarm) calls.delete(m.disarm);
  }
  const router = new HttpLiveRouter(() => key, base);
  await Promise.all(
    [...calls].map(async (id) => {
      for (let i = 1; i <= 8; i++) {
        try {
          return await router.close(id);
        } catch {
          await new Promise((r) => setTimeout(r, i * 1000));
        }
      }
    }),
  );
}

if (require.main === module) void main(process.argv[2]);
