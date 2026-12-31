import { JEV_MODEL, type JevPort } from "../core/jev";
import { TEXT } from "../core/text";
import { RouterClient, type RouterOptions } from "./router";

/** The longest wait for Jev (ADR 0014). An estimate: the slowest answer in the trial needed less than 1 second. */
export const JEV_TIMEOUT_MS = 3000;

/** Asks Jev through vans_coding_router, with the Classroom API Key. */
export class RouterJev implements JevPort {
  private readonly router: RouterClient;

  constructor(options: RouterOptions) {
    this.router = new RouterClient(options, JEV_TIMEOUT_MS);
  }

  /** An error text never quotes the reply: it can repeat the teacher's words, and buddy.log never gets them. */
  async ask(body: object): Promise<unknown> {
    const { res, body: reply } = await this.router.post("/v1/decisions", JSON.stringify(body), { "Content-Type": "application/json" });
    if (!res.ok) throw new Error(`${JEV_MODEL}: ${TEXT.routerStatus(res.status, "")}`);
    try {
      return JSON.parse(reply);
    } catch {
      throw new Error(TEXT.jevBadAnswer);
    }
  }
}
