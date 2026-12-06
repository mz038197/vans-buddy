// 權限開關 (#9): the settings window switches, and the Claude Code permission file.
import { ipcMain } from "electron";
import { permissionSwitches, type PermissionSwitch, type PermissionSwitches } from "../core/permissions";
import { buddyText } from "../core/text";
import { writeAskRules } from "./permission-settings";
import type { SettingsStore } from "./settings";

/** The part of the 夥伴核心 that the switches reach. */
interface PermissionTarget {
  permissionsChanged(switches: Partial<PermissionSwitches>): void;
}

/**
 * Give the saved switches to the 夥伴核心 and add the IPC for the settings window.
 * The 夥伴核心 writes the rules before the next 指令 (`askRulesFile`).
 */
export function wirePermissions(settings: SettingsStore, buddy: PermissionTarget): void {
  buddy.permissionsChanged(settings.load().permissions);
  const view = () => {
    const saved = settings.load().permissions;
    // The names in the 夥伴語言 of now.
    return permissionSwitches(buddyText(settings.load().language)).map((s) => ({ name: s.name, label: s.label, on: saved[s.name] }));
  };
  ipcMain.handle("settings:permissions", view);
  ipcMain.handle("settings:set-permission", (_e, name: unknown, on: unknown) => {
    const saved = settings.setPermission(String(name) as PermissionSwitch, on === true);
    buddy.permissionsChanged(saved);
    return view();
  });
}

/** The `permissions` port of the 夥伴核心. */
export const askRulesFile = (workDir: string) => ({ apply: (rules: string[]) => writeAskRules(workDir, rules) });
