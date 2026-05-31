# grok-terminal-mcp

A production-quality terminal **MCP server** for Grok (and any other MCP client). Built with the
official [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk).

It gives an AI agent a single, well-rounded toolbox for software work: run commands, manage
long-running processes (with stdin, env, and reliable tree-kill), structured file editing, git,
HTTP, project shortcuts, and lightweight project-orchestration helpers — all configurable per
project via `.grok-terminal.json`.

> **Security, honestly stated:** the allowlist/blocklist is a **soft guardrail, not a sandbox.**
> In the default `shell` mode commands run through a shell, so the allowlist constrains the
> *intent* but cannot fully prevent a determined chain (e.g. `bash -c "…"`). For a meaningfully
> stronger boundary, opt into `securityMode: "strict"` and/or `requireApprovalFor` (see below).
> Run this only against workspaces and commands you trust.

## Install

```bash
npm install -g grok-terminal-mcp
# or run directly
npx grok-terminal-mcp
```

Requires Node.js ≥ 20.

### Register with an MCP client

```json
{
  "mcpServers": {
    "terminal": {
      "command": "npx",
      "args": ["-y", "grok-terminal-mcp", "--root", "/path/to/your/project"]
    }
  }
}
```

CLI flags: `--root <dir>` (project root), `--config <path>` (explicit config file),
`--debug` (verbose logging), `--version`, `--help`.

## Configuration

Create a `.grok-terminal.json` in your project root (the server searches upward from `--root`,
then falls back to `~/.grok-terminal.json`, then built-in defaults). See
[`.grok-terminal.example.json`](./.grok-terminal.example.json).

| Key | Meaning |
| --- | --- |
| `allowedCommands` | Base command names the agent may run (merged with defaults). |
| `blockedPatterns` | Substrings that are always rejected (soft blocklist). |
| `securityMode` | `"shell"` (default) or `"strict"`. Strict rejects shell metacharacters (`; & \| < > $ \` () {}` and newlines) so a command can't be chained past the allowlist. |
| `requireApprovalFor` | Patterns whose commands are blocked unless the caller passes `confirm: true`. |
| `projectShortcuts` | Named shortcuts, e.g. `"build": "npm run build"`. |
| `maxOutputBytes` | Output truncation budget for one-shot commands. |
| `defaultTimeoutMs` | Default command timeout. |
| `allowRemoteMcpConnections` | Allow connecting to non-localhost MCP servers. |
| `projectOrchestration` | Optional: narrow-scope rules, memory, and the opt-in `agentSelfEditing` policy. |

### Security modes at a glance

```jsonc
{
  "securityMode": "strict",            // argv-style: no chaining/pipes/subshells
  "requireApprovalFor": ["rm", "git push", "docker"]
}
```

- **`shell` (default):** backwards-compatible; pipelines and `&&`/`;` work. Allowlist is advisory.
- **`strict`:** shell metacharacters are rejected, so the allowlist actually bounds what runs.
- **`requireApprovalFor`:** matching commands return a "needs confirmation" error until re-issued
  with `confirm: true` — a deliberate gate for dangerous actions.

## Tools

**Terminal & processes**
`run_command`, `start_process`, `list_processes`, `read_process_output`,
`write_process_stdin`, `kill_process`
— one-shot and background execution. `run_command`/`start_process` accept `cwd`, `env`, and
`confirm`; background processes support stdin, per-command env, and **tree-kill** (the whole
process group, so dev servers don't get orphaned).

**Persistent shell sessions**
`shell_start`, `shell_run`, `shell_list`, `shell_close`
— a stateful shell where `cwd`, env, activated virtualenvs and shell state **persist across
commands** (e.g. `cd build` then `make`). Full shell syntax (pipes, `&&`, …) is allowed; as a power
tool these bypass the first-token allowlist, but `blockedPatterns` + `requireApprovalFor` still apply.

**Project shortcuts & status**
`run_build`, `run_check_fast`, `run_verify_all`, `run_script`, `list_scripts`, `quick_check`,
`project_info`, `deps_outdated`, `dev_status`, `start_dev_session`

**Files**
`read_text_file`, `read_multiple_files`, `write_file`, `edit_file`, `apply_patch`, `search_files`,
`find_files`, `list_directory`, `directory_tree`, `create_directory`, `move_file`, `get_file_info`,
`read_json`, `write_json`
— `read_text_file` supports `head`/`tail`, an `offset`/`limit` line window and `lineNumbers`;
`edit_file` does targeted replacements with dry-run and **rejects ambiguous (non-unique) `oldText`**
unless `replaceAll` is set; `apply_patch` applies a git-style unified diff across multiple files
**atomically** (incl. create/delete, with `dryRun`); `search_files` uses **ripgrep** when available
(regex, `ignoreCase`, `contextLines`, `.gitignore`-aware) and falls back to a literal substring
search; `directory_tree` is bounded (`maxDepth`/`maxEntries`); recursive operations skip
`node_modules`/`.git`/`dist`/`build`/`.next`/`coverage` by default.

**Git**
`git_status`, `git_diff`, `git_log`, `git_show`, `git_commit`, `git_create_branch`, `git_push`

**Config & policy**
`get_config`, `reload_config`, `get_policy`

**HTTP**
`http_request`

**Runtimes / watch / apps**
`get_runtime_info`, `ensure_runtime`, `get_bun_info`, `ensure_bun`,
`start_watch`, `stop_watch`, `list_watches`, `find_executable`, `launch_app`, `is_app_running`

**Meta-MCP (connect to other MCP servers)**
`mcp_connect`, `mcp_connect_stdio`, `mcp_list`, `mcp_list_tools`, `mcp_call`, `mcp_disconnect`

**Blockbench / artifacts**
`find_blockbench`, `install_blockbench_plugin`, `build_and_install_blockbench_plugin`,
`get_blockbench_plugins_dir`, `list_blockbench_plugins`, `install_artifact`,
`find_common_plugins_dir`

**Project orchestration** (see [docs/project-orchestration.md](./docs/project-orchestration.md))
`create_narrow_agent_prompt`, `get_file_outline`, `search_symbols`, `suggest_narrow_next_tasks`,
`record_decision`, `list_decisions`, `query_project_memory`, `get_current_context`,
`find_references`, `get_blast_radius`

## Development

```bash
npm install
npm run build      # tsc -> dist/
npm test           # node --test
npm run dev        # tsx src/server.ts
```

## License

MIT © Marius Kamm
