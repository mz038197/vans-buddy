// The 夥伴資料夾 (ADR 0005): ~/.vansbuddy holds all data of the 夥伴. The place is fixed.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ensureWorkspace } from "./workspace";

export interface BuddyFolderInput {
  /** The teacher's user home dir. */
  home: string;
  /** The old data location: Electron's default userData (AppData\Roaming\vans-buddy). It can be missing. */
  oldUserData: string;
}

export interface BuddyFolder {
  /** ~/.vansbuddy: settings.json, api-key.bin and buddy.log. */
  root: string;
  /** ~/.vansbuddy/workspace: the 工作資料夾, the cwd of Claude Code. */
  workspace: string;
  /** ~/.vansbuddy/electron: the userData of Electron. */
  electron: string;
}

/**
 * Make the 夥伴資料夾 and return its paths. The teacher's 技能 in workspace/.claude/skills stay as they are.
 * When the 夥伴資料夾 has no settings.json, it comes from the old data location. Nothing else moves, and the old folder stays.
 */
export function ensureBuddyFolder({ home, oldUserData }: BuddyFolderInput): BuddyFolder {
  const root = path.join(home, ".vansbuddy");
  const workspace = path.join(root, "workspace");
  const electron = path.join(root, "electron");
  mkdirSync(electron, { recursive: true });
  ensureWorkspace(workspace);
  mkdirSync(path.join(workspace, ".claude", "skills"), { recursive: true });
  carryOldSettings(oldUserData, root);
  return { root, workspace, electron };
}

// Only settings.json moves: api-key.bin is encrypted with the old Local State, and the new electron folder cannot read it.
function carryOldSettings(oldUserData: string, root: string): void {
  const from = path.join(oldUserData, "settings.json");
  const to = path.join(root, "settings.json");
  if (existsSync(to) || !existsSync(from)) return;
  copyFileSync(from, to);
}
