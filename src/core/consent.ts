// What the teacher agreed to (ADR 0012): which agent may do which kinds of steps. It has no targets and no content.
import type { ConfirmedAction } from "./teacher-question";

export class Consents {
  /** By the `agent_id` of the hooks. "": not a subagent. */
  private readonly kinds = new Map<string, Set<ConfirmedAction>>();

  /** More kinds for `agent`. The earlier ones stay. */
  register(agent: string, actions: readonly ConfirmedAction[]): void {
    this.kinds.set(agent, new Set([...(this.kinds.get(agent) ?? []), ...actions]));
  }

  /** Those of `actions` that nobody registered for `agent`. */
  missing(agent: string, actions: readonly ConfirmedAction[]): ConfirmedAction[] {
    return actions.filter((action) => !this.kinds.get(agent)?.has(action));
  }

  /** Returns if there was one. */
  drop(agent: string): boolean {
    return this.kinds.delete(agent);
  }

  clear(): void {
    this.kinds.clear();
  }
}
