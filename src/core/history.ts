/** One line of a 指令 in the 指令紀錄: a step (a tool call) or a 旁白. */
export type CommandEntry =
  | { kind: "step"; title: string; at: number }
  | { kind: "narration"; text: string; at: number };

/** One 指令 in the 指令紀錄 of the settings window. Times are clock milliseconds. */
export interface CommandRecord {
  text: string;
  startedAt: number;
  /** The steps and the 旁白 of the 指令, in the order they came. */
  entries: CommandEntry[];
  /** What the teacher added to it (補充). Only in the 新版, and missing when there is none. */
  additions?: { text: string; at: number }[];
  finishedAt?: number;
  result?: string;
  error?: string;
}

/** The 指令紀錄 keeps only this many 指令. */
export const HISTORY_SIZE = 20;

/** The recent 指令, newest first. Memory only: it is gone when the 夥伴 ends. */
export class CommandHistory {
  private records: CommandRecord[] = [];

  begin(text: string, at: number): CommandRecord {
    const record: CommandRecord = { text, startedAt: at, entries: [] };
    this.records.unshift(record);
    this.records.length = Math.min(this.records.length, HISTORY_SIZE);
    return record;
  }

  /** It was not a new 指令. */
  remove(record: CommandRecord): void {
    this.records = this.records.filter((r) => r !== record);
  }

  list(): CommandRecord[] {
    return structuredClone(this.records);
  }
}
