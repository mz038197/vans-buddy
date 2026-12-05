// 呼叫詞 and 結尾口令 (VC-63): the settings window fields, the settings JSON and the 夥伴核心.
import { ipcMain } from "electron";
import type { HeardWords } from "../core/heard";
import type { HeardWordsFields, SettingsStore } from "./settings";

/** The part of the 夥伴核心 that the words reach. */
interface HeardWordsTarget {
  heardWordsChanged(words: HeardWords): void;
}

/** Give the saved words to the 夥伴核心 and add the IPC for the settings window. New words apply to the next listening. */
export function wireHeardWords(settings: SettingsStore, buddy: HeardWordsTarget): void {
  buddy.heardWordsChanged(settings.load().heardWords);
  ipcMain.handle("settings:heard-words", () => settings.load().heardWords);
  ipcMain.handle("settings:set-heard-words", (_e, fields: HeardWordsFields) => {
    const result = settings.setHeardWords(fields ?? { callWords: "", send: "", newLine: "", clear: "" });
    if (result.ok) buddy.heardWordsChanged(result.words);
    return result;
  });
}
