import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerGeneration } from "./owner-generation.js";
import { acquireOwnershipLock } from "./ownership-lock.js";

export interface RootObservation {
  readonly server: {
    readonly pid: number;
    readonly version: string;
    readonly urls: readonly string[];
  };
  readonly route: string;
  readonly session: {
    readonly id: string;
    readonly created: number;
    readonly parent: string | null;
  };
  readonly pane: {
    readonly herdrSession: string;
    readonly socketPath: string;
    readonly paneId: string;
    readonly terminalId: string;
    readonly workspaceId: string;
    readonly tabId: string;
  };
  readonly passive: boolean;
}

/** Observation must come from the public server/session/router and Herdr APIs, not a cache. */
export type ObserveRoot = () => Promise<RootObservation | undefined>;

function identity(value: RootObservation | undefined): string | undefined {
  if (!value || value.passive || value.session.parent !== null || value.route !== value.session.id)
    return;
  const { server, pane, session } = value;
  if (
    !Number.isSafeInteger(server.pid) ||
    server.pid <= 0 ||
    !server.version ||
    !Number.isFinite(session.created)
  )
    return;
  if (
    ![
      session.id,
      pane.herdrSession,
      pane.socketPath,
      pane.paneId,
      pane.terminalId,
      pane.workspaceId,
      pane.tabId,
    ].every((x) => typeof x === "string" && x.trim())
  )
    return;
  try {
    const url = new URL(server.urls[0] ?? "");
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return;
    return JSON.stringify([
      server.pid,
      server.version,
      url.href,
      session.id,
      session.created,
      pane,
    ]);
  } catch {
    return;
  }
}

export async function acquireGuard(options: {
  readonly directory: string;
  readonly observe: ObserveRoot;
}) {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return;
  let observation: RootObservation | undefined;
  try {
    observation = await options.observe();
  } catch {
    return;
  }
  const expected = identity(observation);
  if (!observation || !expected) return;
  const lock = await acquireOwnershipLock({
    server: {
      pid: observation.server.pid,
      version: observation.server.version,
      canonicalUrl: observation.server.urls[0] ?? "",
    },
    rootSessionId: observation.session.id,
  });
  if (!lock) return;
  const ownedLock = lock;
  const generation = createOwnerGeneration();
  let inFlight = false;
  let dirty = false;
  let released = false;
  const digest = createHash("sha256")
    .update(JSON.stringify([process.getuid(), observation.session.id]))
    .digest("hex");
  const markerPath = join(options.directory, `${digest}.json`);
  try {
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(options.directory);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0
    )
      throw new Error("unsafe directory");
    try {
      await lstat(markerPath);
      throw new Error("unresolved marker");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    if (identity(await options.observe()) !== expected) throw new Error("identity changed");
  } catch {
    await lock.release();
    return;
  }
  async function validate(requestGeneration: string = generation.id): Promise<boolean> {
    if (requestGeneration !== generation.id) return false;
    if (released || !ownedLock.isHeld() || !generation.isCurrent(generation.id)) {
      generation.revoke();
      return false;
    }
    try {
      if (identity(await options.observe()) !== expected) throw new Error("identity changed");
      if (dirty) {
        const parsed: unknown = JSON.parse(await readFile(markerPath, "utf8"));
        if (JSON.stringify(parsed) !== JSON.stringify({ version: 1, generation: generation.id }))
          throw new Error("marker changed");
      } else {
        try {
          await lstat(markerPath);
          throw new Error("unexpected marker");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        }
      }
      return !released && ownedLock.isHeld() && generation.isCurrent(requestGeneration);
    } catch {
      generation.revoke();
      return false;
    }
  }
  return {
    markerPath,
    generation: generation.id,
    binding: structuredClone(observation),
    validate,
    async begin(): Promise<boolean> {
      if (inFlight) return false;
      inFlight = true;
      if (!(await validate())) {
        inFlight = false;
        return false;
      }
      if (dirty) return true;
      try {
        const file = await open(markerPath, "wx", 0o600);
        try {
          await file.writeFile(JSON.stringify({ version: 1, generation: generation.id }));
          await file.sync();
        } finally {
          await file.close();
        }
        const dir = await open(options.directory, "r");
        try {
          await dir.sync();
        } finally {
          await dir.close();
        }
        dirty = true;
        return true;
      } catch {
        inFlight = false;
        generation.revoke();
        return false;
      }
    },
    finishKnown(): void {
      inFlight = false;
    },
    finishUnknown(): void {
      inFlight = false;
      generation.revoke();
    },
    async release(): Promise<boolean> {
      if (inFlight) return false;
      if (!released) {
        released = true;
        generation.revoke();
        await lock.release();
      }
      return true;
    },
  };
}
