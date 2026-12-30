// The 夥伴資料夾 (ADR 0005): ~/.vansbuddy holds all data of the 夥伴. The place is fixed.
import { constants, copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ensureWorkspace } from "./workspace";

export interface BuddyFolder {
  /** ~/.vansbuddy: settings.json, api-key.bin and buddy.log. */
  root: string;
  /** ~/.vansbuddy/workspace: the 工作資料夾, the cwd of Claude Code. */
  workspace: string;
  /** ~/.vansbuddy/electron: the userData of Electron. */
  electron: string;
  /** ~/.vansbuddy/agent-desktop: the state of agent-desktop. Only agent-desktop makes it (see AgentDesktopOptions.home). */
  agentDesktop: string;
  /** ~/.vansbuddy/agent-browser: the settings of Agent Browser and the 專用 Chrome with its logins (ADR 0013). */
  agentBrowser: string;
}

/** The paths of the 夥伴資料夾 in the teacher's user home dir. It does not touch the disk. */
export function buddyFolderPaths(home: string): BuddyFolder {
  const root = path.join(home, ".vansbuddy");
  return { root, workspace: path.join(root, "workspace"), electron: path.join(root, "electron"), agentDesktop: path.join(root, "agent-desktop"), agentBrowser: path.join(root, "agent-browser") };
}

/**
 * Make the 夥伴資料夾 on the disk. It throws when a folder or CLAUDE.md cannot be made.
 * When the 夥伴資料夾 has no settings.json, it comes from oldUserData, Electron's default userData
 * (AppData\Roaming\vans-buddy). Nothing else moves, and the old folder stays.
 * The copy is best effort: it returns the copy error, if any, and does not throw it.
 */
export function ensureBuddyFolder(folder: BuddyFolder, oldUserData: string): Error | undefined {
  mkdirSync(folder.electron, { recursive: true });
  ensureWorkspace(folder.workspace);
  return carryOldSettings(oldUserData, folder.root);
}

// Only settings.json moves: api-key.bin is encrypted with the old Local State, and the new electron folder cannot read it.
function carryOldSettings(oldUserData: string, root: string): Error | undefined {
  try {
    copyFileSync(path.join(oldUserData, "settings.json"), path.join(root, "settings.json"), constants.COPYFILE_EXCL);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EEXIST: the 夥伴資料夾 has its own settings.json. ENOENT: there is no old settings.json.
    if (code === "EEXIST" || code === "ENOENT") return undefined;
    return err as Error;
  }
  return undefined;
}
