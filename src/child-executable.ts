import { type ChildProcess, spawn } from "node:child_process";
import { readlink, stat } from "node:fs/promises";

/**
 * Execution-target selection for the credential-carrying Passive Child spawn.
 *
 * The trusted identity is the kernel-attested executable image of the already
 * authenticated service process (`/proc/<pid>/exe`): the launcher verified that
 * process's pid, version and canonical URL over the authenticated API before
 * asking for an executable. Resolving the image through the kernel bypasses
 * PATH candidates, wrappers, symlinks and interpreter indirection. A
 * credential-free version probe re-checks the image against the verified
 * service version before any credential exists, and a post-spawn kernel image
 * check re-binds the spawned target to the verified one. Any doubt keeps the
 * Child unlaunched. This is deliberately not a general OS-level executable
 * integrity guarantee; the window between verification and spawn remains a
 * documented residual risk.
 */

export interface VerifiedServiceExecution {
  readonly pid: number;
  readonly version: string;
}

export interface ChildExecutableDeps {
  readonly readExecutableImage: (pid: number) => Promise<string | undefined>;
  readonly inspectExecutableFile: (
    executable: string,
  ) => Promise<{ isFile: boolean; executableBits: boolean } | undefined>;
  readonly reportVersion: (
    executable: string,
    environment: Record<string, string>,
  ) => Promise<string | undefined>;
}

/** Minimal, credential-free environment for the compatibility probe. */
const PROBE_ENV_KEYS = ["PATH", "HOME"] as const;
const PROBE_TIMEOUT_MS = 6_000;
const PROBE_OUTPUT_LIMIT_BYTES = 65_536;
const PROBE_IMAGE_LIMIT_BYTES = 4_096;
const SPAWNED_IMAGE_ATTEMPTS = 3;
const SPAWNED_IMAGE_RETRY_DELAY_MS = 40;

export function buildProbeEnvironment(parent: Readonly<NodeJS.ProcessEnv>): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of PROBE_ENV_KEYS) {
    const value = parent[key];
    if (typeof value === "string" && value.length > 0) environment[key] = value;
  }
  return environment;
}

/** Absolute, control-character-free path; the only spawnable command shape. */
export function isSpawnableExecutablePath(candidate: string): boolean {
  if (!candidate.startsWith("/")) return false;
  for (const character of candidate) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function containsVersionToken(output: string, version: string): boolean {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^0-9A-Za-z.])v?${escaped}(?![0-9A-Za-z.-])`).test(output);
}

async function defaultReadExecutableImage(pid: number): Promise<string | undefined> {
  try {
    const image = await readlink(`/proc/${pid}/exe`);
    return image.length > 0 && Buffer.byteLength(image, "utf8") <= PROBE_IMAGE_LIMIT_BYTES
      ? image
      : undefined;
  } catch {
    return undefined;
  }
}

async function defaultInspectExecutableFile(
  executable: string,
): Promise<{ isFile: boolean; executableBits: boolean } | undefined> {
  try {
    const stats = await stat(executable);
    return { isFile: stats.isFile(), executableBits: (stats.mode & 0o111) !== 0 };
  } catch {
    return undefined;
  }
}

/** Probes the image version without credentials; the output is never logged. */
function defaultReportVersion(
  executable: string,
  environment: Record<string, string>,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    const finish = (outcome: string | undefined) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    const child = spawn(executable, ["--version"], {
      env: environment,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: PROBE_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (Buffer.byteLength(stdout, "utf8") < PROBE_OUTPUT_LIMIT_BYTES)
        stdout += chunk.toString("utf8");
    });
    child.once("error", () => finish(undefined));
    child.once("close", (code) => {
      finish(code === 0 ? stdout : undefined);
    });
  });
}

/** Selects the credential-carrying spawn target; absence denies the launch. */
export async function resolveVerifiedChildExecutable(input: {
  server: VerifiedServiceExecution;
  parentEnvironment: Readonly<NodeJS.ProcessEnv>;
  deps?: Partial<ChildExecutableDeps>;
}): Promise<string | undefined> {
  try {
    const readExecutableImage = input.deps?.readExecutableImage ?? defaultReadExecutableImage;
    const inspectExecutableFile = input.deps?.inspectExecutableFile ?? defaultInspectExecutableFile;
    const reportVersion = input.deps?.reportVersion ?? defaultReportVersion;
    const image = await readExecutableImage(input.server.pid);
    if (image === undefined || !isSpawnableExecutablePath(image)) return undefined;
    const file = await inspectExecutableFile(image);
    if (!file || !file.isFile || !file.executableBits) return undefined;
    const reported = await reportVersion(image, buildProbeEnvironment(input.parentEnvironment));
    if (reported === undefined || !containsVersionToken(reported, input.server.version))
      return undefined;
    return image;
  } catch {
    return undefined;
  }
}

export type SpawnedExecutableCheck = "match" | "mismatch" | "exited" | "unverifiable";

export function terminateUnverifiedChild(
  child: Pick<ChildProcess, "kill">,
  check: SpawnedExecutableCheck,
): boolean {
  if (check !== "mismatch" && check !== "unverifiable") return false;
  child.kill("SIGKILL");
  return true;
}

export interface SpawnedExecutableDeps {
  readonly readExecutableImage: (pid: number) => Promise<string>;
  readonly delay: (ms: number) => Promise<void>;
  readonly attempts: number;
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

/** Re-binds the spawned child to the verified executable; mismatch or uncertainty is fatal. */
export async function verifySpawnedExecutable(
  child: Pick<ChildProcess, "pid">,
  expectedExecutable: string,
  deps?: Partial<SpawnedExecutableDeps>,
): Promise<SpawnedExecutableCheck> {
  const pid = child.pid;
  if (pid === undefined) return "exited";
  const readExecutableImage =
    deps?.readExecutableImage ?? ((target: number) => readlink(`/proc/${target}/exe`));
  const delay = deps?.delay ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const attempts = deps?.attempts ?? SPAWNED_IMAGE_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let image: string;
    try {
      image = await readExecutableImage(pid);
    } catch (error) {
      return hasErrorCode(error, "ENOENT") ? "exited" : "unverifiable";
    }
    if (image === expectedExecutable) return "match";
    if (attempt < attempts - 1) await delay(SPAWNED_IMAGE_RETRY_DELAY_MS);
  }
  return "mismatch";
}
