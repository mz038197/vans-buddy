// 夥伴語言 (VC-69): the settings window option, the settings JSON and the 夥伴核心.
import { ipcMain } from "electron";
import type { BuddyLanguage } from "../core/text";
import type { SettingsStore } from "./settings";

/** The part of the 夥伴核心 that the 夥伴語言 reaches. */
interface LanguageTarget {
  languageChanged(language: BuddyLanguage): void;
}

/**
 * Give the saved 夥伴語言 to the 夥伴核心 and add the IPC for the settings window. A new 夥伴語言 applies to the next listening.
 * `changed` runs after the teacher changes it: the menus and the pages show the new text.
 */
export function wireLanguage(settings: SettingsStore, buddy: LanguageTarget, changed: (language: BuddyLanguage) => void): void {
  buddy.languageChanged(settings.load().language);
  ipcMain.handle("settings:language", () => settings.load().language);
  ipcMain.handle("settings:set-language", (_e, language: unknown) => {
    const saved = settings.setLanguage(language);
    buddy.languageChanged(saved);
    changed(saved);
    return saved;
  });
}
