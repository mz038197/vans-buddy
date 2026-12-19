// The rehearsal of the real window (src/trial/app.ts) uses these in place of the sound, the microphone, Chrome, Claude
// Code and the AirPods of Vans. The checks first give what a real computer can give when a value is missing.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { AcpSessions } from "./acp-pair";
import type { Press } from "./earphone-presses";
import type { Desk } from "./flow";

const GOOD: Desk = { powerPointOpen: false, chromeOpen: true, playing: [], microphone: [], output: "耳機 (AirPods Pro)" };
const runNode = (script: string, env: NodeJS.ProcessEnv) => ({ command: process.execPath, args: [path.join(__dirname, script)], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ...env } });

export class FakeDesktop {
  /** A: ready. B: Chrome is closed, then ready two times. C: ready (the key of the 夥伴 is on), then one value missing at a time, then ready. */
  private readonly desks: Desk[] = [GOOD, { ...GOOD, chromeOpen: false }, GOOD, GOOD, GOOD, { ...GOOD, playing: null }, { ...GOOD, microphone: null }, { ...GOOD, output: "" }, GOOD];
  private readonly keys = [true, false];
  private readonly claudes = ["no-tools", "ok"];
  private earphone: ChildProcessWithoutNullStreams | null = null;

  desk = async (): Promise<Desk> => (this.desks.length > 1 ? this.desks.shift()! : this.desks[0]);
  buddyEarphoneKey = (): boolean => (this.keys.length > 1 ? this.keys.shift()! : this.keys[0]);

  newSessions(): AcpSessions {
    const mode = this.claudes.length > 1 ? this.claudes.shift()! : this.claudes[0];
    return new AcpSessions({ ...runNode("fake-acp.js", { TRIAL_FAKE: mode }), cwd: tmpdir(), claudeOptions: {} });
  }

  launchEarphone = (): ChildProcessWithoutNullStreams => {
    const { command, args, env } = runNode("fake-earphone.js", { FAKE_EARPHONE: "ok" });
    return (this.earphone = spawn(command, args, { env, stdio: "pipe", windowsHide: true }));
  };

  press(want: Press): void {
    this.earphone?.stdin.write(`${want}\n`);
  }
}
