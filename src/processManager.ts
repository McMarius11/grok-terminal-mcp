// Process Manager for grok-terminal-mcp
// Supports long-running / background processes with output buffering and pagination.

import { spawn, ChildProcess } from "child_process";
import { randomUUID } from "crypto";

interface ManagedProcess {
  id: string;
  command: string;
  cwd: string;
  child: ChildProcess;
  stdout: string;
  stderr: string;
  running: boolean;
  exitCode: number | null;
  startedAt: number;
}

class ProcessManager {
  private processes = new Map<string, ManagedProcess>();
  private readonly MAX_BUFFER = 5 * 1024 * 1024; // 5 MB per stream
  private readonly MAX_PROCESSES = 50;            // cap on concurrently tracked processes

  constructor() {
    // Periodically drop finished processes so the map can't grow unbounded.
    // unref() so this timer never keeps the event loop (and thus the server) alive.
    const timer = setInterval(() => this.cleanup(), 60_000);
    if (typeof timer.unref === "function") timer.unref();
  }

  start(command: string, options: { cwd?: string; env?: Record<string, string> } = {}): string {
    // Reclaim finished slots first, then enforce the cap on still-running ones.
    this.cleanup();
    const running = Array.from(this.processes.values()).filter((p) => p.running).length;
    if (running >= this.MAX_PROCESSES) {
      throw new Error(
        `Process limit reached (${this.MAX_PROCESSES} running). Kill or wait for existing processes before starting new ones.`
      );
    }

    const cwd = options.cwd || process.cwd();
    const id = randomUUID();

    const child = spawn(command, [], {
      cwd,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      // detached:true makes the child a process-group leader so we can later
      // signal the whole tree (shell + its grandchildren, e.g. dev servers)
      // via process.kill(-pid) instead of only killing the shell.
      detached: true,
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });

    const proc: ManagedProcess = {
      id,
      command,
      cwd,
      child,
      stdout: "",
      stderr: "",
      running: true,
      exitCode: null,
      startedAt: Date.now(),
    };

    child.stdout?.on("data", (data: Buffer) => {
      proc.stdout += data.toString();
      if (proc.stdout.length > this.MAX_BUFFER) {
        proc.stdout = proc.stdout.slice(-this.MAX_BUFFER);
      }
    });

    child.stderr?.on("data", (data: Buffer) => {
      proc.stderr += data.toString();
      if (proc.stderr.length > this.MAX_BUFFER) {
        proc.stderr = proc.stderr.slice(-this.MAX_BUFFER);
      }
    });

    child.on("close", (code) => {
      proc.running = false;
      proc.exitCode = code;
    });

    child.on("error", (err) => {
      proc.running = false;
      proc.stderr += `\n[Process Error] ${err.message}`;
    });

    this.processes.set(id, proc);
    return id;
  }

  list() {
    return Array.from(this.processes.values()).map((p) => ({
      id: p.id,
      command: p.command,
      cwd: p.cwd,
      running: p.running,
      exitCode: p.exitCode,
      startedAt: p.startedAt,
      runtimeMs: Date.now() - p.startedAt,
    }));
  }

  readOutput(
    id: string,
    options: { offset?: number; length?: number } = {}
  ) {
    const { offset = 0, length = 50000 } = options;
    const p = this.processes.get(id);
    if (!p) {
      return { error: "Process not found" };
    }

    return {
      id: p.id,
      running: p.running,
      exitCode: p.exitCode,
      stdout: p.stdout.slice(offset, offset + length),
      stderr: p.stderr.slice(offset, offset + length),
      stdoutLength: p.stdout.length,
      stderrLength: p.stderr.length,
    };
  }

  /**
   * Write data to a running process's stdin (e.g. to answer an interactive prompt).
   * If eof is true, the stream is closed afterwards (sends EOF).
   */
  writeStdin(id: string, data: string, eof: boolean = false) {
    const p = this.processes.get(id);
    if (!p) {
      return { success: false, error: "Process not found" };
    }
    if (!p.running) {
      return { success: false, error: "Process is not running" };
    }
    if (!p.child.stdin || p.child.stdin.destroyed) {
      return { success: false, error: "Process stdin is not writable" };
    }
    try {
      p.child.stdin.write(data);
      if (eof) p.child.stdin.end();
      return { success: true, eof };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  kill(id: string, signal: string = "SIGTERM") {
    const p = this.processes.get(id);
    if (!p || !p.running) {
      return { success: false, error: "Process not running or not found" };
    }

    try {
      // Kill the entire process group (negative pid). Because the child was
      // spawned detached, its pid is the group id, so this reaches grandchildren
      // such as the actual dev server behind the shell.
      if (p.child.pid) {
        try {
          process.kill(-p.child.pid, signal as NodeJS.Signals);
        } catch {
          // Fallback: group kill not available (e.g. group already gone) — signal
          // the direct child instead.
          p.child.kill(signal as NodeJS.Signals);
        }
      } else {
        p.child.kill(signal as NodeJS.Signals);
      }
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  // Terminate every still-running process. Called on server shutdown so that
  // detached process groups (used for tree-kill) don't outlive the MCP server.
  killAll(signal: string = "SIGTERM") {
    let killed = 0;
    for (const p of this.processes.values()) {
      if (p.running) {
        const r = this.kill(p.id, signal);
        if (r.success) killed++;
      }
    }
    return { killed };
  }

  // Optional: Cleanup finished processes (can be called periodically)
  cleanup() {
    for (const [id, p] of this.processes) {
      if (!p.running) {
        this.processes.delete(id);
      }
    }
  }
}

export const processManager = new ProcessManager();