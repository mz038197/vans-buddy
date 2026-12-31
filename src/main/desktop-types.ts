// The shared types of the agent-desktop command port. The page tools (buddy-pages.ts), the AI 窗 tool (ai-window.ts)
// and their fakes use them. The real port is AgentDesktop.command (agent-desktop.ts).

/**
 * The agent-desktop command port: runs one agent-desktop command (for example `["list-windows", "--app", "chrome.exe"]`)
 * and returns `data` of its JSON envelope. Rejects with a short reason when the command fails.
 */
export type DesktopCommand = (args: string[]) => Promise<unknown>;

/** The same port, but no new command starts after `stopped` (ToolContext.stopped). The command that runs then goes to its end. */
export function untilStopped(command: DesktopCommand, stopped?: AbortSignal): DesktopCommand {
  return async (args) => {
    stopped?.throwIfAborted();
    return command(args);
  };
}

/** A rectangle on the screen, in physical pixels. A screen left of or above the main screen has negative values. */
export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One window of `list-windows`. agent-desktop gives more fields. These are the fields that the tools read. */
export interface WindowInfo {
  id: string;
  title?: string;
  /** The process of the program. The 專用 Chrome and the Chrome of the teacher are two processes. */
  pid?: number;
  is_focused?: boolean;
  minimized?: boolean;
  /** The screen bounds of the window, when agent-desktop gives them. */
  bounds?: Bounds;
}

/** The centre of a rectangle, rounded to whole pixels: the point for a mouse command. */
export function centreOf(b: Bounds): { x: number; y: number } {
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
}
