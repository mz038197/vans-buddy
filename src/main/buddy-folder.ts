// The 夥伴資料夾 (ADR 0005): ~/.vansbuddy holds all data of the 夥伴. The place is fixed.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { ensureWorkspace } from "./workspace";

export interface BuddyFolderInput {
  /** The teacher's user home dir. */
  home: string;
}

export interface BuddyFolder {
  /** ~/.vansbuddy: settings.json, api-key.bin and buddy.log. */
  root: string;
  /** ~/.vansbuddy/workspace: the 工作資料夾, the cwd of Claude Code. */
  workspace: string;
  /** ~/.vansbuddy/electron: the userData of Electron. */
  electron: string;
}

/** Make the 夥伴資料夾 and return its paths. The teacher's 技能 in workspace/.claude/skills stay as they are. */
export function ensureBuddyFolder({ home }: BuddyFolderInput): BuddyFolder {
  const root = path.join(home, ".vansbuddy");
  const workspace = path.join(root, "workspace");
  const electron = path.join(root, "electron");
  mkdirSync(electron, { recursive: true });
  ensureWorkspace(workspace);
  mkdirSync(path.join(workspace, ".claude", "skills"), { recursive: true });
  return { root, workspace, electron };
}
