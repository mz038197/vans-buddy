// Where the trial window stands for each layout.
import type { Screen } from "./screens";

interface Area { x: number; y: number; width: number; height: number }

export const WINDOW_SIZE: Record<Screen["layout"], { width: number; height: number }> = {
  full: { width: 980, height: 720 },
  slides: { width: 900, height: 500 },
  corner: { width: 660, height: 560 },
};

/** `area`: the part of the display without the taskbar. A small display gets a smaller window. */
export function placeWindow(layout: Screen["layout"], area: Area): Area {
  const width = Math.min(WINDOW_SIZE[layout].width, area.width);
  const height = Math.min(WINDOW_SIZE[layout].height, area.height);
  const middle = { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2) };
  // On the slides: low, so the page number at the top of the slide stays visible.
  if (layout === "slides") return { x: middle.x, y: area.y + area.height - height, width, height };
  // Bottom left: the 夥伴圖案 and the Windows notices are at the right.
  if (layout === "corner") return { x: area.x, y: area.y + area.height - height, width, height };
  return { ...middle, width, height };
}
