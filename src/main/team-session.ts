// Connects the 夥伴核心 (TeamBuddy) to Claude Code: what makes the session one of a 組長 with its 組員 (ADR 0012), the 工具關卡 around it, and the news of the 組員.
import type { TeamBuddy } from "../core/team-buddy";
import type { AcpAgentOptions } from "./acp";
import { permissionAsk } from "./permission-settings";
import { teamSession } from "./team-rules";
import type { ToolGateHook } from "./tool-gate-hook";

/** `log`: gets the title of each step of a 組員, as loggedAgent() does for the 組長. */
export function teamAgentOptions(buddy: () => TeamBuddy, gate: ToolGateHook["agentOptions"], log?: (line: string) => void) {
  const { instructions, claudeOptions } = teamSession();
  return {
    ...gate,
    instructions,
    claudeOptions: () => ({ ...gate.claudeOptions(), ...claudeOptions }),
    onPermission: (req, signal) => buddy().permissionRequest({ ...permissionAsk(req), signal }, req.sessionId),
    onMember: (member, working, stopped) => buddy().memberChanged(member, working, stopped),
    onMemberStep: (member, title) => {
      log?.(`step ${title}`);
      buddy().memberStep(member, title);
    },
    onExit: () => {
      log?.("Claude Code ended by itself");
      buddy().claudeCodeEnded();
    },
  } satisfies Partial<AcpAgentOptions>;
}
