/**
 * Structured File Operations for grok-terminal-mcp
 *
 * This module provides higher-level, structured file tools that complement
 * the shell-based capabilities of the MCP.
 *
 * A significant portion of the filesystem tools (edit logic, directory traversal,
 * tree building, move/create/info operations, etc.) are inspired by / adapted from
 * the official Model Context Protocol Filesystem Server:
 * https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem
 *
 * License note: The original implementation is MIT licensed.
 * This is an independent re-implementation/adaptation for integration into
 * grok-terminal-mcp. Proper attribution is maintained.
 */

import fs from "fs/promises";
import * as fsSync from "fs";
import path from "path";
import os from "os";
import { exec, execFile } from "child_process";
import { promisify } from "util";
import { createTwoFilesPatch, applyPatch, parsePatch } from "diff";
import { minimatch } from "minimatch";

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

// Directories skipped by default during recursive content/name searches so that
// search_symbols / find_references / search_files stay usable on real repos
// (otherwise they scan node_modules etc. and return mostly noise).
const DEFAULT_EXCLUDE_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", "coverage",
]);

// Types
export interface FileEdit {
  oldText: string;
  newText: string;
  /** Replace every occurrence instead of requiring oldText to be unique. */
  replaceAll?: boolean;
}

/** Counts non-overlapping occurrences of needle in haystack. */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

export interface SearchResult {
  path: string;
  line: number;
  match: string;
}

/**
 * Normalizes line endings to \n
 */
function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/**
 * Creates a unified diff between original and modified content
 */
export function createUnifiedDiff(
  originalContent: string,
  newContent: string,
  filepath: string = "file"
): string {
  const normalizedOriginal = normalizeLineEndings(originalContent);
  const normalizedNew = normalizeLineEndings(newContent);

  return createTwoFilesPatch(
    filepath,
    filepath,
    normalizedOriginal,
    normalizedNew,
    "original",
    "modified"
  );
}

/**
 * Applies a series of edits to file content.
 * Supports dryRun to preview changes.
 */
