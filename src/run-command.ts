import { spawn } from "node:child_process";

const MAX_OUTPUT_BYTES = 1_048_576;

/**
 * Runs a command and returns its standard output. A non-zero exit rejects with an
 * error that keeps `code` (the numeric exit code), `signal`, `killed`, `stdout` and
 * `stderr`: Herdr reports structured errors such as `pane_not_found` as JSON on
 * standard error with exit status 1, so both streams must survive the failure.
 */
export function runCommand(
  command: string,
  argv: readonly string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let killed = false;
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      action();
    };
    const child = spawn(command, [...argv], { stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < MAX_OUTPUT_BYTES)
        stdout += chunk.slice(0, MAX_OUTPUT_BYTES - stdout.length);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < MAX_OUTPUT_BYTES)
        stderr += chunk.slice(0, MAX_OUTPUT_BYTES - stderr.length);
    });
    child.once("error", (error) =>
      finish(() => reject(Object.assign(error, { stdout, stderr, killed }))),
    );
    // Settle only once the process has exited and both streams are drained, so no output is lost.
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let outDrained = false;
    let errDrained = false;
    const settle = () => {
      if (!exit || !outDrained || !errDrained) return;
      const { code, signal } = exit;
      finish(() => {
        if (code === 0 && !signal) return resolve(stdout);
        reject(
          Object.assign(new Error("command failed"), {
            code: code ?? undefined,
            signal: signal ?? null,
            killed,
            stdout,
            stderr,
          }),
        );
      });
    };
    for (const [stream, mark] of [
      [
        child.stdout,
        () => {
          outDrained = true;
        },
      ],
      [
        child.stderr,
        () => {
          errDrained = true;
        },
      ],
    ] as const) {
      stream.once("end", () => {
        mark();
        settle();
      });
      stream.once("close", () => {
        mark();
        settle();
      });
    }
    child.once("exit", (code, signal) => {
      exit = { code, signal };
      settle();
    });
  });
}
