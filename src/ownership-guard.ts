import { createHash } from "node:crypto";
import { link, lstat, mkdir, open, readFile, realpath, unlink } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createOwnerGeneration } from "./owner-generation.js";
import { acquireOwnershipLock, acquireRecoveryScopeLock } from "./ownership-lock.js";
import type { RuntimeDiagnostics } from "./runtime-diagnostics.js";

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

/** Must be obtained from authoritative Herdr inventory and operation reconciliation. */
export interface ShutdownEvidence {
  readonly source: "authoritative-herdr";
  readonly ownerGeneration: string;
  readonly serverPid: number;
  readonly rootSessionId: string;
  readonly rootIncarnation: number;
  readonly inventoryComplete: true;
  readonly outcomesReconciled: true;
  readonly remainingPanes: readonly string[];
  readonly unresolvedOperations: readonly string[];
}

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

function observationFailure(
  expected: RootObservation,
  current: RootObservation | undefined,
):
  | "server-mismatch"
  | "route-changed"
  | "session-mismatch"
  | "pane-mismatch"
  | "observation-unavailable" {
  if (!current || identity(current) === undefined) return "observation-unavailable";
  if (
    current.server.pid !== expected.server.pid ||
    current.server.version !== expected.server.version ||
    current.server.urls[0] !== expected.server.urls[0]
  )
    return "server-mismatch";
  if (current.route !== expected.route) return "route-changed";
  if (
    current.session.id !== expected.session.id ||
    current.session.created !== expected.session.created ||
    current.session.parent !== expected.session.parent
  )
    return "session-mismatch";
  if (
    current.pane.herdrSession !== expected.pane.herdrSession ||
    current.pane.socketPath !== expected.pane.socketPath ||
    current.pane.paneId !== expected.pane.paneId ||
    current.pane.terminalId !== expected.pane.terminalId ||
    current.pane.workspaceId !== expected.pane.workspaceId ||
    current.pane.tabId !== expected.pane.tabId ||
    current.passive !== expected.passive
  )
    return "pane-mismatch";
  return "observation-unavailable";
}

/**
 * Canonical recovery root derived from a passwd-home anchor. Environment
 * overrides such as XDG_STATE_HOME or HOME are deliberately not consulted:
 * a per-process difference could fragment the recovery scope and let a
 * crashed owner's unresolved marker be missed. Unresolvable anchors fail
 * closed so the guard is never acquired without a stable recovery scope.
 */
export function resolveRecoveryRoot(home: string | undefined): string | undefined {
  if (typeof home !== "string" || home === "" || home.trim() !== home || !home.startsWith("/"))
    return;
  return join(home, ".local", "state", "opencode-herdr-child-panes", "recovery");
}

function passwdHome(): string | undefined {
  try {
    return userInfo().homedir;
  } catch {
    return undefined;
  }
}