export async function applyEdits(
  filePath: string,
  edits: FileEdit[],
  dryRun: boolean = false,
  signal?: AbortSignal
): Promise<string> {
  // Check for cancellation at the start
  if (signal?.aborted) {
    throw new Error("Operation cancelled");
  }
  const originalContent = await fs.readFile(filePath, "utf-8");
  let modifiedContent = normalizeLineEndings(originalContent);

  for (const edit of edits) {
    if (signal?.aborted) {
      throw new Error("Operation cancelled");
    }

    const normalizedOld = normalizeLineEndings(edit.oldText);
    const normalizedNew = normalizeLineEndings(edit.newText);
    const replaceAll = edit.replaceAll === true;

    if (modifiedContent.includes(normalizedOld)) {
      const occurrences = countOccurrences(modifiedContent, normalizedOld);
      if (occurrences > 1 && !replaceAll) {
        throw new Error(
          `Edit text is not unique — found ${occurrences} occurrences. Add surrounding context to make it unique, or set replaceAll:true.\n\n${edit.oldText}`
        );
      }
      modifiedContent = replaceAll
        ? modifiedContent.split(normalizedOld).join(normalizedNew)
        : modifiedContent.replace(normalizedOld, normalizedNew);
      continue;
    }

    // Try flexible line-by-line matching (ignore some whitespace differences).
    // Collect ALL matching windows first so we can reject ambiguous edits instead
    // of silently changing the first one.
    const oldLines = normalizedOld.split("\n");
    const contentLines = modifiedContent.split("\n");
    const matchStarts: number[] = [];

    for (let i = 0; i <= contentLines.length - oldLines.length; i++) {
      const potentialMatch = contentLines.slice(i, i + oldLines.length);
      const isMatch = oldLines.every((oldLine, j) => oldLine.trim() === potentialMatch[j].trim());
      if (isMatch) matchStarts.push(i);
    }

    if (matchStarts.length === 0) {
      throw new Error(`Could not find exact match for edit:\n${edit.oldText}`);
    }
    if (matchStarts.length > 1 && !replaceAll) {
      throw new Error(
        `Edit text is not unique — matched ${matchStarts.length} locations (whitespace-insensitive). Add surrounding context to make it unique, or set replaceAll:true.\n\n${edit.oldText}`
      );
    }

    // Apply from the bottom up so earlier indices stay valid when replaceAll edits
    // multiple windows.
    for (const i of [...matchStarts].reverse()) {
      const originalIndent = contentLines[i].match(/^\s*/)?.[0] || "";
      const newLines = normalizedNew.split("\n").map((line, j) => {
        if (j === 0) return originalIndent + line.trimStart();
        const oldIndent = oldLines[j]?.match(/^\s*/)?.[0] || "";
        const newIndent = line.match(/^\s*/)?.[0] || "";
        if (oldIndent && newIndent) {
          const relativeIndent = newIndent.length - oldIndent.length;
          return originalIndent + " ".repeat(Math.max(0, relativeIndent)) + line.trimStart();
        }
        return line;
      });
      contentLines.splice(i, oldLines.length, ...newLines);
    }
    modifiedContent = contentLines.join("\n");
  }

  const diff = createUnifiedDiff(originalContent, modifiedContent, filePath);

  if (!dryRun) {
    if (signal?.aborted) {
      throw new Error("Operation cancelled");
    }
    const tempPath = `${filePath}.${Date.now()}.tmp`;
    try {
      await fs.writeFile(tempPath, modifiedContent, "utf-8");
      await fs.rename(tempPath, filePath);
    } catch (error) {
      try {
        await fs.unlink(tempPath);
      } catch {}
      throw error;
    }
  }

  // Format diff nicely
  let numBackticks = 3;
  while (diff.includes("`".repeat(numBackticks))) {
    numBackticks++;
  }

  return `${"`".repeat(numBackticks)}diff\n${diff}${"`".repeat(numBackticks)}\n`;
}

export interface ReadOptions {
  head?: number;        // first N lines
  tail?: number;        // last N lines
  offset?: number;      // 1-based start line of a window
  limit?: number;       // number of lines from offset
  lineNumbers?: boolean; // prefix each line with "N\t"
}

export interface PatchResult {
  file: string;
  status: 'modified' | 'created' | 'deleted' | 'failed' | 'skipped';
  error?: string;
}

