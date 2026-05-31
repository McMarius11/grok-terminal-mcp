# Changelog

All notable changes to grok-terminal-mcp will be documented in this file.

## [0.9.0] - 2026-05-31
### Added
- **`apply_patch`** — apply a git-style unified diff across one or more files (incl. create/delete) **atomically**: nothing is written unless every file applies cleanly. `dryRun` reports the plan.

### Changed
- **`directory_tree` is now bounded** — skips `node_modules`/`.git`/`dist`/`build`/`.next`/`coverage` and is capped by `maxDepth` (8) and `maxEntries` (5000); truncated branches are flagged with `truncated:true`. Previously it could return an entire repo (incl. node_modules) as one huge payload.

## [0.8.0] - 2026-05-31
### Added
- **Persistent shell sessions** — `shell_start`, `shell_run`, `shell_list`, `shell_close`. State (cwd, env, activated venvs) persists across `shell_run` calls — the big missing piece for real build workflows. Exit code + completion detected via a per-run marker; runs serialized per session.
- **ripgrep-backed `search_files`** — regex, case-insensitivity, context lines, `.gitignore`-aware, result cap; falls back to literal substring search when `rg` is absent. Reports the engine used.
- **`read_text_file` window + line numbers** — `offset`/`limit` line range and `lineNumbers` for navigating large files.
- **`edit_file` `replaceAll`** option.

### Fixed
- **edit_file no longer edits the wrong location** — non-unique `oldText` is rejected as ambiguous (exact and whitespace-insensitive) unless `replaceAll` is set.
- **Shutdown no longer leaks processes** — `processManager.killAll()` + shell-session `closeAll()` run on SIGINT/SIGTERM, so detached process groups don't outlive the server.
- **`move_file` across filesystems** — EXDEV falls back to copy + remove.

## [0.7.0] - 2026-05-31
### Added
- **Per-command environment variables** — `run_command` and `start_process` accept an optional `env` map.
- **stdin for background processes** — new `write_process_stdin` tool to answer interactive prompts.
- **Opt-in `securityMode: "strict"`** — rejects shell metacharacters so commands can't be chained past the allowlist (default `shell` mode unchanged).
- **`requireApprovalFor`** — patterns whose commands are blocked unless the caller passes `confirm: true`.
- **`get_policy` tool** — inspect the effective project-orchestration / self-editing policy.

### Fixed
- **Tree-kill** — `kill_process` now terminates the whole process group (dev servers were previously orphaned because only the shell was killed).
- **Process leak** — finished processes are now reclaimed via a periodic cleanup + a concurrency cap.
- **Version drift** — version is read from `package.json` at runtime (server reported `0.5.0` while the package was `0.6.0`); `--version` now prints correctly.
- **projectOrchestration policy was never wired** — `enhanceWithOrchestrationPolicy` is now applied in `loadConfig`, so user config (memory paths, `agentSelfEditing`, guardrails) actually takes effect; the previously-dead `GUARDRAILS_BLOCK` is injected into narrow prompts.
- Recursive file search now skips `node_modules`/`.git`/`dist`/`build`/`.next`/`coverage` by default.

### Docs
- Honest security model in `README.md` / `SECURITY.md` (allowlist is a soft guardrail, not a sandbox). Full README replacing the previous placeholder.

## [0.6.0] - 2026-05-25
### Added — High-Value Missing Features + Filesystem Completion
This release focuses on closing the remaining practical gaps so grok-terminal-mcp can serve as a **near-complete single development MCP**.

**New powerful tools:**
- `http_request` — Full-featured HTTP client (any method, JSON body, headers, timeout, structured response with auto JSON parsing). Perfect for API development and testing.
- `read_multiple_files` — Read many files in parallel (with per-file error handling).
- `git_log` + `git_show` — Structured, AI-friendly git history and commit inspection.
- `read_json` + `write_json` — Convenient typed JSON file handling.

**Filesystem completion** (from previous work in this cycle):
- `list_directory`, `directory_tree`, `create_directory`, `move_file`, `get_file_info`, `find_files`

These additions, together with the existing terminal, process management, git, and meta-MCP capabilities, make it realistic to run with just this one MCP for most software engineering work.

### Changed
- Version bumped to 0.6.0
- New dedicated `httpTools.ts` module
grok-terminal-mcp now contains a complete, high-quality set of structured filesystem operations. Combined with the existing powerful terminal, git, process, and meta-MCP tools, it can serve as a **single primary development MCP** for most projects.

New tools (all with clean structured JSON output):
- `list_directory` (with optional `withSizes`)
- `directory_tree` (recursive, with excludePatterns)
- `create_directory` (recursive)
- `move_file` (rename / move, with safety checks)
- `get_file_info` (size, timestamps, permissions, type)
- `find_files` (glob-based recursive search by name/path — complement to the existing content-based `search_files`)

