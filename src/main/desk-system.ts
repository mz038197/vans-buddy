// The real DeskSystem: Electron shell and PowerShell on Windows. No automated tests (see the spec).
import { shell } from "electron";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DeskSystem } from "./desk-actions";

const POWERSHELL_TIMEOUT_MS = 15_000;

function programFolders(): string[] {
  const env = process.env;
  return [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((d): d is string => !!d);
}

/** The Chrome of this computer, or null when it is not installed. */
export function findChrome(): string | null {
  return programFolders().map((dir) => path.join(dir, "Google", "Chrome", "Application", "chrome.exe")).find((file) => existsSync(file)) ?? null;
}

export const windowsDeskSystem: DeskSystem = {
  openPath: (file) => shell.openPath(file),
  powershell: (script) =>
    new Promise((resolve, reject) => {
      // -EncodedCommand (UTF-16LE base64) keeps Chinese text and quotes intact.
      const encoded = Buffer.from(script, "utf16le").toString("base64");
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
        { encoding: "utf8", timeout: POWERSHELL_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout, stderr) => (err ? reject(new Error(`Windows 搜尋失敗：${stderr.trim() || err.message}`)) : resolve(stdout)),
      );
    }),
  homeDir: os.homedir(),
};
