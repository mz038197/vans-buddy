// The real DeskSystem: Electron shell, Chrome and PowerShell on Windows. No automated tests (see the spec).
import { shell } from "electron";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DeskSystem } from "./desk-actions";

const POWERSHELL_TIMEOUT_MS = 15_000;

function programFolders(): string[] {
  const env = process.env;
  return [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((d): d is string => !!d);
}

const KNOWN_EXES: Record<string, string> = {
  "chrome.exe": path.join("Google", "Chrome", "Application", "chrome.exe"),
};

export const windowsDeskSystem: DeskSystem = {
  openExternal: (url) => shell.openExternal(url),
  openPath: (file) => shell.openPath(file),
  launch: async (exe, args) => {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  },
  findExe: (name) => {
    const rel = KNOWN_EXES[name];
    if (!rel) return null;
    for (const dir of programFolders()) {
      const full = path.join(dir, rel);
      if (existsSync(full)) return full;
    }
    return null;
  },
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
