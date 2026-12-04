// A long-lived helper process (a PowerShell + C# script in helpers/) that talks with the 夥伴 in lines.
// The 喚醒鍵來源 and the 耳機鍵來源 both use it. It starts and stops the process, reads its stdout lines,
// writes lines to its stdin, and reports an exit that stop() did not cause.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

/** The part of a child process that a helper uses. */
export interface HelperProcess {
  stdin: Writable;
  stdout: Readable;
  kill(): boolean;
  on(event: "exit", fn: (code: number | null) => void): unknown;
  on(event: "error", fn: (err: Error) => void): unknown;
}

export interface HelperEvents {
  /** One stdout line of the running process, trimmed. */
  line(line: string): void;
  /**
   * The process stopped without stop(). When the process cannot start (for example powershell.exe is
   * missing), code is null and error tells why.
   */
  exited(code: number | null, error?: Error): void;
}

export class Helper {
  private proc: HelperProcess | null = null;
  /** A process that stop() killed and that has not exited yet. */
  private stopping: HelperProcess | null = null;
  /** start() came while a stopped process still ran: start a new one when it exits. */
  private startAfterStop = false;

  constructor(private readonly launch: () => HelperProcess, private readonly events: HelperEvents) {}

  /**
   * Start the process. Does nothing while a process already runs. While a stopped process has not
   * exited yet, the new process starts when it exits, so two processes never run at the same time.
   */
  start(): void {
    if (this.proc) return;
    if (this.stopping) {
      this.startAfterStop = true;
      return;
    }
    const proc = this.launch();
    this.proc = proc;
    let gone = false;
    const ended = (code: number | null, error?: Error) => {
      if (gone) return;
      gone = true;
      if (this.stopping === proc) {
        this.stopping = null;
        if (this.startAfterStop) {
          this.startAfterStop = false;
          this.start();
        }
        return;
      }
      if (this.proc !== proc) return;
      this.proc = null;
      this.events.exited(code, error);
    };
    proc.on("exit", (code) => ended(code));
    // Without a listener, an "error" event (the process cannot start) crashes the main process.
    proc.on("error", (err) => ended(null, err));
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (this.proc === proc) this.events.line(line.trim());
    });
  }

  /** Stop the process. This is not an unexpected exit, so it does not call exited(). */
  stop(): void {
    this.startAfterStop = false;
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    this.stopping = proc;
    proc.kill();
  }

  /** Write one line to the running process. Does nothing when no process runs. */
  send(line: string): void {
    this.proc?.stdin.write(line + "\n");
  }
}

/** Start the real helper script with Windows PowerShell. */
export function launchHelper(script: string): () => HelperProcess {
  return () =>
    spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
}
