// The screens of this computer as sources for the 視訊 (ADR 0011). No Electron here, so it can be tested.
import type { VideoSource } from "../core/ports";
import { TEXT } from "../core/text";

interface Bounds { x: number; y: number; width: number; height: number }
/** The part of an Electron Display that is used here. */
export interface Screen { id: number; bounds: Bounds }

/** The main screen comes first. `toPixels`: from the bounds of Electron to the real pixels, which agent-desktop uses. */
export function videoSources(screens: readonly Screen[], mainId: number, toPixels = (bounds: Bounds): Bounds => bounds): VideoSource[] {
  const later = (one: Screen) => Number(one.id !== mainId);
  return [...screens]
    .sort((a, b) => later(a) - later(b) || a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map(({ id, bounds }, i) => {
      const { x, y, width, height } = toPixels(bounds);
      return { id: String(id), name: TEXT.screenName(i + 1), place: TEXT.screenPlace(x, y, width, height) };
    });
}
