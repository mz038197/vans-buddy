// The tools of a 組員 on its 夥伴 MCP: it speaks to the teacher, reads the answers itself, and passes on words that are for another one (ADR 0014).
import { z } from "zod";
import { SAY_KINDS, type TeamBuddy } from "../core/team-buddy";
import type { MemberId } from "../core/things";
import { defineTool, type BuddyTool } from "./buddy-mcp";

/** All of them, for this 組員. Each 組員 has its own MCP server, so nobody can speak for another one. */
export const teamTools = (buddy: () => TeamBuddy, member: MemberId): BuddyTool[] => [
  defineTool({
    name: "say",
    description: "Say one short sentence to the teacher about your thing. The teacher hears only `text`, through the 前台, and nothing else that you write.",
    inputSchema: {
      text: z.string().trim().min(1).describe("One short sentence in the 夥伴語言, for example 「正在打開講義」"),
      kind: z.enum(SAY_KINDS).describe("start = the work starts, question = ask the teacher, done = the work is done or cannot be done, other = anything else"),
      thing: z.string().trim().optional().describe("A short name for your thing, for example 「寄成績單」. A question must have it: the teacher hears it before the question"),
      failed: z.boolean().optional().describe("Only for done: true when the thing was not done, for any reason. With 隱私模式 the teacher hears only this"),
    },
    run: (words) => buddy().say(member, words),
  }),
  defineTool({
    name: "register_consent",
    description:
      "Register that the teacher agreed, so that the 夥伴 lets you do these kinds of steps until your work is done. " +
      "Call it only after you asked the teacher and the answer clearly agrees. An order that the teacher gave before the question is not an agreement.",
    inputSchema: {
      actions: z
        .array(z.enum(["pay", "send", "delete", "close", "permission"]))
        .min(1)
        .describe("What the teacher agreed to: pay = 付款, send = 送出, delete = 刪除, close = 關閉未存檔的內容, permission = one step that the 權限開關 stopped"),
    },
    run: ({ actions }) => buddy().registerConsent(member, actions),
  }),
  defineTool({
    name: "pass_on",
    description: "The newest words of the teacher are not for you: pass them on as they are. The 夥伴 gives the original words, so do not write them again.",
    inputSchema: { to: z.enum(["m1", "m2", "m3", "new"]).describe("The 組員 whose thing the words are about, or new = a new thing for a free 組員") },
    run: ({ to }) => buddy().passOn(member, to),
  }),
  defineTool({
    name: "stop_mine",
    description: "The teacher does not want your thing any more: stop it. Steps that are done stay done. The 夥伴 tells the teacher where it stopped.",
    inputSchema: {},
    run: () => buddy().stopMine(member),
  }),
  defineTool({
    name: "stop_video",
    description: "Stop the 視訊, because the teacher does not want the 前台 to see the screen or camera any more. The 通話 goes on.",
    inputSchema: {},
    run: () => buddy().stopVideo(),
  }),
  defineTool({
    name: "send_video",
    description:
      "Send one screen or camera to the 前台, only when the teacher asks. Use camera for a camera, otherwise screen. " +
      "If the requested kind has multiple sources and none was specified, ask the teacher which one.",
    inputSchema: {
      camera: z.union([z.literal(true), z.string()]).optional().describe("true for 看一下鏡頭, or the exact camera name without 鏡頭："),
      screen: z.number().int().optional().describe("The number N of the screen (螢幕 N). Leave it out when the teacher did not say which one"),
    },
    run: ({ screen, camera }) => buddy().sendVideo(screen, camera),
  }),
  defineTool({
    name: "resize_preview",
    description: "Resize the teacher's local camera preview by one step. Never opens a camera or changes the outgoing video.",
    inputSchema: { step: z.enum(["larger", "smaller"]) },
    run: ({ step }) => buddy().resizePreview(step),
  }),
  defineTool({
    name: "hang_up",
    description: "End the 通話, because the teacher wants to hang up. The work goes on. Nothing here can start a 通話 again.",
    inputSchema: {},
    run: () => buddy().hangUp(),
  }),
];
