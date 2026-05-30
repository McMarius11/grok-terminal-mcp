/**
 * projectOrchestrationTools.ts
 *
 * Generic "Project Intelligence & Agent Productivity" tools for grok-terminal-mcp.
 *
 * Purpose:
 *   Dramatically improve how AI agents (and humans) work on large, long-running,
 *   ambitious software projects by providing:
 *   - Strong encouragement of narrow scope (the #1 success factor)
 *   - Better code intelligence
 *   - Lightweight project memory / next-task suggestions
 *
 * All tools are **completely generic** — they work on any project with zero config,
 * while still playing nicely with .grok-terminal.json shortcuts and common conventions
 * (FEATURE_PARITY_TRACKER.md, agent-tools/NARROW_SCOPE_RULES.md, etc.).
 *
 * These are intended as a high-quality, maintainable addition to grok-terminal-mcp.
 */

import { z } from "zod";
import {
  readTextFile,
  searchFiles,
} from "./fileTools.js";
import { executeCommand } from "./executor.js";
import { logger } from "./logger.js";
import type { TerminalConfig } from "./config.js";

/**
 * Local copy of the canonical toolError shape used throughout grok-terminal-mcp.
 * This ensures consistent error responses without depending on internal server.ts exports.
 * Must stay in sync with the version in src/server.ts.
 */
function toolError(
  message: string,
  category: 'blocked' | 'timeout' | 'execution' | 'cancelled' | 'general' = 'general',
  extra: { command?: string; partialStdout?: string; partialStderr?: string; durationMs?: number } = {}
) {
  const baseTip = "\n\nTip: Use 'get_config' to see currently allowed commands and shortcuts.";
  let tip = baseTip;

  if (category === 'blocked') {
    tip = "\n\nThis command was blocked by the security policy. Use 'get_config' to inspect allowed commands.";
  } else if (category === 'timeout') {
    tip = "\n\nThe command timed out. Partial output included above if any. For long-running work use start_process + read_process_output (supports offset).";
  } else if (category === 'cancelled') {
    tip = "\n\nCommand was cancelled (client or timeout). Partial output returned. You can restart or inspect bg processes.";
  }

  const payload: any = {
    ok: false,
    error: message,
    category,
    tip: tip.trim(),
    command: extra.command || null,
    stdout: extra.partialStdout || "",
    stderr: extra.partialStderr || "",
    durationMs: extra.durationMs ?? 0,
    truncated: !!(extra.partialStdout || extra.partialStderr),
  };

  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    isError: true,
  };
}

const ROOT = process.cwd();

/**
 * Extended config to support projectOrchestration section (consumed by tools for
 * narrow scope rules, memory files, etc.). This keeps the module compatible with
 * the base TerminalConfig while documenting the optional extension.
 */
interface ProjectOrchestrationConfig {
  narrowScopeRulesPath?: string;
  memoryFiles?: string[];
}

interface ExtendedTerminalConfig extends TerminalConfig {
  projectOrchestration?: ProjectOrchestrationConfig;
}

/**
 * Helper: Read a project memory/tracking file if it exists.
 * Fixed to match actual readTextFile(filePath, headNumber?) API which returns string directly.
 */
async function tryReadProjectFile(filename: string): Promise<string | null> {
  try {
    const content = await readTextFile(filename, 200);
    return content || null;
  } catch {
    return null;
  }
}

/**
 * Registers the four Project Orchestration tools on the given MCP server instance.
 * Call this once during server startup from src/server.ts (best practice: in the
 * "General-purpose helpers" section alongside git_status, list_scripts, etc.).
 *
 * All tools are completely generic and safe.
 */
