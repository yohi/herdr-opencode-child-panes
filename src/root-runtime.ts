import type { Plugin } from "@opencode/plugin/tui";
import { type ChildEvidence, createTargetGuardedHerdrClient } from "./guarded-herdr-client.js";
import type { TypedMutationEvidence, createTypedHerdrClient } from "./herdr-client.js";
import { planManagedColumn, sameResize } from "./managed-column.js";
import type { MutationResult } from "./mutation-result.js";
import { OPEN_CODE_READ_TIMEOUT_MS } from "./open-code-read.js";
import type { acquireGuard } from "./ownership-guard.js";
import { createPassiveStorageChannel } from "./passive-channel.js";
import type { TargetObservationInput } from "./passive-existing.js";
import type { PassiveTarget } from "./passive-target.js";
import { createRootLaunchRegistry } from "./root-launch.js";
import type { RuntimeDiagnostics } from "./runtime-diagnostics.js";

type Context = Plugin.Context;
type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;
type TypedClient = ReturnType<typeof createTypedHerdrClient>;
type Registry = ReturnType<typeof createRootLaunchRegistry>;
type Guarded = ReturnType<typeof createTargetGuardedHerdrClient>;

/**
 * What the Root exposes to later orchestration. It contains only already-guarded
 * capabilities: Herdr mutations exist solely on the guarded client, and nothing
 * here subscribes to session events or starts pane management by itself.
 */
export interface RootRuntime {
  readonly owner: Owner;
  readonly registry: Registry;
  readonly guarded: Guarded;
  /** Registers a Root-issued launch and keeps its non-secret evidence pulse alive. */
  issueLaunch(
    split: MutationResult<TypedMutationEvidence>,
    child: PassiveTarget["child"],
    launchGeneration: string,
  ): Promise<PassiveTarget | undefined>;
  /** Root-side acceptance of the child's completion record. */
  confirmLaunch(launchId: string): Promise<boolean>;
  /** Continuously revalidated child attribution for a pane this Root launched. */
  childEvidence(paneId: string): Promise<ChildEvidence | undefined>;
  /** Short-lived route observation, optionally requiring a pulse newer than a caller's cutoff. */
  childRouteSessionId(paneId: string, observedAfter?: number): Promise<string | undefined>;
  /** Stops pulses and revokes a pane's launch and startup authority; the pane is left untouched. */
  retire(paneId: string): void;
}

export interface RootRuntimeController {
  readonly runtime: RootRuntime;
  readonly registry: Registry;
  readonly guarded: Guarded;
  /** Revokes every launch and stops pulses; the owner is shut down through the guarded client. */
  stop(): void;
}

