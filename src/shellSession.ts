// shellSession.ts
// Persistent, stateful shell sessions. Unlike run_command (each call is isolated),
// a session keeps a long-lived shell so cwd, env, activated virtualenvs, and shell
// state persist across commands — important for real build workflows.
//
// Command completion is detected with a per-run end marker printed after the
// command, which also carries the exit code. Runs are serialized per session.

import { spawn, ChildProcess } from "child_process";
import { randomUUID } from "crypto";

interface ShellSession {
  id: string;
  shell: ChildProcess;
  cwd: string;
  stdoutBuf: string;
  stderrBuf: string;
  running: boolean;
  startedAt: number;
  queue: Promise<unknown>;
}

export interface ShellRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

function stripTrailingNewline(s: string): string {
  return s.replace(/\n$/, "");
}

class ShellSessionManager {
  private sessions = new Map<string, ShellSession>();
  private readonly MAX_SESSIONS = 20;
  private readonly MAX_BUFFER = 10 * 1024 * 1024;

  start(options: { cwd?: string; env?: Record<string, string>; shell?: string } = {}): string {
    this.reap();
    const running = Array.from(this.sessions.values()).filter((s) => s.running).length;
    if (running >= this.MAX_SESSIONS) {
      throw new Error(`Shell session limit reached (${this.MAX_SESSIONS}). Close existing sessions first.`);
    }

    const cwd = options.cwd || process.cwd();
    const shellBin = options.shell || process.env.SHELL || "bash";
    const id = randomUUID();

    const child = spawn(shellBin, [], {
      cwd,
      // detached: own process group so close() can tree-kill (matches processManager).
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });

    const session: ShellSession = {
      id,
      shell: child,
      cwd,
      stdoutBuf: "",
      stderrBuf: "",
      running: true,
      startedAt: Date.now(),
      queue: Promise.resolve(),
    };

    child.stdout?.on("data", (d: Buffer) => {
      session.stdoutBuf += d.toString();
      if (session.stdoutBuf.length > this.MAX_BUFFER) {
        session.stdoutBuf = session.stdoutBuf.slice(-this.MAX_BUFFER);
      }
    });
    child.stderr?.on("data", (d: Buffer) => {
      session.stderrBuf += d.toString();
      if (session.stderrBuf.length > this.MAX_BUFFER) {
        session.stderrBuf = session.stderrBuf.slice(-this.MAX_BUFFER);
      }
    });
    child.on("close", () => { session.running = false; });
    child.on("error", (err) => {
      session.running = false;
      session.stderrBuf += `\n[Shell Error] ${err.message}`;
    });

    this.sessions.set(id, session);
    return id;
  }

  /** Run a command in the session, resolving once it completes (serialized per session). */
  run(id: string, command: string, timeoutMs = 120000): Promise<ShellRunResult | { error: string }> {
    const s = this.sessions.get(id);
    if (!s) return Promise.resolve({ error: "Shell session not found" });
    if (!s.running || !s.shell.stdin || s.shell.stdin.destroyed) {
      return Promise.resolve({ error: "Shell session is not running" });
    }
    const result = s.queue.then(() => this.runOne(s, command, timeoutMs));
    // Keep the chain alive even if a run rejects (it shouldn't — runOne always resolves).
    s.queue = result.catch(() => undefined);
    return result;
  }

  private runOne(s: ShellSession, command: string, timeoutMs: number): Promise<ShellRunResult> {
    return new Promise<ShellRunResult>((resolve) => {
      const marker = `__GTM_END_${randomUUID().replace(/-/g, "")}__`;
      const stdoutStart = s.stdoutBuf.length;
      const stderrStart = s.stderrBuf.length;
      let settled = false;

      const finish = (timedOut: boolean) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(timer);

        const out = s.stdoutBuf.slice(stdoutStart);
        const markerIdx = out.indexOf(marker);
        let stdout: string;
        let exitCode: number | null = null;
        if (markerIdx !== -1) {
          stdout = out.slice(0, markerIdx);
          const after = out.slice(markerIdx + marker.length);
          const m = after.match(/^(\d+)/);
          exitCode = m ? parseInt(m[1], 10) : null;
        } else {
          stdout = out; // timed out before the marker appeared
        }
        const stderr = s.stderrBuf.slice(stderrStart);

        // Reset buffers between runs (sessions are serialized, so nothing else is
        // mid-capture). Keeps memory flat and offsets simple.
        s.stdoutBuf = "";
        s.stderrBuf = "";

        resolve({ stdout: stripTrailingNewline(stdout), stderr: stripTrailingNewline(stderr), exitCode, timedOut });
      };

      const timer = setTimeout(() => finish(true), timeoutMs);
      const poll = setInterval(() => {
        if (s.stdoutBuf.slice(stdoutStart).includes(marker)) finish(false);
      }, 25);

      // Write the command, then capture its exit code and print the end marker.
      // $? is captured immediately so it reflects the command, not the printf.
      s.shell.stdin!.write(`${command}\n__GTM_EC=$?; printf '${marker}%d\\n' "$__GTM_EC"\n`);
    });
  }

  list() {
    return Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      cwd: s.cwd,
      running: s.running,
      startedAt: s.startedAt,
      runtimeMs: Date.now() - s.startedAt,
    }));
  }

  close(id: string, signal: string = "SIGTERM") {
    const s = this.sessions.get(id);
    if (!s) return { success: false, error: "Shell session not found" };
    try {
      if (s.shell.pid) {
        try { process.kill(-s.shell.pid, signal as NodeJS.Signals); }
        catch { s.shell.kill(signal as NodeJS.Signals); }
      }
      s.running = false;
      this.sessions.delete(id);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** Close every session. Returns how many were closed. Used on server shutdown. */
  closeAll(signal: string = "SIGTERM"): number {
    let closed = 0;
    for (const id of Array.from(this.sessions.keys())) {
      if (this.close(id, signal).success) closed++;
    }
    return closed;
  }

  // Drop sessions whose shell has exited.
  private reap() {
    for (const [id, s] of this.sessions) {
      if (!s.running) this.sessions.delete(id);
    }
  }
}

export const shellSessionManager = new ShellSessionManager();
