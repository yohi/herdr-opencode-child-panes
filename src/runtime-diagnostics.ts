import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rmdir } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

export function runtimeDiagnosticsPath(): string | undefined {
  try {
    return join(
      userInfo().homedir,
      ".local",
      "state",
      "opencode-herdr-child-panes",
      "diagnostics",
      "runtime-diagnostics.jsonl",
    );
  } catch {
    return undefined;
  }
}

export const DIAGNOSTIC_ROOT_CORRELATION_ENV = "HERDR_CHILD_PANES_DIAGNOSTIC_ROOT";
export const DIAGNOSTIC_CHILD_CORRELATION_ENV = "HERDR_CHILD_PANES_DIAGNOSTIC_CHILD";
export const DIAGNOSTIC_INSTANCE_ENV = "HERDR_CHILD_PANES_DIAGNOSTIC_INSTANCE";

export type RuntimeDiagnosticEvent =
  | "activation.setup"
  | "activation.decision"
  | "root.observation"
  | "ownership.guard"
  | "ownership.validation"
  | "authentication.result"
  | "guard.result"
  | "guard.reason"
  | "management.start"
  | "event.subscription"
  | "root.pulse"
  | "child.heartbeat"
  | "child.evidence"
  | "child.lifecycle"
  | "event.received"
  | "event.normalization"
  | "event.processing"
  | "child.ownership"
  | "child.registration"
  | "spawn.decision"
  | "spawn.start"
  | "split.result"
  | "attach.result"
  | "rollback.result"
  | "launcher.plan"
  | "launcher.attestation"
  | "launcher.child"
  | "management.stop"
  | "diagnostic.summary";

const OUTCOMES: Readonly<Record<RuntimeDiagnosticEvent, readonly string[]>> = {
  "activation.setup": ["started", "root", "passive", "missing-herdr-environment", "failed"],
  "activation.decision": [
    "enabled",
    "disabled",
    "activation-disabled",
    "limited",
    "approved",
    "denied",
    "profile-unset",
    "profile-invalid",
    "limited-use-not-selected",
    "unapproved-profile",
  ],
  "root.observation": [
    "route-home",
    "route-session",
    "route-changed",
    "root-session",
    "child-session",
    "server-available",
    "session-found",
    "session-unavailable",
    "pane-found",
    "pane-missing",
    "pane-mismatch",
    "server-mismatch",
    "observed",
    "unavailable",
  ],
  "ownership.guard": [
    "recovery-lock-acquired",
    "recovery-lock-denied",
    "marker-absent",
    "marker-present",
    "marker-invalid",
    "owner-lock-acquired",
    "owner-lock-denied",
    "owner-acquired",
    "owner-not-acquired",
    "owner-revoked",
  ],
  "ownership.validation": [
    "valid",
    "invalid",
    "revoked",
    "generation-revoked",
    "lock-lost",
    "server-mismatch",
    "route-changed",
    "session-mismatch",
    "pane-mismatch",
    "observation-unavailable",
    "marker-changed",
    "shutdown-pending",
    "released",
  ],
  "authentication.result": [
    "service-available",
    "service-unavailable",
    "version-match",
    "version-mismatch",
    "credential-present",
    "credential-absent",
    "authenticated",
    "authentication-denied",
    "guard-denied",
  ],
  "guard.result": ["applied", "rejected", "unknown"],
  "guard.reason": [
    "not-authorized",
    "authorization-lost",
    "quarantined",
    "guard-failed",
    "stopping",
    "owner-invalid",
    "auth-denied",
    "unverified-target",
    "startup-invalid",
    "rollback-invalid",
    "target-mismatch",
    "marker-unavailable",
    "precondition-lost",
    "startup-consumed",
    "identity-lost",
    "operation-failed",
    "confirmed-not-applied",
    "invalid-response",
    "unverified",
    "operation-or-verification-failed",
    "invalid-input",
    "other",
  ],
  "management.start": ["started", "denied", "stopped"],
  "event.subscription": ["started", "stopped", "failed"],
  "root.pulse": ["published", "failed"],
  "child.heartbeat": ["active", "route-only", "cleared", "failed"],
  "child.evidence": ["accepted", "stale", "rejected"],
  "child.lifecycle": [
    "idle-timer-started",
    "idle-timer-cancelled",
    "idle-close-requested",
    "idle-close-confirmed",
    "idle-close-failed",
    "deletion-close-confirmed",
    "deletion-close-failed",
    "idle-reopenable",
    "deletion-closed",
    "capacity-released",
    "capacity-retained",
  ],
  "event.received": [
    "session-created",
    "session-status",
    "session-idle",
    "session-deleted",
    "activity",
    "other",
  ],
  "event.normalization": [
    "accepted",
    "missing-session-id",
    "missing-parent-id",
    "directory-mismatch",
    "unsupported",
    "invalid-payload",
  ],
  "event.processing": ["completed", "failed"],
  "child.ownership": ["started", "owned", "not-owned", "lookup-failed"],
  "child.registration": [
    "registered",
    "duplicate",
    "terminal-parent",
    "deleted-before-registration",
    "idle-before-registration",
    "not-owned",
  ],
  "spawn.decision": [
    "activity",
    "pending",
    "pending-cancelled",
    "capacity-reserved",
    "capacity-full",
    "already-spawning",
    "idle-before-registration",
  ],
  "spawn.start": ["started", "completed", "failed"],
  "split.result": [
    "requested",
    "guard-rejected",
    "applied",
    "rejected",
    "unknown",
    "pane-confirmed",
    "pane-missing",
  ],
  "attach.result": [
    "launch-issued",
    "authority-confirmed",
    "command-rejected",
    "startup-rejected",
    "completion-confirmed",
    "evidence-confirmed",
    "attached",
    "passive-attached",
    "passive-rejected",
    "failed",
    "timeout",
  ],
  "rollback.result": [
    "requested",
    "guard-rejected",
    "applied",
    "rejected",
    "unknown",
    "recovery-retained",
  ],
  "launcher.plan": ["accepted", "rejected"],
  "launcher.attestation": [
    "executable-resolved",
    "executable-denied",
    "spawned-match",
    "spawned-mismatch",
    "spawned-exited",
    "spawned-unverifiable",
  ],
  "launcher.child": ["spawned", "spawn-failed", "exited"],
  "management.stop": ["started", "completed", "failed"],
  "diagnostic.summary": ["noise-suppressed"],
};

