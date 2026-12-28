// The 夥伴 MCP: an MCP server that the 夥伴 gives to Claude Code.
// It runs in the 夥伴 process (Streamable HTTP on 127.0.0.1), so a tool can reach the 夥伴核心 and wait (ask_teacher, #7).
// To add a tool: write it with defineTool() and put it in the list given to startBuddyMcp(). See desk-tools.ts.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { McpServer as McpSdkServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { z } from "zod";
import type { McpServer } from "./acp";

/** The ACP name of the 夥伴 MCP. Claude Code shows its tools as `mcp__vans__<tool>`. */
export const BUDDY_MCP_NAME = "vans";

export interface ToolContext {
  /** Aborted when Claude Code cancels the tool call (for example after session/cancel). */
  signal: AbortSignal;
  /** Aborts when the 夥伴 stopped the 組員 that uses the tool (ADR 0012). Only with `stopSignal` of startBuddyMcp(). */
  stopped?: AbortSignal;
}
/** For the id of a tool call of Claude Code: aborts when its 組員 is stopped. */
export type StopSignal = (toolUseId: string) => AbortSignal | undefined;

/** One tool of the 夥伴 MCP. `run` returns the text that Claude Code reads. A thrown error becomes an isError result. */
export interface BuddyTool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  /** A zod raw shape, for example `{ url: z.string() }`. Leave it out for a tool without input. */
  inputSchema?: S;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run(args: z.infer<z.ZodObject<S>>, ctx: ToolContext): Promise<string> | string;
}

/** Keeps the argument types of `run` checked against `inputSchema`. */
export function defineTool<S extends z.ZodRawShape>(tool: BuddyTool<S>): BuddyTool {
  return tool as unknown as BuddyTool;
}

export interface BuddyMcp {
  /** For example http://127.0.0.1:53111/mcp */
  url: string;
  /** Bearer token. Other local processes cannot call the tools without it. */
  token: string;
  /** The entry for session/new. */
  entry(): McpServer;
  close(): Promise<void>;
}

// Claude Code defers MCP tools behind ToolSearch by default. This keeps them loaded (one tool call less).
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true };

function buildServer(tools: readonly BuddyTool[], stopSignal?: StopSignal): McpSdkServer {
  const server = new McpSdkServer({ name: BUDDY_MCP_NAME, version: "0.1.0" });
  for (const tool of tools) {
    const config = { description: tool.description, inputSchema: tool.inputSchema ?? {}, annotations: tool.annotations, _meta: ALWAYS_LOAD };
    (server.registerTool as any)(tool.name, config, async (args: any, extra: { signal: AbortSignal; _meta?: Record<string, unknown> }) => {
      try {
        const id = extra._meta?.["claudecode/toolUseId"];
        const stopped = typeof id === "string" ? stopSignal?.(id) : undefined;
        stopped?.throwIfAborted();
        const text = await tool.run(args ?? {}, { signal: extra.signal, ...(stopped && { stopped }) });
        return { content: [{ type: "text", text }] };
      } catch (err) {
        return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    });
  }
  return server;
}

/**
 * Start the 夥伴 MCP on a free port of 127.0.0.1. Stateless: each HTTP request gets a new server object.
 * `stopSignal`: from the 工具關卡. Only a 夥伴核心 with a 組長 has it.
 */
export async function startBuddyMcp(tools: readonly BuddyTool[], stopSignal?: StopSignal): Promise<BuddyMcp> {
  const token = randomBytes(16).toString("hex");
  const httpServer = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}` || !req.url?.startsWith("/mcp")) {
      res.writeHead(401).end();
      return;
    }
    const server = buildServer(tools, stopSignal);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  httpServer.requestTimeout = 0; // ask_teacher (#7) can wait longer than the Node default.
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
  return {
    url,
    token,
    entry: () => ({ type: "http", name: BUDDY_MCP_NAME, url, headers: [{ name: "Authorization", value: `Bearer ${token}` }] }),
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections();
        httpServer.close(() => resolve());
      }),
  };
}
