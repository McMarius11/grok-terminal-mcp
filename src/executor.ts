// executor.ts
// Clean abstraction for executing shell commands (one-shot and background).
// This keeps the server.ts slim and makes execution logic easier to test / improve.

import { exec } from "child_process";
import { promisify } from "util";
import { processManager } from "./processManager.js";
import { isCommandAllowed, resolveCommand, isStrictModeViolation } from "./config.js";
import type { TerminalConfig } from "./config.js";

const execAsync = promisify(exec);

export interface ExecuteOptions {
  cwd?: string;
  timeout?: number;
  maxBuffer?: number;
  signal?: AbortSignal;   // Item 1: supports cancellation from MCP handler / client
  env?: Record<string, string>;   // extra env vars merged onto process.env
}

export interface ExecuteResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  command: string;
  cancelled?: boolean;
}

/**
 * Executes a command (after resolving shortcuts) with safety checks.
 */
export async function executeCommand(
  rawCommand: string,
  config: TerminalConfig,
  options: ExecuteOptions = {}
): Promise<ExecuteResult> {
  const resolvedCommand = resolveCommand(rawCommand, config);
  const check = isCommandAllowed(resolvedCommand, config);

  if (!check.allowed) {
    throw new Error(check.reason);
  }

  const strictViolation = isStrictModeViolation(resolvedCommand, config);
  if (strictViolation) {
    throw new Error(strictViolation);
  }

  const cwd = options.cwd || process.cwd();
  const timeout = options.timeout ?? config.defaultTimeoutMs;
  const maxBuffer = options.maxBuffer ?? 4 * 1024 * 1024;

  const start = Date.now();

  try {
    const result = await execAsync(resolvedCommand, {
      cwd,
      timeout,
      maxBuffer,
      signal: options.signal,
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });

    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: 0,
      durationMs: Date.now() - start,
      command: resolvedCommand,
    };
  } catch (err: any) {
    const isAbort = err.name === 'AbortError' || err.code === 'ABORT_ERR' || err.code === 'ERR_ABORTED';

    return {
      stdout: err.stdout || "",
      stderr: err.stderr || err.message || "",
      exitCode: isAbort ? 130 : (typeof err.code === "number" ? err.code : 1),   // 130 is conventional for SIGINT / cancelled
      durationMs: Date.now() - start,
      command: resolvedCommand,
      cancelled: isAbort,
    };
  }
}

/**
 * Starts a background process after resolving shortcuts and safety checks.
 */
export function startBackgroundProcess(
  rawCommand: string,
  config: TerminalConfig,
  options: { cwd?: string; env?: Record<string, string> } = {}
): string {
  const resolved = resolveCommand(rawCommand, config);
  const check = isCommandAllowed(resolved, config);

  if (!check.allowed) {
    throw new Error(check.reason);
  }

  const strictViolation = isStrictModeViolation(resolved, config);
  if (strictViolation) {
    throw new Error(strictViolation);
  }

  return processManager.start(resolved, { cwd: options.cwd, env: options.env });
}

// ============================================
// Output normalization for MCP responses (Item 2)
// Smart truncation: head + tail with newline snapping, always reports totals and a
// clear truncation marker + tip-ready flag.
// NOTE: the "maxBytes" budget is measured in JS string length (UTF-16 code units),
// which is an approximation of bytes — close enough for an output-size guardrail.
// ============================================

export interface TruncatedOutput {
  text: string;
  truncated: boolean;
  originalLength: number;
}

export function truncateOutput(text: string, maxBytes: number): TruncatedOutput {
  if (!text) {
    return { text: "", truncated: false, originalLength: 0 };
  }
  const len = text.length;
  if (len <= maxBytes) {
    return { text, truncated: false, originalLength: len };
  }

  // Allocate ~40% head / 40% tail of the budget for content (rest for marker)
  const headBudget = Math.max(2048, Math.floor(maxBytes * 0.38));
  const tailBudget = Math.max(2048, Math.floor(maxBytes * 0.38));

  let head = text.slice(0, headBudget);
  // Snap head to a reasonable newline (prefer last \n in the second half of head)
  const lastNl = head.lastIndexOf('\n');
  if (lastNl > Math.floor(headBudget * 0.55)) {
    head = head.slice(0, lastNl + 1);
  }

  let tail = text.slice(-tailBudget);
  // Snap tail start to first \n for clean continuation
  const firstNl = tail.indexOf('\n');
  if (firstNl > 0 && firstNl < Math.floor(tailBudget * 0.45)) {
    tail = tail.slice(firstNl + 1);
  }

  const marker = `\n\n[... TRUNCATED — original ${len} chars (~${Math.round(len / 1024)} KB). Use start_process + read_process_output with offset for full capture ...]\n\n`;
  const combined = head + marker + tail;

  return {
    text: combined,
    truncated: true,
    originalLength: len,
  };
}

export interface NormalizedMcpResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  truncated: boolean;
  totalBytes: { stdout: number; stderr: number };
  cancelled?: boolean;
}

/**
 * Normalizes an ExecuteResult for safe, informative MCP tool responses.
 * Applies smart truncation to both streams and produces the canonical shape
 * used by run_command and all helpers.
 */
export function normalizeForMcp(
  result: ExecuteResult,
  maxBytes: number
): NormalizedMcpResult {
  const out = truncateOutput(result.stdout, maxBytes);
  const err = truncateOutput(result.stderr, maxBytes);

  return {
    command: result.command,
    stdout: out.text,
    stderr: err.text,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    truncated: out.truncated || err.truncated,
    totalBytes: {
      stdout: out.originalLength,
      stderr: err.originalLength,
    },
    cancelled: result.cancelled || false,
  };
}