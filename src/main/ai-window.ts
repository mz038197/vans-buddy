// The AI 窗 tool of the 夥伴 MCP (VC-55): move the real cursor to the input of an AI 窗 in Orca, and click it when asked.
// It runs fixed agent-desktop steps through the agent-desktop command port, as the 夥伴分頁 tools do (buddy-tab.ts).
// Tests give a fake Orca (src/test/fake-orca.ts). The real port is AgentDesktop.command.
import { z } from "zod";
import { defineTool, type BuddyTool } from "./buddy-mcp";
import type { DesktopCommand } from "./buddy-tab";

/** The texts of Orca that the tool reads. Keep them in this one place: when Orca or xterm.js changes them, change them here. */
export const ORCA_TEXT = {
  app: "Orca.exe",
  /** The name of the xterm.js input of a terminal cell. It sits at the terminal cursor (the `›` line when idle). */
  input: "Terminal input",
} as const;

/** The failure reasons of the tool. The model reads them and decides what to do next. */
export const AI_WINDOW_REASON = {
  noOrca: "Orca 沒有開，所以找不到 AI 窗。請先打開 Orca。",
  noAiWindow: "Orca 裡找不到 AI 窗。",
  wrongName: (position: string | undefined, names: string[]) =>
    `${position ? `沒有「${position}」的 AI 窗。` : "有好幾個 AI 窗，要給名字。"}現在的 AI 窗：${names.join("、")}。`,
} as const;

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Node {
  role?: string;
  name?: string;
  bounds?: Bounds;
  states?: string[];
  children?: Node[];
}
interface WindowInfo {
  id: string;
  is_focused?: boolean;
  minimized?: boolean;
}

/**
 * The Orca window to use, brought to the front. With several Orca windows, the top one is used:
 * - the focused Orca window;
 * - else the first Orca window that is not minimized. list-windows gives the windows in the z-order, the top window
 *   first (EnumWindows on Windows), so this is the Orca window that the teacher saw last;
 * - else (all are minimized) the first one.
 * Orca not open: the tool fails with a reason for the teacher, and the cursor does not move.
 */
async function orcaWindow(command: DesktopCommand): Promise<WindowInfo> {
  const list = ((await command(["list-windows", "--app", ORCA_TEXT.app])) ?? []) as WindowInfo[];
  const win = list.find((w) => w.is_focused) ?? list.find((w) => !w.minimized) ?? list[0];
  if (!win) throw new Error(AI_WINDOW_REASON.noOrca);
  // A minimized window has no AI 窗 on the screen, and focus-window does not restore it. Restore it first: Windows
  // gives it back its last size (maximized stays maximized). Only a minimized window: restore un-maximizes the others.
  if (win.minimized) await command(["restore", "--window-id", win.id, "--headed"]);
  // Another window can cover Orca. --headed permits the focus change. focus-window does not move or resize the window.
  if (!win.is_focused) await command(["focus-window", "--window-id", win.id, "--headed"]);
  return win;
}

/** An AI 窗 on the screen: its cell, and the point of its input. */
interface AiWindow {
  cell: Bounds;
  point: { x: number; y: number };
}

const onScreen = (n: Node) =>
  !!n.bounds && n.bounds.width > 0 && n.bounds.height > 0 && !n.states?.some((s) => s === "offscreen" || s === "invisible");

/**
 * The visible AI 窗 of an Orca window. Only a 「Terminal input」 on the screen counts: a hidden tab is not an AI 窗.
 * The cell of an input is its biggest ancestor that holds no other input.
 */
async function aiWindows(command: DesktopCommand, windowId: string): Promise<AiWindow[]> {
  // The inputs are at depth 24 on the real Orca. The default depth (10) does not reach them.
  const data = (await command(["snapshot", "--window-id", windowId, "-i", "--compact", "--include-bounds", "--max-depth", "30", "--timeout-ms", "8000"])) as {
    tree?: Node;
  };
  const found: { input: Node; path: Node[] }[] = [];
  const walk = (n: Node, path: Node[]) => {
    if (n.role === "textfield" && n.name === ORCA_TEXT.input && onScreen(n)) found.push({ input: n, path });
    for (const c of n.children ?? []) walk(c, [...path, n]);
  };
  if (data?.tree) walk(data.tree, []);
  return found.map(({ input, path }) => {
    const others = found.filter((f) => f.input !== input).map((f) => f.path);
    const cell = path.find((a) => onScreen(a) && !others.some((p) => p.includes(a)))?.bounds ?? input.bounds!;
    const b = input.bounds!;
    return { cell, point: { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } };
  });
}

