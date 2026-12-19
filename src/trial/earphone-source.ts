// The source of the AirPods presses for trial C: the helper of the 夥伴 (src/main/earphone-key.ts), with a check that it
// really works. The helper says READY when Windows can send it a press. The 夥伴 does not wait for that word. Trial C must
// wait: a press that comes earlier is lost, and then the result would blame the earphone.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { EarphoneKeySource } from "../main/earphone-key";
import type { Press } from "./earphone-presses";
import type { EarphoneSource } from "./flow";

export const launchEarphone = (script: string) => (): ChildProcessWithoutNullStreams =>
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { stdio: "pipe", windowsHide: true });

export function startEarphone(launch: () => ChildProcessWithoutNullStreams, on: { pressed(p: Press): void; lost(): void }): EarphoneSource {
  let errors = "";
  let settle: (problem: string | null) => void = () => {};
  const ready = new Promise<string | null>((resolve) => (settle = resolve));
  const source = new EarphoneKeySource(
    () => {
      const proc = launch();
      proc.stderr.on("data", (d) => (errors += d));
      createInterface({ input: proc.stdout }).on("line", (line) => line.trim() === "READY" && settle(null));
      return proc;
    },
    {
      pressed: () => on.pressed("single"),
      doublePressed: () => on.pressed("double"),
      exited: () => {
        settle("接收耳機按鍵的程式打不開");
        on.lost();
      },
    },
  );
  source.start();
  return {
    ready,
    stop: () => source.stop(),
    // AirPods send a press only while sound goes to them. The helper plays silence for that.
    notes: () => [
      ...(/silence failed/.test(errors) ? ["電腦沒有辦法播放無聲的聲音，所以 AirPods 可能不會送出按鍵"] : []),
      ...(errors.trim() ? [`接收程式的錯誤訊息：${errors.replace(/\s+/g, " ").trim().slice(0, 200)}`] : []),
    ],
  };
}
