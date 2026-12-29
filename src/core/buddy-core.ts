import { Buddy } from "./buddy";
import type { Recording } from "./dictation";
import type { HeardWords } from "./heard";
import type { CommandRecord } from "./history";
import type { BuddyLanguage } from "./language";
import type { PermissionAsk, PermissionSwitches } from "./permissions";
import type { CallBuddyPorts, VideoSource } from "./ports";
import type { OutputOptions } from "./presentation";
import type { TeacherAnswer, TeacherQuestion } from "./teacher-question";
import { TeamBuddy } from "./team-buddy";
import type { ToolGate } from "./tool-gate";

/** What the teacher used for a click. buddy.log names it when the click hangs up. */
export type ClickSource = "picture" | "wake key" | "earphone key";

/** The 視訊, for the menu. The 組長 can also start and stop it, when the teacher asks for it (ADR 0011). */
export interface VideoControl {
  /** A 通話 is connected, and 隱私模式 is off. */
  readonly canSend: boolean;
  cameras(): Promise<VideoSource[]>;
  /** The id of the source that the teacher chose, or null when the 視訊 is off. */
  readonly chosen: string | null;
  /** It does nothing when `canSend` is false: a menu can stay open for some time. */
  send(source: VideoSource): void;
  stop(): void;
}

/** The interface of a 夥伴核心. The old one (Buddy) and the 新版 (TeamBuddy) both have it, so the shell gives its events to both in the same way. Only what connects the 組長 needs to know which one runs. */
export interface BuddyCore {
  start(): Promise<void>;
  /** The teacher clicked the 夥伴圖案 (or pressed the 耳機鍵 once). */
  click(from?: ClickSource): void;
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
  /** ask_teacher of Claude Code. Only the old core has it: in the 新版 the 組長 speaks and reads the answer itself. */
  askTeacher?(question: TeacherQuestion): Promise<TeacherAnswer>;
  /** `member`: the agentId of the 組員 that asks. The old core has none. */
  permissionRequest(ask: PermissionAsk, member: string): Promise<string | null>;
  newConversation(): Promise<void>;
  /** 「全部停止」 in the menu. It needs no 通話 and no network. Only the 新版 has it. */
  stopAll?(): void;
  /** Only the 新版 has it. */
  readonly video?: VideoControl;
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
  return newVersion ? new TeamBuddy(ports) : new Buddy(ports);
}
