import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";

import { colorPrefix, createLinePrefixer } from "./prefix";
import type { ServiceSpec } from "./services";

const KILL_GRACE_MS = 5000;

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    // Negative pid: the whole process group, so the next/inngest grandchildren go too.
    process.kill(-child.pid, signal);
  } catch {
    // ESRCH: the process group is already gone.
  }
}

/**
 * Starts every service in its own process group with one prefixed, combined log stream. Ctrl+C
 * (SIGINT/SIGTERM) or the first service exiting stops every group this started. Never touches
 * Supabase.
 */
export function startServices(specs: ServiceSpec[], repoRoot: string): void {
  const width = Math.max(...specs.map((s) => s.name.length));
  const running = new Map<ChildProcess, ServiceSpec>();
  let shuttingDown = false;
  let exitCode = 0;
  let killTimer: NodeJS.Timeout | undefined;

  const stopAll = (signal: NodeJS.Signals) => {
    for (const child of running.keys()) killGroup(child, signal);
  };

  const shutdown = (code: number) => {
    if (shuttingDown) {
      // A second Ctrl+C: no more waiting.
      stopAll("SIGKILL");
      return;
    }
    shuttingDown = true;
    exitCode = code;
    stopAll("SIGINT");
    killTimer = setTimeout(() => stopAll("SIGKILL"), KILL_GRACE_MS);
    killTimer.unref();
  };

  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));

  for (const spec of specs) {
    const prefix = colorPrefix(spec.name, spec.color, width);
    const child = spawn(spec.command, spec.args, {
      cwd: path.join(repoRoot, spec.cwd),
      env: { ...process.env, ...spec.env, FORCE_COLOR: "1" },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    running.set(child, spec);

    const out = createLinePrefixer(prefix, (line) => process.stdout.write(`${line}\n`));
    const err = createLinePrefixer(prefix, (line) => process.stderr.write(`${line}\n`));
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => out.push(chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => err.push(chunk));

    let finished = false;
    const finish = (code: number | null, reason: string) => {
      if (finished) return;
      finished = true;
      out.flush();
      err.flush();
      running.delete(child);
      if (!shuttingDown) {
        process.stderr.write(`${prefix} ${reason}; stopping the others\n`);
        shutdown(code ?? 1);
      }
      if (running.size === 0) {
        if (killTimer) clearTimeout(killTimer);
        process.exit(exitCode);
      }
    };

    child.on("error", (error) => finish(1, `failed to start (${error.message})`));
    child.on("close", (code, signal) =>
      finish(code, `exited (code ${code ?? signal ?? "unknown"})`),
    );
  }
}