export async function acquireGuard(options: {
  readonly observe: ObserveRoot;
  readonly diagnostics?: RuntimeDiagnostics;
  /** Test-only anchor override isolating markers from the real passwd home; product code must omit it. */
  readonly recoveryHome?: string | undefined;
}) {
  if (process.platform !== "linux" || typeof process.getuid !== "function") {
    options.diagnostics?.record("ownership.guard", "owner-not-acquired");
    return;
  }
  let observation: RootObservation | undefined;
  try {
    observation = await options.observe();
  } catch {
    options.diagnostics?.record("root.observation", "unavailable");
    return;
  }
  const expected = identity(observation);
  if (!observation || !expected) {
    options.diagnostics?.record("ownership.guard", "owner-not-acquired");
    return;
  }
  const lockedBinding = structuredClone(observation);
  const recoveryRoot = resolveRecoveryRoot(options.recoveryHome ?? passwdHome());
  if (!recoveryRoot) {
    options.diagnostics?.record("ownership.guard", "owner-not-acquired");
    return;
  }
  let directory: string;
  try {
    await mkdir(recoveryRoot, { recursive: true, mode: 0o700 });
    const stat = await lstat(recoveryRoot);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0
    ) {
      options.diagnostics?.record("ownership.guard", "owner-not-acquired");
      return;
    }
    directory = await realpath(recoveryRoot);
  } catch {
    options.diagnostics?.record("ownership.guard", "owner-not-acquired");
    return;
  }
  const digest = createHash("sha256")
    .update(JSON.stringify([process.getuid(), observation.session.id]))
    .digest("hex");
  const markerPath = join(directory, `${digest}.json`);
  const recoveryLock = await acquireRecoveryScopeLock(observation.session.id);
  if (!recoveryLock) {
    options.diagnostics?.record("ownership.guard", "recovery-lock-denied");
    return;
  }
  options.diagnostics?.record("ownership.guard", "recovery-lock-acquired");
  const heldRecoveryLock = recoveryLock;
  const lock = await acquireOwnershipLock({
    server: {
      pid: observation.server.pid,
      version: observation.server.version,
      canonicalUrl: observation.server.urls[0] ?? "",
    },
    rootSessionId: observation.session.id,
  });
  if (!lock) {
    options.diagnostics?.record("ownership.guard", "owner-lock-denied");
    await recoveryLock.release();
    return;
  }
  options.diagnostics?.record("ownership.guard", "owner-lock-acquired");
  const ownedLock = lock;
  const generation = createOwnerGeneration();
  let inFlight = false;
  let queued = 0;
  let dirty = false;
  let released = false;
  let closing = false;
  let quarantined = false;
  let shuttingDown = false;
  let unsafeRelease = false;
  try {
    for (const path of [markerPath, `${markerPath}.clearing`]) {
      try {
        await lstat(path);
        options.diagnostics?.record("ownership.guard", "marker-present");
        throw new Error("unresolved marker");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    if (identity(await options.observe()) !== expected) throw new Error("identity changed");
  } catch {
    options.diagnostics?.record("ownership.guard", "owner-not-acquired");
    await lock.release();
    await recoveryLock.release();
    return;
  }
  options.diagnostics?.record("ownership.guard", "marker-absent");
  options.diagnostics?.record("ownership.guard", "owner-acquired");
  let validationRecorded = false;
  async function validate(requestGeneration: string = generation.id): Promise<boolean> {
    if (requestGeneration !== generation.id) {
      options.diagnostics?.record("ownership.validation", "generation-revoked");
      return false;
    }
    if (
      released ||
      !ownedLock.isHeld() ||
      !heldRecoveryLock.isHeld() ||
      !generation.isCurrent(generation.id)
    ) {
      generation.revoke();
      options.diagnostics?.record(
        "ownership.validation",
        !ownedLock.isHeld() || !heldRecoveryLock.isHeld() ? "lock-lost" : "generation-revoked",
      );
      return false;
    }
    let failure: string | undefined;
    try {
      const current = await options.observe();
      if (identity(current) !== expected) {
        failure = observationFailure(lockedBinding, current);
        throw new Error("identity changed");
      }
      if (dirty) {
        const parsed: unknown = JSON.parse(await readFile(markerPath, "utf8"));
        if (JSON.stringify(parsed) !== JSON.stringify({ version: 1, generation: generation.id })) {
          failure = "marker-changed";
          throw new Error("marker changed");
        }
      } else {
        try {
          await lstat(markerPath);
          failure = "marker-changed";
          throw new Error("unexpected marker");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            failure ??= "marker-changed";
            throw error;
          }
        }
      }
      const valid =
        !released &&
        ownedLock.isHeld() &&
        heldRecoveryLock.isHeld() &&
        generation.isCurrent(requestGeneration);
      if (valid && !validationRecorded) {
        validationRecorded = true;
        options.diagnostics?.record("ownership.validation", "valid");
      } else if (!valid) {
        options.diagnostics?.record("ownership.validation", "invalid");
      }
      return valid;
    } catch {
      generation.revoke();
      options.diagnostics?.record("ownership.validation", failure ?? "observation-unavailable");
      return false;
    }
  }
  return {
    markerPath,
    generation: generation.id,
    binding: structuredClone(lockedBinding),
    getBinding(): RootObservation {
      return structuredClone(lockedBinding);
    },
    validate,
    isAccepting(): boolean {
      return !closing && !released;
    },
    reserveRequest(): boolean {
      if (closing || released) return false;
      queued++;
      return true;
    },
    finishRequest(): void {
      queued--;
    },
    stopAccepting(): void {
      closing = true;
    },
    async begin(): Promise<boolean> {
      if (inFlight || closing) return false;
      inFlight = true;
      if (!(await validate()) || closing) {
        inFlight = false;
        return false;
      }
      if (dirty) return true;
      try {
        const file = await open(markerPath, "wx", 0o600);
        // From the successful exclusive create on, the marker exists on disk.
        // Record dirty immediately so a failed write or sync keeps the
        // dirty-marker invariant, leaves the marker in place and makes
        // shutdown report retained instead of a release that would hide the
        // unresolved marker.
        dirty = true;
        try {
          await file.writeFile(JSON.stringify({ version: 1, generation: generation.id }));
          await file.sync();
        } finally {
          await file.close();
        }
        const dir = await open(directory, "r");
        try {
          await dir.sync();
        } finally {
          await dir.close();
        }
        if (closing) {
          inFlight = false;
          return false;
        }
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
      quarantined = true;
      generation.revoke();
    },
    async shutdown(
      provideEvidence?: () => Promise<ShutdownEvidence | undefined>,
    ): Promise<"released" | "retained" | "pending"> {
      closing = true;
      if (inFlight || queued || shuttingDown || unsafeRelease) return "pending";
      shuttingDown = true;
      try {
        if (dirty && !quarantined && (await validate()) && provideEvidence) {
          const evidence = await provideEvidence();
          if (
            evidence?.source === "authoritative-herdr" &&
            evidence.ownerGeneration === generation.id &&
            evidence.serverPid === observation.server.pid &&
            evidence.rootSessionId === observation.session.id &&
            evidence.rootIncarnation === observation.session.created &&
            evidence.inventoryComplete === true &&
            evidence.outcomesReconciled === true &&
            Array.isArray(evidence.remainingPanes) &&
            evidence.remainingPanes.length === 0 &&
            Array.isArray(evidence.unresolvedOperations) &&
            evidence.unresolvedOperations.length === 0 &&
            !quarantined &&
            (await validate())
          ) {
            // Keep a discoverable quarantine name until the final validated unlink.
            const clearing = `${markerPath}.clearing`;
            await link(markerPath, clearing);
            await unlink(markerPath);
            const dir = await open(directory, "r");
            try {
              await dir.sync();
              if (
                quarantined ||
                !ownedLock.isHeld() ||
                !heldRecoveryLock.isHeld() ||
                identity(await options.observe()) !== expected ||
                !ownedLock.isHeld() ||
                !heldRecoveryLock.isHeld()
              ) {
                generation.revoke();
              } else {
                await unlink(clearing);
                unsafeRelease = true;
                await dir.sync();
                unsafeRelease = false;
                dirty = false;
              }
            } finally {
              await dir.close();
            }
          }
        }
      } catch {
        // Never remove or retry an ambiguous marker; keep lock if unlink durability is unknown.
      } finally {
        shuttingDown = false;
      }
      if (unsafeRelease || inFlight) return "pending";
      released = true;
      generation.revoke();
      await lock.release();
      await recoveryLock.release();
      return dirty ? "retained" : "released";
    },
    async release(): Promise<boolean> {
      if (inFlight || queued || shuttingDown || unsafeRelease) return false;
      if (!released) {
        released = true;
        generation.revoke();
        await lock.release();
        await recoveryLock.release();
      }
      return true;
    },
  };
}
