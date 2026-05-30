# Core Editing Problem for Agents: Blocking Reliable Self-Improvement

## Observed Pain Point (Real Incident: Project Orchestration Tools Integration)

In May 2026, during integration of the Project Orchestration Tools (see `docs/project-orchestration.md`), a capable agent with full access to the grok-terminal MCP (edit_file, readTextFile, search_files, git, build, MCP server management, etc.) failed to reliably apply a minimal two-line change to `src/server.ts`.

The precise delta required (per the header comment in `registerProjectOrchestrationTools`):
- Add an import for the registration function from `./projectOrchestrationTools.js`.
- Call `registerProjectOrchestrationTools(server, currentConfig as any)` during server startup alongside other registrations.

The agent could explore (using targeted reads), compile, run servers, and perform git operations. It could not consistently succeed at the final narrow edit step using the existing `edit_file` tool.

This is the exact failure mode the orchestration tools were introduced to prevent.

## Root Causes (Grounded in Code)

**Security/Trust Model — `src/config.ts`**
- `TerminalConfig` interface, `DEFAULT_CONFIG` (lines 18–40), `loadConfig`, `mergeWithDefaults`, `isCommandAllowed` (122–144).
- Whitelist of `allowedCommands` + `blockedPatterns` applies *only* to shell execution via `resolveCommand` / `executeCommand`.
- No fields, no logic, and no `.grok-terminal.json` surface for "trusted editing operations", "agent self-modification of core MCP code", or file-specific edit policies. The model is binary at the command level.

**Low-Level Editing Engine — `src/fileTools.ts`**
- `applyEdits` (central symbol per repo outline) at lines 66–155:
  ```ts
  for (const edit of edits) {
    if (modifiedContent.includes(normalizedOld)) { replace... }
    else { trim-based line-by-line fallback... }
    if (!matchFound) throw new Error(`Could not find exact match for edit:\n${edit.oldText}`);
  }
  // ... temp+rename only on full success
  return formatted diff;
  ```
- `FileEdit` = `{oldText: string, newText: string}`.
- No anchor, block, line-range, or insertion primitives. Hard failure on any non-match. Sequential application.

**Tool Registration Surface — `src/server.ts`**
- `EditOperationSchema` / `EditFileSchema` (~643–652) and `"edit_file"` registration:
  ```ts
  registerTool("edit_file", "The most powerful file editing tool. ...", EditFileSchema, async (args) => {
    const result = await applyEdits(...);
    ...
  });
  ```
- `server.ts` contains a large number of similar `registerTool` / schema definitions (see `get_file_outline`: registerTool helper at 97, many constants around 598+). Stable, unique textual anchors for a 2-line "add import + registration call" are difficult to isolate without risk of over/under-matching.

**Philosophical Mismatch**
- The orchestration tools and their prompts mandate "First action (mandatory): Perform targeted reads and searches **only** on files inside the declared scope" and extreme narrowness.
- The editing primitives do not provide an equivalently narrow, verifiable, low-friction path for the final "make the tiny approved change" step.

## Connection to Project Orchestration Philosophy

The orchestration suite (`create_narrow_agent_prompt`, `get_file_outline`, `search_symbols`, `suggest_narrow_next_tasks`, plus planned tools) was extracted from real large-project pain to make narrow-scope the default. The integration task itself was a textbook narrow micro-task (primary file declared, explicit scope). That the agent wiring in these tools could not reliably edit the single required call site reveals a foundational gap: without better editing primitives, agents cannot even extend their own meta-tooling reliably. The "narrow wins" philosophy must apply to the editing layer itself.

## Concrete Implementable Proposals

**Proposal A: `apply_approved_diff` (new MCP tool)**

Zod-style schema:
```ts
const ApplyApprovedDiffSchema = z.object({
  path: z.string(),
  diff: z.string().describe("Minimal unified diff (git --no-color format); size-limited for safety"),
  dryRun: z.boolean().default(false),
});
```
Behavior: Size/safety validation → robust patch application (e.g. via diff lib + post-apply verification) → return applied diff or error. Ideal after agent proposes/review tiny diffs (from dryRun or construction).

**Proposal B: Anchor-Based Edit Primitives (new MCP tools + fileTools helpers)**

- `insert_after_unique_anchor`
  ```ts
  const InsertAfterAnchorSchema = z.object({
    path: z.string(),
    anchor: z.string().describe("Text that must appear exactly once"),
    content: z.string().describe("Content to insert immediately after the anchor"),
    dryRun: z.boolean().default(false),
  });
  ```
  Behavior: Locate anchor (error on 0 or >1 matches), insert after (indent-aware), atomic write or dry-run, return unified diff.

- `replace_unique_block`
  ```ts
  { path, startAnchor, endAnchor, newContent, dryRun }
  ```
  Replaces the inclusive region between two unique anchors.

These directly solve 80% of "add import + register call", "extend config list" patterns with minimal context.

**Proposal C: Mode-Extended edit_file (or companion `edit_file_precise`)**

Extend `EditOperationSchema` with optional `mode?: 'exact' | 'anchor-insert' | 'block-replace' | 'append'`, plus corresponding fields. Keeps backward compat while giving agents higher-signal options. Refactor `applyEdits` to dispatch internally.

**Proposal D: Agent Self-Editing Policy Extension in Config**

Extend `TerminalConfig` (and `.grok-terminal.example.json`):
```json
"agentSelfEditing": {
  "enabled": false,
  "maxLinesPerEdit": 40,
  "trustedAnchorMarkers": ["// PROJECT_ORCHESTRATION_REGISTER_HERE"]
}
```
Gates (or prefers) the new high-level primitives when editing the MCP's own sources. Evolves the existing security model with graduated trust for self-improvement.

## Prioritized Next Steps

1. (Docs) Finalize this document; add concrete before/after failing edit attempts vs. desired anchor flows to `docs/proposals-agent-editing.md`.
2. (Impl, high priority) Add pure, testable anchor helpers to `fileTools.ts`; register the 2–3 new MCP tools in `server.ts` following the exact `registerTool` + Zod Schema pattern used for `edit_file`.
3. (Surface) Update `edit_file` tool description to recommend the new primitives for common narrow cases. Add an integration test reproducing the orchestration wiring edit using only narrow prompts + new tools.
4. (Policy) Prototype Proposal D in config load/merge logic; default to disabled for safety.
5. (Validation) Re-execute the exact narrow "integrate orchestration tools" task end-to-end with a fresh agent session. Require strict scope adherence and 100% success on the `server.ts` delta using the improved primitives.

These changes will let agents (and humans) perform the tiny, high-confidence changes that large-project orchestration demands — including safe improvements to the orchestration layer itself.

(Kept focused and under 120 lines. All root causes and proposals derived from jCodemunch `get_file_outline`, `get_symbol_source`, `search_text`, `suggest_queries`, `plan_turn`, and `get_repo_outline` on the exact files and symbols named above.)
