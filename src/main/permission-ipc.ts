// 權限開關 (#9): the switches in the settings window.
import { ipcMain } from "electron";
import { PERMISSION_SWITCHES, type PermissionSwitch, type PermissionSwitches } from "../core/permissions";
import type { SettingsStore } from "./settings";

/** The part of the 夥伴核心 that the switches reach. */
interface PermissionTarget {
  permissionsChanged(switches: Partial<PermissionSwitches>): void;
}

/** Give the saved switches to the 夥伴核心 and add the IPC for the settings window. */
export function wirePermissions(settings: SettingsStore, buddy: PermissionTarget): void {
  buddy.permissionsChanged(settings.load().permissions);
  const view = () => {
    const saved = settings.load().permissions;
    return PERMISSION_SWITCHES.map((s) => ({ name: s.name, label: s.label, on: saved[s.name] }));
  };
  ipcMain.handle("settings:permissions", view);
  ipcMain.handle("settings:set-permission", (_e, name: unknown, on: unknown) => {
    const saved = settings.setPermission(String(name) as PermissionSwitch, on === true);
    buddy.permissionsChanged(saved);
    return view();
  });
}