function stripAbPrefix(name: string): string {
  if (!name || name === '/dev/null') return name;
  return name.replace(/^[ab]\//, "");
}

/**
 * Applies a unified diff (possibly spanning multiple files, incl. create/delete)
 * atomically: every hunk is applied in memory first, and nothing is written
 * unless ALL files apply cleanly. dryRun reports what would happen.
 * Built on the `diff` package's parsePatch/applyPatch.
 */
export async function applyUnifiedPatch(
  patchText: string,
  options: { cwd?: string; dryRun?: boolean } = {}
): Promise<PatchResult[]> {
  const cwd = options.cwd || process.cwd();
  const dryRun = options.dryRun || false;

  const parsed = parsePatch(patchText);
  if (parsed.length === 0) {
    throw new Error("No file patches found in the provided diff.");
  }

  interface Plan { name: string; target: string; kind: 'write' | 'delete'; content?: string; }
  const plans: Plan[] = [];
  const results: PatchResult[] = [];
  let anyFailed = false;

  // Phase 1: resolve + apply in memory.
  for (const p of parsed) {
    const oldName = stripAbPrefix(p.oldFileName || "");
    const newName = stripAbPrefix(p.newFileName || "");
    const isCreate = p.oldFileName === "/dev/null";
    const isDelete = p.newFileName === "/dev/null";
    const name = isDelete ? oldName : (newName || oldName);

    if (!name || name === "/dev/null") {
      results.push({ file: "(unknown)", status: "failed", error: "Could not determine target file from patch header." });
      anyFailed = true;
      continue;
    }
    const target = path.resolve(cwd, name);

    if (isDelete) {
      plans.push({ name, target, kind: "delete" });
      continue;
    }

    let source = "";
    if (!isCreate) {
      try {
        source = await fs.readFile(target, "utf-8");
      } catch (e: any) {
        results.push({ file: name, status: "failed", error: `Cannot read ${name}: ${e.message}` });
        anyFailed = true;
        continue;
      }
    }

    const applied = applyPatch(source, p);
    if (applied === false) {
      results.push({ file: name, status: "failed", error: "Patch did not apply cleanly (context mismatch)." });
      anyFailed = true;
      continue;
    }
    plans.push({ name, target, kind: "write", content: applied as string });
  }

  // Atomic abort: if anything failed, write nothing and mark the rest skipped.
  if (anyFailed) {
    for (const pl of plans) {
      results.push({ file: pl.name, status: "skipped", error: "Aborted: another file in the patch failed to apply." });
    }
    return results;
  }

  // Phase 2: apply (unless dryRun).
  for (const pl of plans) {
    try {
      if (pl.kind === "delete") {
        if (!dryRun) await fs.rm(pl.target, { force: true });
        results.push({ file: pl.name, status: "deleted" });
      } else {
        const existed = await fs.access(pl.target).then(() => true).catch(() => false);
        if (!dryRun) {
          await fs.mkdir(path.dirname(pl.target), { recursive: true });
          await fs.writeFile(pl.target, pl.content ?? "", "utf-8");
        }
        results.push({ file: pl.name, status: existed ? "modified" : "created" });
      }
    } catch (err: any) {
      results.push({ file: pl.name, status: "failed", error: err?.message || "Failed to write" });
    }
  }
  return results;
}

/**
 * Reads a text file with optional head/tail, an offset/limit line window, and
 * optional line numbers — all of which help agents navigate large files.
 */
export async function readTextFile(
  filePath: string,
  options: ReadOptions = {}
): Promise<string> {
  const { head, tail, offset, limit, lineNumbers } = options;
  const content = await fs.readFile(filePath, "utf-8");

  if (head && tail) {
    throw new Error("Cannot specify both head and tail");
  }

  // No selection and no formatting → return the file verbatim (preserve bytes).
  if (!head && !tail && offset === undefined && limit === undefined && !lineNumbers) {
    return content;
  }

  const lines = content.split(/\r?\n/);
  let selected: string[];
  let startLine = 1; // 1-based line number of selected[0]

  if (offset !== undefined || limit !== undefined) {
    const start = Math.max(1, offset ?? 1);
    const end = limit !== undefined ? start + limit - 1 : lines.length;
    selected = lines.slice(start - 1, end);
    startLine = start;
  } else if (head) {
    selected = lines.slice(0, head);
  } else if (tail) {
    selected = lines.slice(-tail);
    startLine = Math.max(1, lines.length - tail + 1);
  } else {
    selected = lines;
  }

  if (lineNumbers) {
    return selected.map((line, i) => `${startLine + i}\t${line}`).join("\n");
  }
  return selected.join("\n");
}

/**
 * Writes content to a file (overwrites)
 */
export async function writeFileContent(filePath: string, content: string): Promise<void> {
  await fs.writeFile(filePath, content, "utf-8");
}

/**
 * Searches for a pattern in files recursively
 */
export async function searchFiles(
  rootPath: string,
  pattern: string,
  excludePatterns: string[] = []
): Promise<SearchResult[]> {
  const results: SearchResult[] = [];

  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory() && DEFAULT_EXCLUDE_DIRS.has(entry.name)) {
        continue;
      }

      const fullPath = path.join(dir, entry.name);
      const relativePath = path.relative(rootPath, fullPath);

      if (excludePatterns.some((pat) => minimatch(relativePath, pat))) {
        continue;
      }

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        try {
          const content = await fs.readFile(fullPath, "utf-8");
          const lines = content.split(/\r?\n/);

          lines.forEach((line, index) => {
            if (line.includes(pattern)) {
              results.push({
                path: fullPath,
                line: index + 1,
                match: line.trim(),
              });
            }
          });
        } catch {
          // Ignore unreadable files
        }
      }
    }
  }

  await walk(rootPath);
  return results;
}

