import { execFile } from "node:child_process";
import type { OpenWindow } from "../core/ports";

const SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "Get-Process | Where-Object { $_.MainWindowTitle } | " +
  "Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress";

interface Row { Id: number; ProcessName: string; MainWindowTitle: string }

/**
 * Lists the top-level windows that are open now (one per process), for the STT vocabulary hint.
 * `ownPids` returns the 夥伴's own process ids, so the 夥伴 does not list itself.
 */
export function listOpenWindows(ownPids: () => number[]): Promise<OpenWindow[]> {
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return reject(err);
      const parsed = stdout.trim() ? (JSON.parse(stdout) as Row | Row[]) : [];
      const own = new Set(ownPids());
      resolve(
        (Array.isArray(parsed) ? parsed : [parsed])
          .filter((r) => !own.has(r.Id))
          .map((r) => ({ process: r.ProcessName, title: r.MainWindowTitle })),
      );
    });
  });
}
