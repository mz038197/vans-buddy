// The `agent` port of the 夥伴核心: the connection to Claude Code, with a line in buddy.log for each step.
import type { CallBuddyPorts } from "../core/ports";
import { timed, type Log } from "./log";

export function loggedAgent(log: Log, agent: CallBuddyPorts["agent"]): CallBuddyPorts["agent"] {
  return {
    start: () => timed(log, "agent.start", () => agent.start()),
    prompt: (text, progress, language) =>
      timed(log, "agent.prompt", () =>
        agent.prompt(
          text,
          { ...progress, onStep: (step) => (log(`step ${step.title}`), progress.onStep(step)) },
          language,
        ),
      ),
    cancel: () => (log("agent.cancel"), agent.cancel()),
    stopMember: (member) => (log("agent.stopMember"), agent.stopMember(member)),
    newConversation: () => timed(log, "agent.newConversation", () => agent.newConversation()),
  };
}