export interface CodeSearchOptions {
  regex?: boolean;          // treat pattern as a regex (default: literal)
  ignoreCase?: boolean;
  contextLines?: number;    // include N lines of context around matches
  maxResults?: number;      // cap total results (default 500)
  excludePatterns?: string[];
}

export interface CodeSearchResult extends SearchResult {
  context?: boolean;        // true for context lines (not the match itself)
}

let _ripgrepPath: string | null | undefined = undefined;

const RIPGREP_CANDIDATES: string[] = [
  // Grok TUI vendored ripgrep (the one that comes with the Grok Build TUI)
  path.join(os.homedir(), ".grok", "vendor", "rg-15.0.0-x86_64-unknown-linux-musl"),
  path.join(os.homedir(), ".grok", "vendor", "rg"),
  // Common system / user locations
  "/usr/bin/rg",
  "/usr/local/bin/rg",
  path.join(os.homedir(), ".cargo", "bin", "rg"),
  path.join(os.homedir(), ".local", "bin", "rg"),
];

export async function getRipgrepPath(): Promise<string | null> {
  if (_ripgrepPath !== undefined) return _ripgrepPath;

  // 1. Check PATH (most common case)
  try {
    const { stdout } = await execAsync("command -v rg || which rg 2>/dev/null || echo ''", { timeout: 3000 });
    const p = stdout.trim();
    if (p && fsSync.existsSync(p)) {
      _ripgrepPath = p;
      return p;
    }
  } catch {}

  // 2. Check known candidate locations (especially the Grok vendor binary)
  for (const candidate of RIPGREP_CANDIDATES) {
    if (fsSync.existsSync(candidate)) {
      _ripgrepPath = candidate;
      return candidate;
    }
  }

  // 3. Dynamic scan of ~/.grok/vendor for any rg* binary (future-proof against version bumps)
  try {
    const vendorDir = path.join(os.homedir(), ".grok", "vendor");
    const entries = await fs.readdir(vendorDir);
    for (const entry of entries) {
      if (entry.startsWith("rg")) {
        const full = path.join(vendorDir, entry);
        if (fsSync.existsSync(full)) {
          _ripgrepPath = full;
          return full;
        }
      }
    }
  } catch {}

  _ripgrepPath = null;
  return null;
}

async function ripgrepAvailable(): Promise<boolean> {
  return (await getRipgrepPath()) !== null;
}

/**
 * Searches file contents, preferring ripgrep (regex, .gitignore-aware, fast) and
 * falling back to the built-in substring walk when rg is unavailable. Returns the
 * engine used so callers can surface it.
 */
export async function codeSearch(
  rootPath: string,
  pattern: string,
  options: CodeSearchOptions = {}
): Promise<{ engine: "ripgrep" | "js"; results: CodeSearchResult[]; truncated: boolean }> {
  const maxResults = options.maxResults ?? 500;

  // The JS fallback only does literal substring matching, so it cannot honor
  // regex/context/ignoreCase — use it only when rg is missing.
  const rgPath = await getRipgrepPath();
  if (rgPath) {
    const args = ["--json", "--line-number"];
    if (options.ignoreCase) args.push("-i");
    if (!options.regex) args.push("-F"); // fixed-string (literal) by default
    if (options.contextLines && options.contextLines > 0) args.push("-C", String(options.contextLines));
    for (const ex of options.excludePatterns || []) args.push("-g", `!${ex}`);
    args.push("--", pattern, rootPath);

    try {
      const { stdout } = await execFileAsync(rgPath, args, { maxBuffer: 32 * 1024 * 1024 });
      const results: CodeSearchResult[] = [];
      let truncated = false;
      for (const line of stdout.split("\n")) {
        if (!line) continue;
        let obj: any;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj.type !== "match" && obj.type !== "context") continue;
        if (results.length >= maxResults) { truncated = true; break; }
        results.push({
          path: obj.data?.path?.text ?? "",
          line: obj.data?.line_number ?? 0,
          match: (obj.data?.lines?.text ?? "").replace(/\n$/, ""),
          ...(obj.type === "context" ? { context: true } : {}),
        });
      }
      return { engine: "ripgrep", results, truncated };
    } catch (err: any) {
      // rg exit code 1 = no matches (not an error)
      if (err?.code === 1) return { engine: "ripgrep", results: [], truncated: false };
      // any other failure → fall through to the JS engine
    }
  }

  const jsResults = await searchFiles(rootPath, pattern, options.excludePatterns || []);
  const truncated = jsResults.length > maxResults;
  return { engine: "js", results: jsResults.slice(0, maxResults), truncated };
}

