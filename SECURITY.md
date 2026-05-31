# Security Policy

## Security model (please read)

grok-terminal-mcp executes commands and edits files on the host on behalf of an AI agent.
Treat it like giving that agent a terminal in the configured directory.

- **The allowlist/blocklist is a soft guardrail, not a sandbox.** In the default `securityMode: "shell"`,
  commands run through a shell, so the `allowedCommands` check constrains intent but cannot fully
  prevent chaining (e.g. `bash -c "…"`, `node ; …`). `blockedPatterns` is plain substring matching
  and is easy to bypass — it stops honest mistakes, not a determined actor.
- **`securityMode: "strict"`** rejects shell metacharacters (`; & | < > $ \` () {}` and newlines),
  which makes the allowlist a meaningful boundary because commands can no longer be chained past it.
- **`requireApprovalFor`** blocks matching commands unless the caller explicitly passes `confirm: true`,
  giving a deliberate gate for dangerous actions (`rm`, `git push`, `docker`, …).
- **File tools are not path-jailed.** They operate on the paths they are given.

Recommendation: run only against workspaces you trust, keep `allowedCommands` tight, enable
`securityMode: "strict"` where you can, and use `requireApprovalFor` for destructive commands.

## Supported Versions

This project is still in active early development. Security issues will be addressed on a best-effort basis.

## Reporting a Vulnerability

If you discover a security vulnerability, please report it privately by opening a private security advisory on GitHub (preferred) or by contacting the maintainer directly.

Please do **not** create public issues for security vulnerabilities.

We will respond as quickly as possible.