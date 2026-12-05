// A fake Orca on a fake desktop for the AI 窗 tool (go_to_ai_window). It never runs the real program or moves the real cursor.
// The tree has the shape that agent-desktop gave for the real Orca on 2026-12-05: a deep chain of groups, then one group
// for each visible AI 窗, and in it the xterm input 「Terminal input」 at the terminal cursor.
import type { DesktopCommand } from "../main/buddy-tab";

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One visible AI 窗 of the fake Orca: its cell on the screen. */
export interface FakeCell extends Bounds {
  /** The number of hidden tabs behind the visible one. Default: 0. */
  hiddenTabs?: number;
}

/** The point of the terminal cursor (the `›` line) in a cell: near the bottom left, as on the real Orca. */
export function cursorOf(cell: Bounds): Bounds {
  return { x: cell.x + 20, y: cell.y + cell.height - 72, width: 8, height: 16 };
}

/** The centre of the input of a cell: where the tool must put the real cursor. */
export function inputCentre(cell: Bounds): { x: number; y: number } {
  const b = cursorOf(cell);
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
}

/** A group with one child, `depth` times, as the real Orca tree has. */
function chain(depth: number, bounds: Bounds, child: object): object {
  let node = child;
  for (let i = 0; i < depth; i++) node = { role: "group", bounds, children: [node] };
  return node;
}

/** One more Orca window of the fake desktop, with its own AI 窗. */
export interface FakeOrcaWindow {
  id: string;
  cells: FakeCell[];
  minimized?: boolean;
  /** Above the main Orca window in the z-order. Default: below it. */
  above?: boolean;
}

/** The id of the main fake Orca window (the one with the `cells`). */
export const ORCA_ID = "w-460636";
/** The id of the fake Chrome window that covers Orca when `covered` is true. */
export const CHROME_ID = "w-chrome";

/**
 * A fake desktop with an Orca window. It answers agent-desktop commands like the real CLI (JSON `data`, or a
 * thrown error) and keeps the real cursor and the clicks. list-windows gives the windows in the z-order, the top
 * window first, as the real CLI does. By default Orca is in front. Options:
 * - `covered`: a Chrome window is in front of Orca and has the focus.
 * - `minimized`: the Orca window is minimized. Its tree has no AI 窗 until it is restored.
 * - `more`: more Orca windows, above or below the main one.
 * - `open: false`: Orca is not open.
 * All windows fill the same screen, so the cursor is on the top window that is not minimized.
 */