export function createRootRuntime(input: {
  readonly owner: Owner;
  readonly host: Pick<Context, "client" | "location" | "storage">;
  readonly herdr: TypedClient;
  readonly heartbeatMs: number;
  readonly diagnostics?: RuntimeDiagnostics;
}): RootRuntimeController {
  const { owner, host, herdr, diagnostics } = input;
  const registry = createRootLaunchRegistry(owner);
  const targets = new Map<string, PassiveTarget>();
  const launchByPane = new Map<string, string>();
  const channels = new Map<string, ReturnType<typeof createPassiveStorageChannel>>();
  const timers = new Map<string, ReturnType<typeof setInterval>>();
  const issuingByPane = new Map<string, Set<symbol>>();
  const retiredIssues = new Set<symbol>();
  let stopped = false;

  function channel(launchId: string) {
    let value = channels.get(launchId);
    if (!value) {
      value = createPassiveStorageChannel(host.storage, launchId);
      channels.set(launchId, value);
    }
    return value;
  }

  function observations(
    target: PassiveTarget,
  ): Omit<TargetObservationInput, "encoded" | "launchEvidence"> {
    const signal = AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS);
    return {
      client: {
        server: { info: () => host.client.server.info({ signal }) },
        session: { get: (request) => host.client.session.get(request, { signal }) },
      },
      location: () => host.location,
      paneContext: target.pane,
      paneClient: herdr,
    };
  }

  function untrack(launchId: string): void {
    const timer = timers.get(launchId);
    if (timer !== undefined) clearInterval(timer);
    timers.delete(launchId);
  }

  /** Resolves after the first pulse so evidence exists before any launch command can run. */
  async function track(launchId: string): Promise<boolean> {
    const write = channel(launchId).writeLaunch;
    let busy = false;
    let lastPulseAt: number | undefined;
    const beat = async (): Promise<boolean> => {
      if (busy || stopped || !targets.has(launchId)) return false;
      busy = true;
      let published = false;
      try {
        published = await registry.publishEvidence(launchId, write);
      } catch {
        /* fall through: a failed pulse ends tracking */
      } finally {
        busy = false;
      }
      const observedAt = Date.now();
      const target = targets.get(launchId);
      diagnostics?.record("root.pulse", published ? "published" : "failed", {
        ...(target && diagnostics
          ? { childCorrelation: diagnostics.correlateChild(target.child.sessionId) }
          : {}),
        ...(lastPulseAt === undefined ? {} : { elapsedMs: observedAt - lastPulseAt }),
        ttlMs: 5_000,
      });
      if (published) lastPulseAt = observedAt;
      if (published && !stopped && targets.has(launchId)) return true;
      untrack(launchId);
      return false;
    };
    if (!(await beat()) || stopped || !targets.has(launchId)) return false;
    timers.set(
      launchId,
      setInterval(() => void beat(), input.heartbeatMs),
    );
    return true;
  }

  async function childEvidence(paneId: string): Promise<ChildEvidence | undefined> {
    const launchId = launchByPane.get(paneId);
    const target = launchId ? targets.get(launchId) : undefined;
    if (!launchId || !target) return;
    return registry.childEvidence(
      paneId,
      channel(launchId).readStatus,
      observations(target),
      (outcome) =>
        diagnostics?.record("child.evidence", outcome, {
          ...(diagnostics
            ? { childCorrelation: diagnostics.correlateChild(target.child.sessionId) }
            : {}),
        }),
    );
  }

  async function childRouteSessionId(
    paneId: string,
    observedAfter?: number,
  ): Promise<string | undefined> {
    const launchId = launchByPane.get(paneId);
    if (!launchId || !targets.has(launchId)) return;
    return registry.childRouteSessionId(paneId, channel(launchId).readStatus, observedAfter);
  }

  const guarded = createTargetGuardedHerdrClient({
    owner,
    client: herdr,
    childEvidence,
    // B05: conservatively include the entire tab in the affected set. The
    // guard independently rechecks every composite identity before/after.
    resizeBoundary: async (paneId, request) => {
      const root = owner.getBinding().pane;
      if (stopped || !launchByPane.has(paneId)) return;
      const column = planManagedColumn(await herdr.getLayoutSnapshot(root.paneId), root, [
        ...launchByPane.keys(),
      ]);
      if (!column || (request && !sameResize(column.resize, request))) return;
      return { complete: true, affected: column.affected };
    },
  });

  function revokeLaunch(paneId: string, launchId: string): void {
    registry.revoke(launchId);
    untrack(launchId);
    if (launchByPane.get(paneId) === launchId) launchByPane.delete(paneId);
    targets.delete(launchId);
    channels.delete(launchId);
  }

  const runtime: RootRuntime = {
    owner,
    registry,
    guarded,
    async issueLaunch(split, child, launchGeneration) {
      const paneId = split.status === "applied" ? split.value.pane?.pane_id : undefined;
      if (stopped || !paneId) return;
      const issueToken = Symbol(paneId);
      let issues = issuingByPane.get(paneId);
      if (!issues) {
        issues = new Set();
        issuingByPane.set(paneId, issues);
      }
      issues.add(issueToken);
      try {
        const target = await registry.issue(split, child, launchGeneration);
        if (!target) return;
        if (stopped || retiredIssues.has(issueToken)) {
          registry.revoke(target.launchId);
          return;
        }
        targets.set(target.launchId, target);
        launchByPane.set(target.pane.paneId, target.launchId);
        const tracked = await track(target.launchId);
        if (!tracked || stopped || retiredIssues.has(issueToken) || !targets.has(target.launchId)) {
          revokeLaunch(target.pane.paneId, target.launchId);
          return;
        }
        return target;
      } finally {
        issues.delete(issueToken);
        if (issues.size === 0) issuingByPane.delete(paneId);
        retiredIssues.delete(issueToken);
      }
    },
    async confirmLaunch(launchId) {
      const target = targets.get(launchId);
      if (!target || stopped) return false;
      return registry.confirm(launchId, channel(launchId).readCompletion, observations(target));
    },
    childEvidence,
    childRouteSessionId,
    retire(paneId) {
      for (const issueToken of issuingByPane.get(paneId) ?? []) {
        retiredIssues.add(issueToken);
      }
      const launchId = launchByPane.get(paneId);
      if (!launchId) return;
      revokeLaunch(paneId, launchId);
    },
  };

  return {
    runtime,
    registry,
    guarded,
    stop() {
      stopped = true;
      for (const launchId of [...timers.keys()]) untrack(launchId);
      registry.revokeAll();
      targets.clear();
      launchByPane.clear();
      channels.clear();
      for (const issues of issuingByPane.values()) {
        for (const issueToken of issues) retiredIssues.add(issueToken);
      }
    },
  };
}
