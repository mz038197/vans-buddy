// Starts a PowerShell helper and passes its input and output on. THROWAWAY code for VC-329.
// Windows ends the children of a Node program together with it. This relay is started detached, so it stays, and its
// helper can clean up after the driver is gone. PowerShell 5.1 itself cannot be detached: it ends without a console.
// Arguments: the seconds after the line "arm" when the input ends in any case, then the helper and its arguments.
import { spawn } from "node:child_process";

const [seconds, ...command] = process.argv.slice(2);
const helper = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ...command], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
process.stdin.pipe(helper.stdin);
// A driver that hangs keeps the input open. The helper must still get its time to clean up.
process.stdin.on("data", (d) => {
  if (!String(d).includes('"arm"')) return;
  setTimeout(() => helper.stdin.end(), Number(seconds) * 1000);
  // Stuck in a call: it can clean up nothing more, and it must not stay behind.
  setTimeout(() => helper.kill(), (Number(seconds) + 45) * 1000);
});
helper.stdin.on("error", () => {});
// When the driver is gone, nobody reads the answers.
process.stdout.on("error", () => {});
helper.stdout.on("data", (d) => process.stdout.write(d));
helper.on("close", (code) => process.exit(code ?? 1));
