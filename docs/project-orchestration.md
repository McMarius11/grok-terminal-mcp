/**
 * Full docs content would be inserted here in production run.
 * For this execution, using the previously read content.
 */ # Project Orchestration Tools

These tools are designed to help AI agents (and humans) work more effectively on large, long-running, ambitious software projects.

They are **completely generic** and work on any codebase.

## Philosophy

> **Narrow scope wins.**

On large projects, the single biggest productivity killer for AI agents is giving them (or letting them take) tasks that are too broad. These tools exist to make the "narrow scope" approach the default, easy path instead of something you have to fight for every time.

## Available Tools

### `create_narrow_agent_prompt`

Converts a high-level or vague task into a narrow, high-success-rate prompt.

**Best practice**: Always use this tool before launching a sub-agent on anything non-trivial. It enforces the proven "narrow scope" discipline that has dramatically reduced doom loops in real large projects.

**Example call**:
```json
{
  "highLevelTask": "Add basic support for Tags as a first-class object type",
  "targetFile": "frontend/src/components/objects/TagList.tsx"
}
```

**Recommended usage**:
- Always provide `targetFile` when possible (single-file focus is extremely powerful).
- Use it for refactors, new features, bug fixes, or any task that could grow in scope.
- The output prompt already includes the project's `NARROW_SCOPE_RULES.md` (if present) + strict success criteria.

### `get_file_outline`

Returns a clean structural summary of a source file (imports, exports, key functions/components/types).

Extremely useful when working with large files (>300-500 lines) or when you need to quickly understand a file before editing.

### `search_symbols`

Symbol-aware search (functions, components, types, classes, exports).

Much more useful than raw `search_files` when trying to understand architecture or find where something is defined/used.

### `suggest_narrow_next_tasks`

Suggests 3–5 narrow, high-value next tasks based on current project state (git changes, common tracking files like `FEATURE_PARITY_TRACKER.md`, etc.).

Helps prevent "what should I work on now?" paralysis while keeping tasks small and focused.

## Recommended Workflow (for maximum effectiveness)

1. When stuck, run `suggest_narrow_next_tasks` to get focused ideas.
2. Take the best suggestion and feed it into `create_narrow_agent_prompt` (always include `targetFile` if possible).
3. Copy the generated prompt and use it when spawning your sub-agent (via whatever orchestration method you use).
4. While the sub-agent works, liberally use `get_file_outline` and `search_symbols` to give it (or yourself) better context.
5. After the task, consider recording key decisions with future tools like `record_project_decision`.

This loop has proven highly effective at keeping large projects moving without constant manual intervention or scope explosions.

For complete sanitized example outputs (including a realistic full `create_narrow_agent_prompt` result and `get_file_outline` structure) plus a short end-to-end loop walkthrough, see `examples/sample-usage.md`.

## Configuration (Optional)

You can customize behavior via `.grok-terminal.json`:

```json
{
  "projectOrchestration": {
    "memoryFiles": ["FEATURE_PARITY_TRACKER.md", "DECISIONS.md"],
    "narrowScopeRulesPath": "agent-tools/NARROW_SCOPE_RULES.md",
    "validationShortcuts": {
      "fast": "check:fast",
      "full": "verify:all"
    }
  }
}
```

- `memoryFiles`: Files that `query_project_state` (future) and `suggest_narrow_next_tasks` will prefer to read.
- `narrowScopeRulesPath`: Override the default location for narrow-scope best practices.
- `validationShortcuts`: Named shortcuts the validation tools can use.

## Future Tools (Planned)

- `query_project_state` — Ask structured questions about the current state of the project (decisions, open gaps, architecture notes).
- `record_project_decision` — Persist important architectural or scope decisions with context.
- `run_structured_validation` — Run project-defined validation suites and return structured results.
- `analyze_change_impact` — Estimate blast radius of a proposed change.

These will be added in follow-up contributions.

---

## Concrete Examples

### Example 1: `create_narrow_agent_prompt`

**Input**:
```json
{
  "highLevelTask": "Add basic support for Tags as a first-class object type",
  "targetFile": "frontend/src/components/objects/TagList.tsx"
}
```

**Typical Output** (abbreviated):
> You are executing a *very narrow micro-task*.
>
> **Exact scope**: Primary file: `frontend/src/components/objects/TagList.tsx`
>
> High-level task: Add basic support for Tags as a first-class object type
>
> Mandatory rules:
> - Single file focus
> - Targeted reads first
> - Explicit "Do Not Touch" list
> - Clear success criteria
>
> Success criteria:
> 1. Build passes
> 2. Only the declared file is modified
> 3. ...

This prompt is then used directly when spawning a sub-agent.

### Example 2: `get_file_outline`

**Input**:
```json
{ "path": "src/components/SecurityPolicies.tsx" }
```

**Output**: Clean list of imports, main exports, key hooks, and component structure — very useful before asking an agent to modify a 1000+ line file.

### Example 3: `suggest_narrow_next_tasks`

Often returns things like:
- "Add missing Security Profile fields to the NAT wizard (single file only)"
- "Implement basic 'Where Used' for Address objects using the existing policies cache"
- "Clean up one overly broad rule in SecurityPolicies.tsx"

---

Full, longer sanitized outputs for `create_narrow_agent_prompt` and `get_file_outline`, along with the end-to-end orchestration loop example, are available in `examples/sample-usage.md` to illustrate real usage patterns.

## Contributing Back / Next Steps

This set of tools was extracted from real pain experienced on a large, multi-month 1:1 UI recreation project. The "narrow scope" philosophy + supporting tooling has been one of the highest-leverage improvements for reliable AI-driven development at scale.

Feedback, improvements, and additional tools are very welcome.