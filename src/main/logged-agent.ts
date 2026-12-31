// The `agent` port of the 夥伴核心: the connection to Claude Code, with a line in buddy.log for each turn. Never the text of it.
import type { TeamAgentPort } from "../core/ports";
import { timed, type Log } from "./log";

export function loggedAgent(log: Log, agent: TeamAgentPort): TeamAgentPort {
  return {
    start: () => timed(log, "agent.start", () => agent.start()),
    prompt: (member, ...more) => timed(log, `agent.prompt ${member}`, () => agent.prompt(member, ...more)),
    steer: (member, ...more) => timed(log, `agent.steer ${member}`, () => agent.steer(member, ...more)),
    cancel: (member) => (log(`agent.cancel ${member}`), agent.cancel(member)),
    newConversation: () => timed(log, "agent.newConversation", () => agent.newConversation()),
  };
}
