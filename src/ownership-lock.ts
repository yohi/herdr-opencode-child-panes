import { createHash } from "node:crypto";
import { createServer } from "node:net";

/**
 * This primitive only excludes another binder. It does not validate a server,
 * grant pane authority, or prove crash recovery. Callers must provide identities
 * independently verified via public APIs and must not use it as a mutation guard.
 */
export interface OwnershipLockKey {
  readonly server: {
    readonly pid: number;
    readonly version: string;
    readonly canonicalUrl: string;
  };
  readonly rootSessionId: string;
}

export interface OwnershipLock {
  isHeld(): boolean;
  release(): Promise<void>;
}

async function acquireSocketLock(digest: string): Promise<OwnershipLock | undefined> {
  const socket = createServer((connection) => connection.destroy());
  const bound = await new Promise<boolean>((resolve) => {
    socket.once("error", () => resolve(false));
    socket.listen(`\0herdr-opencode-${digest}`, () => resolve(true));
  });
  if (!bound) return undefined;
  let releasePromise: Promise<void> | undefined;
  return {
    isHeld(): boolean {
      return releasePromise === undefined && socket.listening;
    },
    release(): Promise<void> {
      releasePromise ??= new Promise<void>((resolve) => socket.close(() => resolve()));
      return releasePromise;
    },
  };
}

/**
 * Identity is derived only from the UID and root session. Callers cannot
 * fragment the shared recovery scope by varying marker directories; the
 * marker file location must instead be canonicalized by the ownership guard's
 * fixed recovery-root decision so a crashed owner's marker stays discoverable.
 */
export async function acquireRecoveryScopeLock(
  rootSessionId: string,
): Promise<OwnershipLock | undefined> {
  if (process.platform !== "linux" || typeof process.getuid !== "function" || !rootSessionId.trim())
    return;
  const digest = createHash("sha256")
    .update(JSON.stringify(["recovery", process.getuid(), rootSessionId]))
    .digest("hex");
  return acquireSocketLock(digest);
}

export async function acquireOwnershipLock(
  key: OwnershipLockKey,
): Promise<OwnershipLock | undefined> {
  if (
    process.platform !== "linux" ||
    typeof process.getuid !== "function" ||
    !Number.isSafeInteger(key.server.pid) ||
    key.server.pid <= 0 ||
    !key.server.version.trim() ||
    !key.rootSessionId.trim()
  ) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(key.server.canonicalUrl);
  } catch {
    return undefined;
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return undefined;
  }
  const digest = createHash("sha256")
    .update(
      // PID is scoped to this host. Omitting endpoint aliases makes
      // uncertain equivalence deny a second owner instead of permitting one.
      JSON.stringify([process.getuid(), key.server.pid, key.rootSessionId]),
    )
    .digest("hex");
  return acquireSocketLock(digest);
}