export function fakeOrca(
  cells: FakeCell[],
  opts: { window?: Bounds; open?: boolean; covered?: boolean; minimized?: boolean; more?: FakeOrcaWindow[] } = {},
) {
  const win = opts.window ?? { x: -8, y: -8, width: 1936, height: 1048 };
  const log: string[] = [];
  let cursor: { x: number; y: number } | null = null;
  let underCursor: string | null = null;
  const clicks: { x: number; y: number }[] = [];
  let ref = 0;

  interface Win {
    id: string;
    app_name: string;
    title: string;
    cells: FakeCell[];
    minimized: boolean;
  }
  const orca = (id: string, c: FakeCell[], minimized = false): Win => ({ id, app_name: "Orca.exe", title: "Orca", cells: c, minimized });
  const more = opts.more ?? [];
  const code: Win = { id: "w-1", app_name: "Code.exe", title: "vans-buddy - Visual Studio Code", cells: [], minimized: false };
  /** The z-order: the top window first. */
  const z: Win[] =
    opts.open === false
      ? [code]
      : [
          ...(opts.covered ? [{ id: CHROME_ID, app_name: "chrome.exe", title: "課程網站 - Google Chrome", cells: [], minimized: false }] : []),
          ...more.filter((m) => m.above).map((m) => orca(m.id, m.cells, m.minimized)),
          orca(ORCA_ID, cells, opts.minimized),
          ...more.filter((m) => !m.above).map((m) => orca(m.id, m.cells, m.minimized)),
          code,
        ];
  const byId = (id: string | undefined) => z.find((w) => w.id === id);
  const toTop = (w: Win) => {
    z.splice(z.indexOf(w), 1);
    z.unshift(w);
  };
  const front = () => z.find((w) => !w.minimized) ?? null;

  const cellNode = (cell: FakeCell) => {
    const input = (b: Bounds, hidden: boolean) => ({
      role: "textfield",
      name: "Terminal input",
      subrole: "textbox",
      ref_id: `@s1:e${++ref}`,
      available_actions: ["SetValue", "ScrollTo", "SetFocus"],
      bounds: b,
      ...(hidden ? { states: ["offscreen"] } : {}),
    });
    const visible = chain(4, { ...cell, x: cell.x + 4, y: cell.y + 4 }, { role: "group", bounds: cursorOf(cell), children: [input(cursorOf(cell), false)] });
    // A hidden tab keeps its xterm in the page, with no size, so it is not on the screen.
    const hidden = Array.from({ length: cell.hiddenTabs ?? 0 }, () => chain(3, { x: 0, y: 0, width: 0, height: 0 }, input({ x: 0, y: 0, width: 0, height: 0 }, true)));
    return { role: "group", bounds: cell, children: [visible, ...hidden] };
  };

  const tree = (cells: FakeCell[]) => {
    const page = { x: 0, y: 0, width: win.width - 16, height: win.height - 16 };
    const panes = { role: "group", bounds: { x: 220, y: 0, width: 1700, height: 1008 }, children: [{ role: "button", name: "新分頁", bounds: { x: 230, y: 4, width: 20, height: 20 } }, ...cells.map(cellNode)] };
    return { role: "window", name: "Orca", bounds: win, states: ["focused"], children: [chain(12, page, chain(5, panes.bounds, panes))] };
  };

  /** The value of `--xy X,Y` or `--xy=X,Y`. */
  const point = (args: string[]) => {
    const i = args.findIndex((a) => a === "--xy" || a.startsWith("--xy="));
    if (i < 0) throw new Error("INVALID_ARGS: --xy is required");
    const raw = args[i] === "--xy" ? args[i + 1]! : args[i]!.slice("--xy=".length);
    const [x, y] = raw.split(",").map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`INVALID_ARGS: bad --xy ${raw}`);
    return { x: x!, y: y! };
  };
  const headed = (args: string[]) => {
    if (!args.includes("--headed")) throw new Error("INVALID_ARGS: mouse commands need --headed");
  };

  const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const moveTo = (p: { x: number; y: number }) => {
    cursor = p;
    underCursor = front()?.id ?? null;
  };

  const command: DesktopCommand = async (args) => {
    log.push(args.join(" "));
    const [cmd] = args;
    switch (cmd) {
      case "list-windows": {
        const app = flag(args, "--app");
        const all = z.map((w) => ({
          id: w.id,
          app_name: w.app_name,
          title: w.title,
          // A minimized window sits far off the screen, as on the real Windows.
          bounds: w.minimized ? { x: -32000, y: -32000, width: 160, height: 28 } : win,
          is_focused: z[0] === w && !w.minimized,
          minimized: w.minimized,
          visible: true,
          pid: 4242,
          accessible: true,
        }));
        return app ? all.filter((w) => w.app_name === app) : all;
      }
      case "focus-window": {
        const w = byId(flag(args, "--window-id"));
        if (!w) throw new Error("WINDOW_NOT_FOUND");
        if (!args.includes("--headed")) throw new Error("INVALID_ARGS: focus-window needs --headed to change the focus");
        // focus-window does not restore a minimized window: it stays minimized.
        toTop(w);
        return { focused: true };
      }
      case "restore": {
        const w = byId(flag(args, "--window-id"));
        if (!w) throw new Error("WINDOW_NOT_FOUND");
        w.minimized = false;
        return { restored: true };
      }
      case "snapshot": {
        const w = byId(flag(args, "--window-id"));
        if (!w || w.app_name !== "Orca.exe") throw new Error("WINDOW_NOT_FOUND");
        // A minimized window has nothing on the screen.
        if (w.minimized) return { app: "Orca.exe", complete: true, tree: { role: "window", name: "Orca", bounds: { x: -32000, y: -32000, width: 160, height: 28 } } };
        if (!args.includes("--include-bounds")) return { app: "Orca.exe", complete: true, tree: { role: "window", name: "Orca" } };
        const depth = Number(flag(args, "--max-depth"));
        // The inputs are at depth 24 on the real Orca; the default depth (10) does not reach them.
        if (!(depth >= 30)) return { app: "Orca.exe", complete: false, tree: { role: "window", name: "Orca", bounds: win } };
        return { app: "Orca.exe", complete: true, snapshot_id: "s1", window: { id: w.id, title: "Orca" }, tree: tree(w.cells) };
      }
      case "mouse-move":
        headed(args);
        moveTo(point(args));
        return { moved: true };
      case "mouse-click": {
        headed(args);
        const at = point(args);
        moveTo(at);
        clicks.push(at);
        return { clicked: true };
      }
      default:
        throw new Error(`fake Orca: unknown command ${args.join(" ")}`);
    }
  };

  return {
    command,
    log,
    /** Where the real cursor is, or null when the tool did not move it. */
    cursor: () => cursor,
    /** The id of the window that was under the real cursor when the tool moved it: the top window that is not minimized. */
    underCursor: () => underCursor,
    clicks: () => clicks,
  };
}
