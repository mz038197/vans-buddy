// The real desk actions behind the desk tools of the 夥伴 MCP (Windows).
// DeskSystem is the thin outside layer (Electron shell, processes, PowerShell). main.ts gives the real one.
import type { DeskActions } from "./desk-tools";
import type { Shortcut } from "./settings";

export interface DeskSystem {
  /** Electron shell.openExternal. */
  openExternal(url: string): Promise<void>;
  /** Electron shell.openPath: "" on success, otherwise the error text. */
  openPath(file: string): Promise<string>;
  /** Start a program and do not wait for it. */
  launch(exe: string, args: string[]): Promise<void>;
  /** The full path of a program, or null when it is not installed. */
  findExe(name: string): string | null;
  /** Run a PowerShell script and return its stdout. */
  powershell(script: string): Promise<string>;
  /** The folder that find_files searches, for example C:\Users\<name>. */
  homeDir: string;
}

const MAX_RESULTS = 20;

export function googleSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

/** The words of a find_files query, without characters that could leave a SQL string or act as LIKE wildcards. */
function searchWords(query: string): string[] {
  return query
    .split(/\s+/)
    .map((w) => w.replace(/['"%_[\]\\]/g, ""))
    .filter(Boolean);
}

/** Windows Search SQL: every word is in the file name, under `scope`, newest first. */
export function windowsSearchSql(query: string, scope: string): string {
  const words = searchWords(query).map((w) => `System.FileName LIKE '%${w}%'`);
  const folder = scope.replace(/\\/g, "/").replace(/'/g, "");
  return (
    `SELECT TOP ${MAX_RESULTS} System.ItemUrl FROM SystemIndex ` +
    `WHERE ${words.join(" AND ")} AND SCOPE='file:${folder}' ORDER BY System.DateModified DESC`
  );
}

/** A PowerShell script that runs the SQL on the Windows Search index and prints one path per line. */
function windowsSearchScript(sql: string): string {
  const literal = sql.replace(/'/g, "''"); // PowerShell single-quoted string
  return [
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$c = New-Object -ComObject ADODB.Connection",
    "$r = New-Object -ComObject ADODB.Recordset",
    "$c.Open(\"Provider=Search.CollatorDSO;Extended Properties='Application=Windows';\")",
    `$r.Open('${literal}', $c)`,
    "while (-not $r.EOF) { $r.Fields.Item('System.ItemUrl').Value; $r.MoveNext() }",
    "$r.Close(); $c.Close()",
  ].join("\n");
}

/** file:C:/Users/T/a.pptx -> C:\Users\T\a.pptx. ItemPathDisplay is localized (C:\使用者) and cannot be opened. */
function urlToPath(url: string): string {
  if (!url.toLowerCase().startsWith("file:")) return "";
  return url.slice(5).replace(/^\/+(?=[a-z]:)/i, "").replace(/\//g, "\\");
}

export function createDeskActions(system: DeskSystem, shortcuts: () => readonly Shortcut[]): DeskActions {
  return {
    async openUrl(url) {
      if (!/^https?:\/\//i.test(url)) throw new Error(`這不是 http 或 https 網址：${url}`);
      await system.openExternal(url);
    },
    async webSearch(query) {
      const url = googleSearchUrl(query);
      const chrome = system.findExe("chrome.exe");
      if (chrome) await system.launch(chrome, [url]);
      else await system.openExternal(url);
    },
    async findFiles(query) {
      if (!searchWords(query).length) return [];
      const out = await system.powershell(windowsSearchScript(windowsSearchSql(query, system.homeDir)));
      return out
        .split(/\r?\n/)
        .map((l) => urlToPath(l.trim()))
        .filter(Boolean);
    },
    async openFile(file) {
      const error = await system.openPath(file);
      if (error) throw new Error(`打不開 ${file}：${error}`);
    },
    shortcuts,
  };
}
