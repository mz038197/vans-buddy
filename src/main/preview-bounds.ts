import type { Rectangle } from "electron";

export const BUDDY_SIZE = { width: 380, height: 300 };

/** Keep the picture at the bottom right. Leave room for it and the camera title (buddy.css). */
export function previewBounds(current: Rectangle, area: Rectangle, previewWidth: number): Rectangle {
  const width = Math.min(area.width, Math.max(BUDDY_SIZE.width, previewWidth + 220));
  const height = Math.min(area.height, Math.max(BUDDY_SIZE.height, Math.ceil(previewWidth * 9 / 16) + 110));
  return {
    x: Math.max(area.x, Math.min(area.x + area.width, current.x + current.width) - width),
    y: Math.max(area.y, Math.min(area.y + area.height, current.y + current.height) - height),
    width, height,
  };
}