// ============================================
// Additional Structured Filesystem Tools
// These complete the feature set so grok-terminal-mcp can serve as a
// full replacement for the official @modelcontextprotocol/server-filesystem
// in most development workflows.
// ============================================

export interface DirectoryEntry {
  name: string;
  type: 'file' | 'directory';
  size?: number;
}

/**
 * Lists the contents of a directory.
 * Returns a clean list of entries with optional size information.
 */
export async function listDirectory(
  dirPath: string,
  withSizes: boolean = false
): Promise<DirectoryEntry[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const result: DirectoryEntry[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    const item: DirectoryEntry = {
      name: entry.name,
      type: entry.isDirectory() ? 'directory' : 'file',
    };

    if (withSizes && !entry.isDirectory()) {
      try {
        const stats = await fs.stat(fullPath);
        item.size = stats.size;
      } catch {
        // Ignore stat errors for individual files
      }
    }

    result.push(item);
  }

  return result;
}

export interface TreeEntry {
  name: string;
  type: 'file' | 'directory';
  children?: TreeEntry[];
  truncated?: boolean;   // set when this directory was cut off by maxDepth/maxEntries
}

export interface DirectoryTreeOptions {
  excludePatterns?: string[];
  maxDepth?: number;     // default 8 — guards against very deep trees
  maxEntries?: number;   // default 5000 — guards against huge payloads
}

/**
 * Returns a recursive directory tree. Skips DEFAULT_EXCLUDE_DIRS (node_modules,
 * .git, …) and honors maxDepth/maxEntries so a call on a real repo root can't
 * blow up the response. Respects extra exclude patterns (glob, relative to root).
 */
export async function getDirectoryTree(
  dirPath: string,
  options: DirectoryTreeOptions = {}
): Promise<TreeEntry> {
  const excludePatterns = options.excludePatterns || [];
  const maxDepth = options.maxDepth ?? 8;
  const maxEntries = options.maxEntries ?? 5000;
  let count = 0;

  async function walk(currentPath: string, basePath: string, depth: number): Promise<TreeEntry> {
    const name = path.basename(currentPath);

    if (depth >= maxDepth) {
      return { name, type: 'directory', truncated: true };
    }

    const entries = await fs.readdir(currentPath, { withFileTypes: true });
    const children: TreeEntry[] = [];
    let cut = false;

    for (const entry of entries) {
      if (entry.isDirectory() && DEFAULT_EXCLUDE_DIRS.has(entry.name)) {
        continue;
      }

      const full = path.join(currentPath, entry.name);
      const rel = path.relative(basePath, full);

      if (excludePatterns.some((pat) => minimatch(rel, pat))) {
        continue;
      }

      if (count >= maxEntries) {
        cut = true;
        break;
      }
      count++;

      // Symlinks are reported as files (isDirectory() is false for the link
      // itself), so the walk never follows them — no symlink-cycle risk.
      if (entry.isDirectory()) {
        children.push(await walk(full, basePath, depth + 1));
      } else {
        children.push({ name: entry.name, type: 'file' });
      }
    }

    const node: TreeEntry = {
      name,
      type: 'directory',
      children: children.length > 0 ? children : undefined,
    };
    if (cut) node.truncated = true;
    return node;
  }

  return walk(dirPath, dirPath, 0);
}

