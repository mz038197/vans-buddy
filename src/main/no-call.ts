// The `call` port of the 夥伴 until VC-338 connects it to the router: each 通話 ends at once with the reason.
import type { CallPort } from "../core/ports";
import { TEXT } from "../core/text";

export const noCallYet: CallPort = {
  start: (onEvent) => {
    queueMicrotask(() => onEvent({ type: "ended", problem: TEXT.noCallYet }));
    return { say: () => {}, setHearing: () => {}, report: async () => {}, end: async () => {} };
  },
};