/** Two spans overlap when they share more than a few pixels: cells next to each other share only their border. */
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 8;
const centre = (b: Bounds) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/**
 * One word for one direction: other cells on both sides → 中; only after → `first`; only before → `last`; none → "".
 * `before` tells whether another cell is before this one (left of it, or above it).
 */
function word(others: boolean[], first: string, last: string): string {
  const before = others.some((b) => b);
  const after = others.some((b) => !b);
  return before && after ? "中" : after ? first : before ? last : "";
}

/**
 * The position name of each AI 窗 (spec VC-53): 左/中/右 among the cells that overlap it vertically, and 上/中/下 among
 * the cells that overlap it horizontally. Two words join (左上, 中下). One word gets its long form (左邊, 中間, 上面).
 * With one AI 窗 only, it has no name ("").
 */
function positionNames(cells: Bounds[]): string[] {
  if (cells.length < 2) return cells.map(() => "");
  const LONG: Record<string, string> = { 左: "左邊", 中: "中間", 右: "右邊", 上: "上面", 下: "下面" };
  return cells.map((c) => {
    const others = cells.filter((o) => o !== c);
    const across = others.filter((o) => overlap(c.y, c.y + c.height, o.y, o.y + o.height));
    const down = others.filter((o) => overlap(c.x, c.x + c.width, o.x, o.x + o.width));
    const h = word(across.map((o) => centre(o).x < centre(c).x), "左", "右");
    const v = word(down.map((o) => centre(o).y < centre(c).y), "上", "下");
    return h && v ? h + v : LONG[h || v] ?? "";
  });
}

/** `--xy=X,Y`: the `=` form also takes a negative value (a screen left of or above the main screen). */
const xy = (p: { x: number; y: number }) => `--xy=${p.x},${p.y}`;

/** Move the real cursor to the input of an AI 窗, and click there when `click` is true. Returns the text for Claude Code. */
export async function goToAiWindow(command: DesktopCommand, position: string | undefined, click: boolean): Promise<string> {
  const win = await orcaWindow(command);
  const all = await aiWindows(command, win.id);
  if (all.length === 0) throw new Error(AI_WINDOW_REASON.noAiWindow);
  const names = positionNames(all.map((w) => w.cell));
  // With one AI 窗 the name does not matter: there is only one place to go.
  const i = all.length === 1 ? 0 : names.indexOf(position?.trim() ?? "");
  const target = all[i];
  if (!target) throw new Error(AI_WINDOW_REASON.wrongName(position, names));
  const name = names[i] ? `「${names[i]}」的 ` : "";
  await command(["mouse-move", xy(target.point), "--headed"]);
  if (click) await command(["mouse-click", xy(target.point), "--headed"]);
  return click ? `已切到${name}AI 窗。` : `游標已移到${name}AI 窗。`;
}

export function aiWindowTools(command: DesktopCommand): BuddyTool[] {
  return [
    defineTool({
      name: "go_to_ai_window",
      description:
        "Move the real cursor to the input of an AI 窗 (a visible terminal cell in Orca), so that the class sees it. " +
        "With click, click there too, so that the AI 窗 takes the focus and the next 聽寫 types into it. Use it for " +
        "「移到…的 AI 窗」 (no click) and for 「切到…」「點…」「…並按下」 (click), not desktop_find. Orca does not have to be in front: the tool brings it to the front. " +
        "The names follow the layout on the screen: 左上, 左下, 右上, 右下, 左邊, 中間, 右邊, 上面, 下面, and so on. " +
        "With one AI 窗, leave the position out. A wrong name fails with the names that exist now: choose again.",
      inputSchema: {
        position: z.string().min(1).optional().describe("The position name of the AI 窗, for example 左上 or 右邊. Leave it out when there is one AI 窗"),
        click: z.boolean().optional().describe("Click the input after the move. Default: false (only move the cursor)"),
      },
      run: async ({ position, click }) => goToAiWindow(command, position, click ?? false),
    }),
  ];
}