/**
 * Creates a directory (and any missing parent directories).
 */
export async function createDirectory(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

/**
 * Moves or renames a file or directory.
 * Fails if destination already exists (consistent with many FS tools).
 */
export async function moveFile(source: string, destination: string): Promise<void> {
  const srcReal = await fs.realpath(source).catch(() => source);
  const dstReal = path.resolve(destination);

  if (srcReal === dstReal) {
    throw new Error("Source and destination are the same");
  }

  try {
    await fs.rename(source, destination);
  } catch (err: any) {
    // rename fails across filesystems/mounts (EXDEV) — fall back to copy + remove.
    if (err?.code === "EXDEV") {
      await fs.cp(source, destination, { recursive: true });
      await fs.rm(source, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

export interface FileInfo {
  path: string;
  type: 'file' | 'directory' | 'symlink' | 'other';
  size: number;
  created: string;
  modified: string;
  accessed: string;
  permissions: string;
}

/**
 * Returns detailed metadata about a file or directory.
 */
export async function getFileInfo(filePath: string): Promise<FileInfo> {
  const stats = await fs.stat(filePath);

  let type: FileInfo['type'] = 'other';
  if (stats.isFile()) type = 'file';
  else if (stats.isDirectory()) type = 'directory';
  else if (stats.isSymbolicLink()) type = 'symlink';

  return {
    path: filePath,
    type,
    size: stats.size,
    created: stats.birthtime.toISOString(),
    modified: stats.mtime.toISOString(),
    accessed: stats.atime.toISOString(),
    permissions: (stats.mode & 0o777).toString(8).padStart(3, '0'),
  };
}

export interface FindResult {
  path: string;
  type: 'file' | 'directory';
}

/**
 * Recursively finds files and directories matching a glob pattern.
 * This is the filename/glob counterpart to the existing content-based search_files.
 */
export async function findFiles(
  rootPath: string,
  pattern: string,
  excludePatterns: string[] = []
): Promise<FindResult[]> {
  const results: FindResult[] = [];

  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory() && DEFAULT_EXCLUDE_DIRS.has(entry.name)) {
        continue;
      }

      const fullPath = path.join(dir, entry.name);
      const relativePath = path.relative(rootPath, fullPath);

      if (excludePatterns.some((pat) => minimatch(relativePath, pat))) {
        continue;
      }

      const matches = minimatch(relativePath, pattern) || minimatch(entry.name, pattern);

      if (matches) {
        results.push({
          path: fullPath,
          type: entry.isDirectory() ? 'directory' : 'file',
        });
      }

      if (entry.isDirectory()) {
        await walk(fullPath);
      }
    }
  }

  await walk(rootPath);
  return results;
}

/**
 * Reads multiple files at once.
 * Returns content for each path. On error for a specific file, returns the error message instead of throwing.
 * This is much more efficient than calling read_text_file multiple times.
 */
export async function readMultipleFiles(
  paths: string[]
): Promise<Array<{ path: string; content?: string; error?: string }>> {
  const results = await Promise.all(
    paths.map(async (filePath) => {
      try {
        const content = await fs.readFile(filePath, "utf-8");
        return { path: filePath, content };
      } catch (err: any) {
        return {
          path: filePath,
          error: err?.message || "Failed to read file",
        };
      }
    })
  );

  return results;
}

/**
 * Reads a JSON file and parses it.
 */
export async function readJsonFile(filePath: string): Promise<any> {
  const content = await fs.readFile(filePath, "utf-8");
  return JSON.parse(content);
}

/**
 * Writes data as pretty-printed JSON to a file.
 */
export async function writeJsonFile(filePath: string, data: any, pretty: boolean = true): Promise<void> {
  const content = pretty
    ? JSON.stringify(data, null, 2)
    : JSON.stringify(data);
  await fs.writeFile(filePath, content, "utf-8");
}

