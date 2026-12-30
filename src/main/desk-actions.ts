// The real desk actions behind the desk tools of the 夥伴 MCP (Windows).
// DeskSystem is the thin outside layer (Electron shell, processes, PowerShell). main.ts gives the real one.
import type { DeskActions } from "./desk-tools";
import type { Shortcut } from "./settings";

export interface DeskSystem {
  /** Electron shell.openPath: "" on success, otherwise the error text. */
  openPath(file: string): Promise<string>;
  /** Run a PowerShell script and return its stdout. */
  powershell(script: string): Promise<string>;
  /** The folder that find_files searches, for example C:\Users\<name>. */
  homeDir: string;
}

const MAX_RESULTS = 20;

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

/** `openPage`: opens an HTML file in the 專用 Chrome (ADR 0013). */
export function createDeskActions(system: DeskSystem, shortcuts: () => readonly Shortcut[], openPage: (file: string, stopped?: AbortSignal) => Promise<unknown>): DeskActions {
  return {
    async findFiles(query) {
      if (!searchWords(query).length) return [];
      const out = await system.powershell(windowsSearchScript(windowsSearchSql(query, system.homeDir)));
      return out
        .split(/\r?\n/)
        .map((l) => urlToPath(l.trim()))
        .filter(Boolean);
    },
    async openFile(file, stopped) {
      if (/\.html?$/i.test(file)) return void (await openPage(file, stopped));
      const error = await system.openPath(file);
      if (error) throw new Error(`打不開 ${file}：${error}`);
    },
    shortcuts,
  };
}
