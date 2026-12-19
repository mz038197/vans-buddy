// Where a button of the page is on the desktop, in real pixels. Used by src/trial/driver.ts.
export interface Point { x: number; y: number }
export interface Area extends Point { width: number; height: number }

/** `client`: the page area of the window in real pixels. `scale`: devicePixelRatio of the page. `css`: a point in the page. */
export const toDesktop = (css: Point, client: Area, scale: number): Point => ({ x: Math.round(client.x + css.x * scale), y: Math.round(client.y + css.y * scale) });
export const toPage = (at: Point, client: Area, scale: number): Point => ({ x: (at.x - client.x) / scale, y: (at.y - client.y) / scale });

export const inside = (inner: Area, outer: Area): boolean =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/** The index of the display that holds the whole area, or -1 when a part is off that display. */
export const displayOf = (area: Area, displays: Area[]): number => displays.findIndex((d) => inside(area, d));
