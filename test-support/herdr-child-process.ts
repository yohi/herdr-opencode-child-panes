import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn } from "node:child_process";

/** Spawns a detached Node process that runs the given ESM script. */
export function spawnNodeScript(script: string): ChildProcessWithoutNullStreams {
  return spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/** Resolves with the first stdout chunk, or rejects when the child errors or exits. */
export function readFirstStdout(
  child: ChildProcessWithoutNullStreams,
  describeExit: (code: number | undefined) => string,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    child.stdout.once("data", (data: Buffer) => resolve(data.toString()));
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(describeExit(code))));
  });
}