export function registerProjectOrchestrationTools(server: any, config: ExtendedTerminalConfig) {
  // ============================================
  // Tool 1: create_narrow_agent_prompt
  // ============================================
  server.registerTool(
    "create_narrow_agent_prompt",
    "Converts a high-level or vague task into a narrow, high-success-rate prompt. Dramatically reduces sub-agent 'doom loops' on large projects by enforcing proven narrow-scope discipline.",
    {
      highLevelTask: z.string().describe("The broad or vague task the agent should work on"),
      targetFile: z.string().optional().describe("The single primary file that should be modified (strongly recommended for best results)"),
      additionalConstraints: z.string().optional().describe("Any extra rules or context specific to this task"),
    },
    async (args) => {
      const { highLevelTask, targetFile, additionalConstraints } = args;

      // Try to load project-specific narrow scope rules (config-driven or convention-based)
      const rulesPath = config.projectOrchestration?.narrowScopeRulesPath || "agent-tools/NARROW_SCOPE_RULES.md";

      let rulesContent = 
        "Follow the principle of extreme narrow scope.\n" +
        "- Focus on ONE primary file when possible.\n" +
        "- Perform targeted exploration (read/search) on only the allowed files before editing.\n" +
        "- Explicitly list what you are NOT allowed to touch.\n" +
        "- Define clear, measurable success criteria in your final response.";

      const rulesFile = await tryReadProjectFile(rulesPath);
      if (rulesFile) {
        rulesContent = rulesFile;
      }

      const prompt = `You are executing a *very narrow micro-task*.

**Exact scope (do ONLY this, nothing more):**
Primary file: ${targetFile || "PLEASE SPECIFY A SINGLE PRIMARY FILE IN YOUR RESPONSE"}

High-level task:
${highLevelTask}

${additionalConstraints ? `Additional constraints:\n${additionalConstraints}\n\n` : ""}

Mandatory rules (non-negotiable):
${rulesContent}

**Success criteria** (you must address these clearly in your final report):
1. All changes are limited to the declared scope.
2. Build / type check / relevant validation passes cleanly.
3. The change works correctly for the stated goal.
4. No unintended side effects on related functionality.

First action (mandatory): Perform targeted reads and searches **only** on files inside the declared scope before making any edits.

Stay extremely narrow. Boring and precise prompts win on large projects.`;

      // Return the prompt in multiple convenient forms
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            prompt,                                    // Main field
            prompt_for_copy: prompt,                   // Explicit field for easy copy-paste
            _note: "Copy the value of 'prompt' or 'prompt_for_copy' when spawning a sub-agent."
          }, null, 2)
        }],
      };
    }
  );

  // ============================================
  // Tool 2: get_file_outline
  // ============================================
  server.registerTool(
    "get_file_outline",
    "Returns a clean, high-level structural outline of a source file (imports, exports, key functions, components, types). Extremely useful when working with large files.",
    {
      path: z.string().describe("Path to the file (relative to project root)"),
    },
    async ({ path }) => {
      try {
        // Fixed: readTextFile returns string directly (not {content})
        const content = await readTextFile(path);
        const lines = (content || "").split("\n");
        const outline: string[] = [];

        for (let i = 0; i < Math.min(lines.length, 400); i++) {
          const line = lines[i].trim();

          // Improved heuristics (better fidelity + coverage for modern TS/JS/React):
          // - top level decls + exports
          // - arrow functions (common for components/utils)
          // - rough React component detection (capitalized identifiers in const/func positions)
          const isSymbol =
            /^\s*(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|enum)\s/.test(line) ||
            /^\s*(export\s+)?(const|let|var)\s+[A-Za-z_$]/.test(line) ||
            /=\s*(async\s+)?\([^)]*\)\s*=>/.test(line) ||
            /=\s*(async\s+)?function\s*\(/.test(line) ||
            line.match(/^\s*(export\s+)?(const|let|var|function|class|interface|type|enum)\s/);

          if (isSymbol) {
            outline.push(`${i + 1}: ${line.substring(0, 130)}`);
          }
        }

        const summary = outline.length > 0
          ? outline.join("\n")
          : `File has ${lines.length} lines. No major top-level symbols detected in first 400 lines.`;

        return {
          content: [{ type: "text", text: JSON.stringify({ path, outline: summary }, null, 2) }],
        };
      } catch (err: any) {
        return toolError(err?.message || "Failed to read file", "execution");
      }
    }
  );

  // ============================================
  // Tool 3: search_symbols
  // ============================================
  server.registerTool(
    "search_symbols",
    "Symbol-aware search across the codebase (functions, components, types, classes, exports). Much more useful than raw grep when trying to understand architecture in large projects.",
    {
      query: z.string().describe("Symbol name or pattern to search for"),
      kind: z.enum(["function", "component", "type", "class", "export", "all"]).optional().describe("Filter results by symbol kind"),
      path: z.string().optional().describe("Limit search to a subdirectory (relative to project root)"),
    },
    async (args) => {
      const { query, kind = "all", path = "." } = args;

      // Always search for the raw query (searchFiles uses simple includes).
      // Post-filter client-side for kind to make the filter actually work (improved heuristic).
      // This is more robust than trying to embed regex in a substring search.
      try {
        const results = await searchFiles(path, query);

        let filtered = results;
        if (kind !== "all") {
          const k = kind;
          filtered = results.filter((r: any) => {
            const txt = r.match || "";
            if (k === "function") return /\b(function|=>)\b/.test(txt) || /async\s+/.test(txt);
            if (k === "class") return /\bclass\s+/.test(txt);
            if (k === "interface") return /\binterface\s+/.test(txt);
            if (k === "type") return /\btype\s+/.test(txt);
            if (k === "component") return /^[A-Z]/.test(txt.trim().replace(/^.*\b(const|let|var|function)\s+/, "")) || /<[A-Z][A-Za-z0-9_]*[>\s]/.test(txt);
            if (k === "export") return /\bexport\s+/.test(txt);
            return true;
          });
        }

        // Limit output for practicality (AI context is precious)
        const limited = filtered.slice(0, 40);

        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              query,
              kind,
              path,
              matches: limited,
              total: filtered.length,
              totalBeforeFilter: results.length,
              note: limited.length < filtered.length 
                ? "Results truncated for brevity. Use a more specific query or narrower path for more results." 
                : undefined,
            }, null, 2),
          }],
        };
      } catch (err: any) {
        return toolError(err?.message || "Search failed", "execution");
      }
    }
  );

  // ============================================
  // Tool 4: suggest_narrow_next_tasks
  // ============================================
  server.registerTool(
    "suggest_narrow_next_tasks",
    "Suggests 3–5 narrow, high-value next tasks based on current project state (git changes, common tracking files, etc.). Helps maintain momentum without scope creep on large projects.",
    {
      focusArea: z.string().optional().describe("Optional focus area (e.g. 'authentication', 'performance', 'wizard')"),
      maxSuggestions: z.number().optional().default(5).describe("Maximum number of suggestions to return"),
    },
    async (args) => {
      const { focusArea, maxSuggestions = 5 } = args;

      const suggestions: string[] = [];

      // Basic heuristics using existing tools (fixed: check exitCode for real success; consume config)
      try {
        const status = await executeCommand("git status --short -b", config, { cwd: ROOT, timeout: 10000 });
        if (status.exitCode === 0 && (status.stdout.includes("modified") || status.stdout.includes("new file"))) {
          suggestions.push("Review and clean up recent uncommitted changes (focus on one file at a time)");
        }
      } catch (err: any) {
        // Non-fatal — we can still give generic suggestions
        logger.debug?.(`suggest_narrow_next_tasks: git status failed: ${err?.message}`);
      }

      // Look for common tracking files (respect config if provided)
      const memoryFiles = config.projectOrchestration?.memoryFiles || ["FEATURE_PARITY_TRACKER.md"];
      for (const file of memoryFiles) {
        const content = await tryReadProjectFile(file);
        if (content && content.toLowerCase().includes("todo")) {
          suggestions.push(`Pick one concrete item from ${file} and implement it narrowly`);
          break;
        }
      }

      // Generic safe suggestions
      suggestions.push("Add or improve tests for the most recently changed file");
      suggestions.push("Improve documentation / comments in one complex file");
      if (focusArea) {
        suggestions.push(`Make a small, contained improvement in the area of "${focusArea}"`);
      }

      const finalSuggestions = suggestions.slice(0, maxSuggestions);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            focusArea: focusArea || "general",
            suggestions: finalSuggestions,
            note: "These are intentionally narrow suggestions. Choose one and use create_narrow_agent_prompt on it.",
          }, null, 2),
        }],
      };
    }
  );

  logger.info("Registered generic project orchestration tools (create_narrow_agent_prompt, get_file_outline, search_symbols, suggest_narrow_next_tasks)");
}
