/** One 指令 in the 指令紀錄 of the settings window. Times are clock milliseconds. */
export interface CommandRecord {
  text: string;
  startedAt: number;
  /** The steps (tool calls) and the 旁白 of the 指令, in the order they came. */
  steps: ({ title: string; at: number } | { narration: string; at: number })[];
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
    const record: CommandRecord = { text, startedAt: at, steps: [] };
    this.records.unshift(record);
    this.records.length = Math.min(this.records.length, HISTORY_SIZE);
    return record;
  }

  list(): CommandRecord[] {
    return structuredClone(this.records);
  }
}
