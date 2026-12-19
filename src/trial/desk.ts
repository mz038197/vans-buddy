// Read-only checks of the computer before a trial starts. The reading is in helpers/trial-checks.ps1.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Desk } from "./flow";

const KNOWN: [RegExp, string][] = [
  [/chrome/i, "Chrome（例如 YouTube）"],
  [/msedge/i, "Edge（例如 YouTube）"],
  [/spotify/i, "Spotify"],
  [/teams/i, "Teams"],
  [/zoom/i, "Zoom"],
  [/electron|vans-buddy/i, "夥伴"],
];

/** A name that Vans knows, from an app id such as `SpotifyAB.SpotifyMusic_x!Spotify` or `C:#Program Files#...#chrome.exe`. */
export function appName(id: string): string {
  const known = KNOWN.find(([re]) => re.test(id));
  if (known) return known[1];
  return id.split(/[#\\/!]/).at(-1)!.replace(/\.exe$/i, "") || "某個程式";
}

export function parseDesk(json: string): Desk {
  const d = JSON.parse(json) as Partial<Desk>;
  // A check that failed gives null. That is not the same as "nothing plays".
  const names = (ids: string[] | null | undefined) => (Array.isArray(ids) ? [...new Set(ids.map(appName))] : null);
  return { powerPointOpen: d.powerPointOpen === true, chromeOpen: d.chromeOpen !== false, output: d.output ?? "", playing: names(d.playing), microphone: names(d.microphone) };
}

/**
 * Never fails. No answer means: not known. Then trial C asks Vans. Trials A and B go on, because their next step checks
 * PowerPoint and Chrome again. `extra`: ["-Broken"] in a test.
 */
export const readDesk = (script: string, extra: string[] = []): Promise<Desk> =>
  new Promise((resolve) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...extra], { encoding: "utf8", windowsHide: true, timeout: 10_000 }, (err, stdout) => {
      try {
        resolve(parseDesk(stdout));
      } catch {
        if (err) console.error(err.message);
        resolve(parseDesk("{}"));
      }
    }),
  );

/** The 「用耳機鍵喚醒夥伴」 setting in the 夥伴資料夾. It only reads. No file: the 夥伴 has it off. */
export function readBuddyEarphoneKey(buddyRoot: string): boolean {
  try {
    return JSON.parse(readFileSync(path.join(buddyRoot, "settings.json"), "utf8")).earphoneKey === true;
  } catch {
    return false;
  }
}
