// Which left clicks on the 夥伴圖案 count. The click that closes its menu also reaches the picture on Windows, and it must not hang up (VC-660).
import type { Clock } from "../core/ports";

/** A press this soon after the menu closed is the one that closed it. */
const MENU_CLICK_MS = 300;

export class PictureClick {
  /** When the menu closed. Infinity: it is open. */
  private menuClosedAt = -Infinity;
  private closesMenu = false;

  /** `onClick`: the teacher clicked the picture. */
  constructor(private readonly clock: Clock, private readonly onClick: () => void, private readonly log?: (line: string) => void) {}

  menuOpened(): void {
    this.menuClosedAt = Infinity;
  }

  menuClosed(): void {
    this.menuClosedAt = this.clock.now();
  }

  /** The left button went down. The press decides, because the teacher can hold the button for longer. */
  pressed(): void {
    this.closesMenu = this.clock.now() - this.menuClosedAt < MENU_CLICK_MS;
  }

  /** The button came up again at the same place. */
  clicked(): void {
    if (this.closesMenu) this.log?.("click on the picture ignored: it closed the menu");
    else this.onClick();
  }
}
