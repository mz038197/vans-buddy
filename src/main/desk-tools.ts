// The desk tools of the 夥伴 MCP: open a URL, search the web, find and open files, read the 捷徑清單.
// The real actions are in desk-actions.ts. Tests give fakes.
import { z } from "zod";
import { defineTool, type BuddyTool } from "./buddy-mcp";
import type { Shortcut } from "./settings";

/** What the desk tools do on this computer. */
export interface DeskActions {
  openUrl(url: string): Promise<void>;
  /** Open a Google search in Chrome. */
  webSearch(query: string): Promise<void>;
  /** File paths from the Windows Search index. */
  findFiles(query: string): Promise<string[]>;
  openFile(file: string): Promise<void>;
  /** The 捷徑清單, read-only. */
  shortcuts(): readonly Shortcut[];
}

const MAX_FILES = 20;

export function deskTools(desk: DeskActions): BuddyTool[] {
  return [
    defineTool({
      name: "open_url",
      description: "Open a URL in the default browser.",
      inputSchema: { url: z.string().describe("The full URL, with http:// or https://") },
      annotations: { openWorldHint: true },
      run: async ({ url }) => {
        await desk.openUrl(url);
        return `已打開 ${url}`;
      },
    }),
    defineTool({
      name: "web_search",
      description: "Search the web with Google in Chrome. Use it when the teacher asks to search (搜尋) something.",
      inputSchema: { query: z.string().min(1).describe("The search words, as the teacher said them") },
      annotations: { openWorldHint: true },
      run: async ({ query }) => {
        await desk.webSearch(query);
        return `已在 Chrome 搜尋「${query}」`;
      },
    }),
    defineTool({
      name: "find_files",
      description:
        "Find files on this computer by file name with the Windows Search index. Returns full paths, newest first. Use short key words, for example 本週 簡報.",
      inputSchema: { query: z.string().min(1).describe("Words in the file name, split by spaces") },
      annotations: { readOnlyHint: true },
      run: async ({ query }) => {
        const files = await desk.findFiles(query);
        if (!files.length) return "找不到符合的檔案。";
        return files.slice(0, MAX_FILES).join("\n");
      },
    }),
    defineTool({
      name: "open_file",
      description: "Open a file or a folder with its default program.",
      inputSchema: { path: z.string().min(1).describe("The full path of the file") },
      run: async ({ path }) => {
        await desk.openFile(path);
        return `已打開 ${path}`;
      },
    }),
    defineTool({
      name: "list_shortcuts",
      description:
        "Read the teacher's 捷徑清單: names that the teacher says, each with a URL or a file path. Read-only. Open a matching target directly, without a search.",
      annotations: { readOnlyHint: true },
      run: () => {
        const list = desk.shortcuts();
        if (!list.length) return "捷徑清單是空的。";
        return list.map((s) => `${s.name} → ${s.target}`).join("\n");
      },
    }),
  ];
}