All new tools follow the same patterns as the 0.4.0 file tools (good error handling, consistent output shapes).

With these additions, the vast majority of use cases covered by the official `@modelcontextprotocol/server-filesystem` are now available inside grok-terminal-mcp (often with better editing ergonomics via `edit_file` + `dryRun`).

### Changed
- Version bump preparation toward 0.6.0
- Updated fileTools attribution header (more functions now adapted from the official MIT-licensed filesystem server)

---

## [0.5.0] - 2026-05-25

### Added — Bun + Blockbench MCP Plugin Development Superpowers
The primary motivation for this release: give the AI (Grok + any MCP client) **complete autonomy** to develop, build, and install the companion [blockbench-mcp-plugin](https://github.com/McMarius11/blockbench-mcp-plugin) without manual intervention, even when Bun is not pre-installed on the machine.

- **Bun management** (new dedicated module):
  - `ensure_bun` — checks all standard locations + `BUN_INSTALL`; if missing, runs the *official* `bun.sh` installer in a fully controlled way (inside the MCP process, never exposed as raw user command). Respects timeouts.
  - `get_bun_info` — reports exact binary path, version, and detection source.
  - `getBunCommand()` helper used internally by other tools so `bun run ...` always works reliably.
- **Blockbench discovery & installation tools**:
  - `find_blockbench` — locates the Blockbench executable (AppImage, flatpak, native, macOS/Windows paths) and the canonical user plugins directory cross-platform.
  - `get_blockbench_plugins_dir` — returns (and auto-creates) the plugins folder.
  - `install_blockbench_plugin` — robust copy of `dist/mcp.js` (+ icon/about.md) into the plugins dir.
  - `build_and_install_blockbench_plugin` — **the killer one-shot**: ensures Bun → `bun run build` in your blockbench-mcp checkout → automatic install of the fresh artifact. Perfect after any source edit.
  - `list_blockbench_plugins` — quick verification of what landed in the plugins folder.
- Updated `detectPackageManager` to recognize the modern `bun.lock` (in addition to the legacy `bun.lockb`).
- Expanded default + example `allowedCommands` with `bun`, `curl`, `unzip`, `cp`, `mv`, `chmod` (safe for the new controlled workflows).
- Added ready-to-use projectShortcuts in the example config: `bb:build`, `bb:dev`, `bb:dev:watch`.
- Full documentation updates (README + this changelog).

These tools complement the domain-specific `blockbench-mcp-plugin` (silent ops, hot-reload via `install_plugin_from_path`, mesh/UV/workflow tools). Use both MCP servers together for maximum agentic power.

### Changed
- Version bumped to 0.5.0.
- Minor hardening of allowed commands for real-world dev (still fully user-configurable via `.grok-terminal.json`).

## [0.4.0] - 2026-05-24

### Added
- **General-purpose helpers** (work in any project, no config required):
  - `git_status`
  - `git_diff`
  - `list_scripts`
  - `run_script` (auto-detects npm/yarn/pnpm/bun)
  - `deps_outdated`
  - `project_info`
- **Structured file tools** (inspired by the official Filesystem MCP, to reduce need for separate MCPs):
  - `read_text_file` (with head/tail support)
  - `write_file`
  - `edit_file` (with `dryRun` + unified diff preview)
  - `search_files`
- Centralized `registerTool` helper for cleaner tool registration (reduces scattered `as any` casts)
- Improved tool call cancellation support (signal forwarding across most tools, including new file tools)
- Real working `reload_config` implementation
- `cancelled` flag in responses
- `.grok-terminal.example.json` for easy onboarding
- Significantly improved test coverage (now 29 tests, including file tools + cancellation)

### Changed
- Better output truncation with head+tail + clear `truncated` + `totalBytes` information
- Much improved error messages and tips
- Tool is positioned as a general-purpose terminal MCP (not tied to any specific project)

## [0.2.0] - 2026-05-24

### Added
- Full configuration system with `.grok-terminal.json` support
- Project shortcuts (e.g. `build`, `check:fast`, `verify:all`)
- `get_config` tool to inspect current settings
- `reload_config` tool (reload without restarting the MCP)
- Much better command logging (shows resolved shortcuts)
- Real `.grok-terminal.json` support with good defaults for any project
- Example config file (`.grok-terminal.example.json`)

### Changed
- Security model is now properly config-driven instead of overly permissive
- Improved documentation for both project use and standalone usage
- Stricter default allowed commands for better out-of-the-box security

### Fixed
- Better error messages when commands are blocked

## [0.1.0] - 2026-05-24

### Added
- Initial release
- Core tools: `run_command`, `start_process`, `list_processes`, `read_process_output`, `kill_process`
- Stable stdio MCP handshake optimized for Grok
- Basic directory jail + simple command filtering
- Background/long-running process support with output pagination
- `test-handshake.js` for debugging
- First documentation and Quickstart guide

Initial public standalone release.
