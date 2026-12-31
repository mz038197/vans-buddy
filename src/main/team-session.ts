// Connects the 夥伴核心 (TeamBuddy) to Claude Code: the rules of the three 組員 (ADR 0014), the 工具關卡 around them, and the news of their steps.
import type { TeamBuddy } from "../core/team-buddy";
import type { AcpAgentOptions } from "./acp";
import { MEMBER_RULES } from "./team-rules";
import type { ToolGateHook } from "./tool-gate-hook";

/** For the adapter process: the model of all 組員. It was the fastest one in VC-794. The env goes before the Claude Code settings of the teacher. */
export const MEMBER_MODEL = { ANTHROPIC_MODEL: "claude-sonnet-5-6", CLAUDE_CODE_EFFORT_LEVEL: "low" };

/** `log`: gets the name of the tool of each step. A title can have words of the teacher in it. */
export function teamAgentOptions(buddy: () => TeamBuddy, gate: ToolGateHook["agentOptions"], log?: (line: string) => void) {
  return {
    ...gate,
    instructions: MEMBER_RULES,
    onStep: (member, title, tool) => {
      log?.(`${member} step ${tool}`);
      buddy().memberStep(member, title, tool);
    },
    onExit: (members) => {
      log?.(`Claude Code ended by itself: ${members.join(", ")}`);
      buddy().membersEnded(members);
    },
  } satisfies Partial<AcpAgentOptions>;
}