const NOISE_CATEGORIES = new Set([
  "event.normalization:unsupported",
  "event.normalization:missing-session-id",
  "event.received:other",
  "root.observation:route-home",
  "root.observation:route-session",
  "root.observation:pane-found",
  "root.observation:server-available",
  "root.observation:session-found",
  "root.observation:root-session",
  "root.observation:observed",
]);

export interface RuntimeDiagnostics {
  instanceId?(): string;
  record(
    event: RuntimeDiagnosticEvent,
    outcome: string,
    metadata?: {
      readonly childCorrelation?: number;
      readonly elapsedMs?: number;
      readonly count?: number;
      readonly ttlMs?: number;
      readonly flag?: boolean;
      readonly category?: string;
    },
  ): void;
  correlateChild(sessionId: string): number;
  rootCorrelation(): number;
  isEnabled(): boolean;
  flush(): Promise<void>;
  path(): string;
}

let nextRootCorrelation = 1;

export function createRuntimeDiagnostics(options: {
  readonly enabled: boolean;
  readonly directory?: string;
  readonly maxBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxPendingBytes?: number;
  readonly quotaLockAttempts?: number;
  readonly quotaLockRetryMs?: number;
  readonly runtimeInstanceId?: string;
  readonly buildIdentity?: string;
  readonly processStartedAt?: string;
  readonly rootCorrelation?: number;
  readonly childCorrelation?: number;
}): RuntimeDiagnostics {
  const defaultPath = options.directory ? undefined : runtimeDiagnosticsPath();
  const directory = options.directory ?? (defaultPath ? dirname(defaultPath) : "");
  const instanceId =
    options.runtimeInstanceId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      options.runtimeInstanceId,
    )
      ? options.runtimeInstanceId
      : randomUUID();
  const instancesDirectory = directory ? join(directory, "instances") : "";
  const instanceDirectory = instancesDirectory ? join(instancesDirectory, instanceId) : "";
  const logPath = instanceDirectory ? join(instanceDirectory, "runtime-diagnostics.jsonl") : "";
  const maxBytes =
    options.maxBytes === undefined || !Number.isFinite(options.maxBytes)
      ? 262_144
      : Math.min(262_144, Math.max(0, Math.floor(options.maxBytes)));
  const maxTotalBytes =
    options.maxTotalBytes === undefined || !Number.isFinite(options.maxTotalBytes)
      ? 8_388_608
      : Math.min(8_388_608, Math.max(0, Math.floor(options.maxTotalBytes)));
  const perInstanceCriticalReserve = Math.min(16_384, Math.floor(maxBytes / 10));
  const totalCriticalReserve = Math.min(1_048_576, Math.floor(maxTotalBytes / 4));
  const maxPendingBytes =
    options.maxPendingBytes === undefined || !Number.isFinite(options.maxPendingBytes)
      ? 65_536
      : Math.min(1_048_576, Math.max(0, Math.floor(options.maxPendingBytes)));
  const pendingCriticalReserve = Math.min(16_384, Math.floor(maxPendingBytes / 4));
  const quotaLockAttempts =
    options.quotaLockAttempts === undefined || !Number.isFinite(options.quotaLockAttempts)
      ? 20
      : Math.min(20, Math.max(1, Math.floor(options.quotaLockAttempts)));
  const quotaLockRetryMs =
    options.quotaLockRetryMs === undefined || !Number.isFinite(options.quotaLockRetryMs)
      ? 5
      : Math.min(5, Math.max(1, Math.floor(options.quotaLockRetryMs)));
  const processStartedAt =
    options.processStartedAt ?? new Date(Date.now() - process.uptime() * 1_000).toISOString();
  const rootCorrelation =
    Number.isSafeInteger(options.rootCorrelation) && (options.rootCorrelation ?? 0) > 0
      ? (options.rootCorrelation as number)
      : nextRootCorrelation++;
  const childCorrelations = new Map<string, number>();
  const initialChildCorrelation =
    Number.isSafeInteger(options.childCorrelation) && (options.childCorrelation ?? 0) > 0
      ? (options.childCorrelation as number)
      : undefined;
  let nextChildCorrelation =
    initialChildCorrelation === undefined ? 1 : initialChildCorrelation + 1;
  let queue: Promise<void> = Promise.resolve();
  let pendingBytes = 0;
  let diagnosticsStopped = false;
  let stopWarningIssued = false;
  let queueWarningIssued = false;
  const noise = new Map<string, number>();
  const noiseBatchSize = 128;

  function warn(message: string): void {
    try {
      console.warn(`herdr-opencode-child-panes: ${message} Pane management continues.`);
    } catch {
      // Diagnostic status reporting must not affect pane management.
    }
  }

  function stopDiagnostics(message: string): void {
    diagnosticsStopped = true;
    if (stopWarningIssued) return;
    stopWarningIssued = true;
    warn(message);
  }

  function correlateChild(sessionId: string): number {
    const existing = childCorrelations.get(sessionId);
    if (existing !== undefined) return existing;
    const correlation =
      childCorrelations.size === 0 && initialChildCorrelation !== undefined
        ? initialChildCorrelation
        : nextChildCorrelation++;
    childCorrelations.set(sessionId, correlation);
    return correlation;
  }

  async function ensurePrivateDirectory(path: string): Promise<boolean> {
    const privateRoot = resolve(directory);
    const fullPath = resolve(path);
    if (!directory || !fullPath.startsWith(`${privateRoot}${sep}`)) return false;
    const parts = fullPath.slice(1).split(sep);
    let current: string = sep;
    for (const part of parts) {
      current = join(current, part);
      await mkdir(current, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const childStat = await lstat(current);
      if (!childStat.isDirectory() || childStat.isSymbolicLink()) return false;
      if (current === privateRoot || current.startsWith(`${privateRoot}${sep}`)) {
        if (childStat.uid !== process.getuid?.() || (childStat.mode & 0o077) !== 0) return false;
      }
    }
    return true;
  }

  async function totalBytes(path: string): Promise<number> {
    let total = 0;
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".quota-lock") continue;
      const child = join(path, entry.name);
      const info = await lstat(child);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) total += await totalBytes(child);
      else if (info.isFile()) total += info.size;
    }
    return total;
  }

  async function withQuotaLock<T>(action: () => Promise<T>): Promise<T | undefined> {
    const lock = join(directory, ".quota-lock");
    for (let attempt = 0; attempt < quotaLockAttempts; attempt += 1) {
      try {
        await mkdir(lock, { mode: 0o700 });
        try {
          const info = await lstat(lock);
          if (
            !info.isDirectory() ||
            info.isSymbolicLink() ||
            info.uid !== process.getuid?.() ||
            (info.mode & 0o077) !== 0
          )
            return;
          return await action();
        } finally {
          await rmdir(lock).catch(() => undefined);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (attempt + 1 < quotaLockAttempts) {
          await new Promise((resolve) => setTimeout(resolve, quotaLockRetryMs));
        }
      }
    }
  }

  async function append(line: string, critical: boolean): Promise<void> {
    if (diagnosticsStopped || !directory) return;
    if (typeof process.getuid !== "function") return;
    const uid = process.getuid();
    if (!(await ensurePrivateDirectory(instanceDirectory))) return;
    const result = await withQuotaLock(async () => {
      const handle = await open(
        logPath,
        constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        const fileStat = await handle.stat();
        const lineBytes = Buffer.byteLength(line);
        const instanceLimit = critical ? maxBytes : maxBytes - perInstanceCriticalReserve;
        const totalLimit = critical ? maxTotalBytes : maxTotalBytes - totalCriticalReserve;
        if (
          !fileStat.isFile() ||
          fileStat.uid !== uid ||
          fileStat.nlink !== 1 ||
          (fileStat.mode & 0o077) !== 0 ||
          fileStat.size + lineBytes > instanceLimit ||
          (await totalBytes(directory)) + lineBytes > totalLimit
        ) {
          return "quota-exhausted" as const;
        }
        await handle.writeFile(line, "utf8");
        return "written" as const;
      } finally {
        await handle.close();
      }
    });
    if (result === undefined) {
      stopDiagnostics(
        "Runtime diagnostics paused because the quota lock remained unavailable; do not remove it until no writer is running.",
      );
    } else if (result === "quota-exhausted") {
      stopDiagnostics("Runtime diagnostics paused after reaching a configured storage quota.");
    }
  }

  function writeRecord(
    event: RuntimeDiagnosticEvent,
    outcome: string,
    metadata?: {
      readonly childCorrelation?: number;
      readonly elapsedMs?: number;
      readonly count?: number;
      readonly ttlMs?: number;
      readonly flag?: boolean;
      readonly category?: string;
    },
  ): void {
    const allowedOutcomes = OUTCOMES[event];
    if (!allowedOutcomes?.includes(outcome)) return;
    const safe = {
      timestamp: new Date().toISOString(),
      runtimeInstanceId: instanceId,
      processId: process.pid,
      processStartedAt,
      buildIdentity: options.buildIdentity ?? "unknown",
      event,
      outcome,
      rootCorrelation,
      ...(Number.isSafeInteger(metadata?.childCorrelation) && (metadata?.childCorrelation ?? 0) > 0
        ? { childCorrelation: metadata?.childCorrelation }
        : {}),
      ...(Number.isFinite(metadata?.elapsedMs) ? { elapsedMs: metadata?.elapsedMs } : {}),
      ...(Number.isSafeInteger(metadata?.count) ? { count: metadata?.count } : {}),
      ...(Number.isSafeInteger(metadata?.ttlMs) &&
      (metadata?.ttlMs ?? 0) > 0 &&
      (metadata?.ttlMs ?? 0) <= 30_000
        ? { ttlMs: metadata?.ttlMs }
        : {}),
      ...(typeof metadata?.flag === "boolean" ? { flag: metadata.flag } : {}),
      ...(event === "diagnostic.summary" &&
      metadata?.category &&
      NOISE_CATEGORIES.has(metadata.category)
        ? { category: metadata.category }
        : {}),
    };
    const line = `${JSON.stringify(safe)}\n`;
    const critical = event !== "diagnostic.summary";
    if (diagnosticsStopped) return;
    const lineBytes = Buffer.byteLength(line);
    const pendingLimit = critical ? maxPendingBytes : maxPendingBytes - pendingCriticalReserve;
    if (pendingBytes + lineBytes > pendingLimit) {
      if (critical) {
        if (!queueWarningIssued) {
          queueWarningIssued = true;
          warn("Runtime diagnostics dropped records after reaching the pending-write limit.");
        }
      }
      return;
    }
    pendingBytes += lineBytes;
    queue = queue
      .then(async () => {
        try {
          await append(line, critical);
        } finally {
          pendingBytes -= lineBytes;
        }
      })
      .catch(() => undefined);
  }

  function drainNoise(): void {
    for (const [category, count] of noise) {
      if (count > 0) writeRecord("diagnostic.summary", "noise-suppressed", { count, category });
    }
    noise.clear();
  }

  return {
    instanceId() {
      return instanceId;
    },
    record(event, outcome, metadata) {
      if (!options.enabled) return;
      const noiseCategory = `${event}:${outcome}`;
      if (NOISE_CATEGORIES.has(noiseCategory)) {
        const count = (noise.get(noiseCategory) ?? 0) + 1;
        if (count >= noiseBatchSize) {
          noise.set(noiseCategory, 0);
          writeRecord("diagnostic.summary", "noise-suppressed", {
            count,
            category: noiseCategory,
          });
        } else {
          noise.set(noiseCategory, count);
        }
        return;
      }
      drainNoise();
      writeRecord(event, outcome, metadata);
    },
    correlateChild,
    rootCorrelation() {
      return rootCorrelation;
    },
    isEnabled() {
      return options.enabled;
    },
    async flush() {
      drainNoise();
      await queue;
    },
    path() {
      return logPath;
    },
  };
}
