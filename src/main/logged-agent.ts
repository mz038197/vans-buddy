// The `agent` port of the 夥伴核心: the connection to Claude Code, with a line in buddy.log for each step.
import { DEFAULT_LANGUAGE } from "../core/language";
import type { CallBuddyPorts } from "../core/ports";
import { timed, type Log } from "./log";

/**
 * `newVersion`: the 新版 gives the 夥伴語言 of each 指令 to Claude Code. The old version does not: its 指令 are always
 * 繁體中文 for Claude Code, and its behaviour must not change (VC-334).
 */
export function loggedAgent(log: Log, agent: CallBuddyPorts["agent"], newVersion: boolean): CallBuddyPorts["agent"] {
  return {
    start: () => timed(log, "agent.start", () => agent.start()),
    prompt: (text, progress, language) =>
      timed(log, "agent.prompt", () =>
        agent.prompt(
          text,
          { ...progress, onStep: (step) => (log(`step ${step.title}`), progress.onStep(step)) },
          newVersion ? language : DEFAULT_LANGUAGE,
        ),
      ),
    cancel: () => (log("agent.cancel"), agent.cancel()),
    stopMember: (member) => (log("agent.stopMember"), agent.stopMember(member)),
    newConversation: () => timed(log, "agent.newConversation", () => agent.newConversation()),
  };
}
