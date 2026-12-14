import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";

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
  | "management.stop";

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
};

export interface RuntimeDiagnostics {
  record(
    event: RuntimeDiagnosticEvent,
    outcome: string,
    metadata?: {
      readonly childCorrelation?: number;
      readonly elapsedMs?: number;
      readonly count?: number;
      readonly ttlMs?: number;
      readonly flag?: boolean;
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
  readonly rootCorrelation?: number;
  readonly childCorrelation?: number;
}): RuntimeDiagnostics {
  const defaultPath = options.directory ? undefined : runtimeDiagnosticsPath();
  const directory = options.directory ?? (defaultPath ? dirname(defaultPath) : "");
  const logPath = directory ? join(directory, "runtime-diagnostics.jsonl") : "";
  const maxBytes = options.maxBytes ?? 1_048_576;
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
  let queuedBytes = 0;
  let queue: Promise<void> = Promise.resolve();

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

  async function append(line: string): Promise<void> {
    if (!directory) return;
    if (typeof process.getuid !== "function") return;
    const uid = process.getuid();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const directoryStat = await lstat(directory);
    if (
      !directoryStat.isDirectory() ||
      directoryStat.isSymbolicLink() ||
      directoryStat.uid !== uid ||
      (directoryStat.mode & 0o077) !== 0
    )
      return;
    const handle = await open(
      logPath,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      const fileStat = await handle.stat();
      if (
        !fileStat.isFile() ||
        fileStat.uid !== uid ||
        fileStat.nlink !== 1 ||
        (fileStat.mode & 0o077) !== 0 ||
        fileStat.size + Buffer.byteLength(line) > maxBytes
      )
        return;
      await handle.writeFile(line, "utf8");
    } finally {
      await handle.close();
    }
  }

  return {
    record(event, outcome, metadata) {
      if (!options.enabled) return;
      const allowedOutcomes = OUTCOMES[event];
      if (!allowedOutcomes?.includes(outcome)) return;
      const safe = {
        timestamp: new Date().toISOString(),
        event,
        outcome,
        rootCorrelation,
        ...(Number.isSafeInteger(metadata?.childCorrelation) &&
        (metadata?.childCorrelation ?? 0) > 0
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
      };
      const line = `${JSON.stringify(safe)}\n`;
      const size = Buffer.byteLength(line);
      if (queuedBytes + size > maxBytes) return;
      queuedBytes += size;
      queue = queue.then(() => append(line)).catch(() => undefined);
    },
    correlateChild,
    rootCorrelation() {
      return rootCorrelation;
    },
    isEnabled() {
      return options.enabled;
    },
    async flush() {
      await queue;
    },
    path() {
      return logPath;
    },
  };
}
