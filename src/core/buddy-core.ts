import { Buddy } from "./buddy";
import { CallBuddy } from "./call-buddy";
import type { Recording } from "./dictation";
import type { HeardWords } from "./heard";
import type { CommandRecord } from "./history";
import type { BuddyLanguage } from "./language";
import type { PermissionAsk, PermissionSwitches } from "./permissions";
import type { CallBuddyPorts } from "./ports";
import type { OutputOptions } from "./presentation";
import type { TeacherAnswer, TeacherQuestion } from "./teacher-question";
import type { ToolGate } from "./tool-gate";

/** The interface of a 夥伴核心. The old one (Buddy) and the 新版 (CallBuddy) both have it, so the shell does not know which one runs. */
export interface BuddyCore {
  start(): Promise<void>;
  /** The teacher clicked the 夥伴圖案 (or pressed the 耳機鍵 once). */
  click(): void;
  /** The teacher pressed the 耳機鍵 two times: 聽寫. Only the 新版 has it; in the old core a double press does nothing. */
  dictate?(): void;
  /** The computer goes to sleep, and it woke again. Only the 新版 has them, for its 通話. */
  computerSleeps?(): void;
  computerWoke?(): void;
  wakeKeyDown(): void;
  wakeKeyUp(): void;
  wakeKeyLost(): void;
  earphoneKeyLost(): void;
  speechEnded(): void;
  recorded(recording: Recording): Promise<void>;
  askTeacher(question: TeacherQuestion): Promise<TeacherAnswer>;
  permissionRequest(ask: PermissionAsk): Promise<string | null>;
  newConversation(): Promise<void>;
  /** 「全部停止」 in the menu. It needs no 通話 and no network. Only the 新版 has it. */
  stopAll?(): void;
  /** Claude Code asks it before each step. Only the 新版 has it. */
  readonly toolGate?: ToolGate;
  history(): CommandRecord[];
  settingsChanged(patch: Partial<OutputOptions>): void;
  permissionsChanged(patch: Partial<PermissionSwitches>): void;
  languageChanged(language: BuddyLanguage): void;
  heardWordsChanged(words: HeardWords): void;
}

/** Choose the 夥伴核心 for this run. The 夥伴 does this one time, when it starts: one 喚醒鍵 cannot follow two sets of rules. */
export function createBuddy(newVersion: boolean, ports: CallBuddyPorts): BuddyCore {
  return newVersion ? new CallBuddy(ports) : new Buddy(ports);
}
