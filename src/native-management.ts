import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Plugin } from "@opencode/plugin/tui";
import type { AttachLauncher } from "./attach-launcher.js";
import { type AuthObservation, type AuthRequest, checkAuthProfile } from "./auth-profile.js";
import { createChildSessionRegistry } from "./child-session-registry.js";
import { type ChildSessionRegistry, isTerminalChildParent } from "./child-session.js";
import type { TypedMutationEvidence, createTypedHerdrClient } from "./herdr-client.js";
import type { Logger } from "./logger.js";
import { planManagedColumn, sameResize } from "./managed-column.js";
import type { MutationResult } from "./mutation-result.js";
import { OPEN_CODE_READ_TIMEOUT_MS } from "./open-code-read.js";
import type { ChildOwnershipResolver } from "./ownership-resolver.js";
import { createPaneOrchestrator } from "./pane-orchestrator.js";
import { buildPassiveTargetCommand } from "./passive-target.js";
import type { RootRuntime } from "./root-runtime.js";
import type { RuntimeDiagnostics } from "./runtime-diagnostics.js";
import { canonicalServerUrl } from "./server-url.js";
import type { HerdrChildPanesConfig, HerdrClient, ResizePaneInput } from "./types.js";
import { type V2Event, normalizeV2Event } from "./v2-events.js";

type Context = Plugin.Context;
type TypedClient = ReturnType<typeof createTypedHerdrClient>;
type Session = Awaited<ReturnType<Context["client"]["session"]["get"]>>;

const DEFAULT_COMPLETION_TIMEOUT_MS = 30_000;
const DEFAULT_COMPLETION_POLL_MS = 250;
const MAX_ANCESTRY_DEPTH = 64;
const SAFE_GUARD_REASONS = new Set([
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
]);

function recordGuardResult(
  diagnostics: RuntimeDiagnostics | undefined,
  result: { readonly status: "applied" | "rejected" | "unknown"; readonly reason?: string },
  childCorrelation?: number,
): void {
  diagnostics?.record("guard.result", result.status, {
    ...(childCorrelation === undefined ? {} : { childCorrelation }),
  });
  if (result.reason !== undefined) {
    diagnostics?.record(
      "guard.reason",
      SAFE_GUARD_REASONS.has(result.reason) ? result.reason : "other",
      { ...(childCorrelation === undefined ? {} : { childCorrelation }) },
    );
  }
}

/** A terminal UI must never be written to by a plugin, so nothing is logged here. */
const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

export interface NativeManagementOptions {
  readonly ctx: Pick<Context, "client" | "data" | "location">;
  readonly herdr: TypedClient;
  readonly config: HerdrChildPanesConfig;
  /** Catalog id of the explicitly opted-in authentication profile. */
  readonly profile: string;
  /** Set only for the catalogued 2.5.1 limited-use activation path. */
  readonly limitedUseOptIn?: boolean;
  /** True only when invoked through the unshipped Runtime Lab entry. */
  readonly labIdleCloseEntry?: boolean;
  /**
   * Enables automatic Idle Close for the Lab entry after its explicit opt-in.
   * Product entry behavior is independent; every close still passes the full guard.
   */
  readonly isolatedIdleClose?: boolean;
  /** Emits fixed, non-secret activation categories to the host UI. */
  readonly diagnose?: (
    status:
      | "version-mismatch"
      | "authentication-not-established"
      | "management-started"
      | "limited-management-started"
      | "isolated-idle-close-started",
  ) => void;
  readonly diagnostics?: RuntimeDiagnostics;
  /** Non-secret observations the Root can obtain itself; absent means unknown (denied). */
  readonly observation?: () => Promise<Omit<AuthObservation, "server"> | undefined>;
  readonly completionTimeoutMs?: number;
  readonly completionPollMs?: number;
}

/** Session records carry only a directory; the workspace is the Root context's own. */
function sameLocation(
  left: Session["location"] | undefined,
  right: { readonly directory: string } | undefined,
): boolean {
  return left !== undefined && right !== undefined && left.directory === right.directory;
}

function normalizedSessionId(event: ReturnType<typeof normalizeV2Event>): string | undefined {
  if (!event || typeof event.properties !== "object" || event.properties === null) return;
  const properties = event.properties as Record<string, unknown>;
  if (typeof properties.sessionID === "string") return properties.sessionID;
  const info = properties.info;
  if (typeof info === "object" && info !== null && "id" in info && typeof info.id === "string")
    return info.id;
}

/**
 * Ownership is never taken from an event's claims alone: the child, its whole
 * ancestry and the Root are re-read through the public session API, all in the
 * Root's own location, and the chain must end at this exact Root incarnation.
 */
function createObservedOwnership(input: {
  readonly client: Context["client"];
  readonly rootSessionId: string;
  readonly rootIncarnation: number;
  readonly location: { readonly directory: string };
  readonly registry: ReturnType<typeof createChildSessionRegistry>;
  readonly diagnostics?: RuntimeDiagnostics;
}): ChildOwnershipResolver {
  return {
    async isOwnedChild({ sessionId, parentId }) {
      try {
        if (sessionId === parentId) return false;
        if (isTerminalChildParent(input.registry.get(parentId))) return false;
        const signal = AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS);
        let current = sessionId;
        const seen = new Set<string>();
        for (let depth = 0; depth < MAX_ANCESTRY_DEPTH; depth++) {
          if (seen.has(current)) return false;
          seen.add(current);
          const session = await input.client.session.get({ sessionID: current }, { signal });
          if (isTerminalChildParent(input.registry.get(parentId))) return false;
          if (session.id !== current || !sameLocation(session.location, input.location))
            return false;
          const parent = session.parentID;
          if (!parent) return false;
          if (current === sessionId && parent !== parentId) return false;
          if (parent === input.rootSessionId) {
            const root = await input.client.session.get({ sessionID: parent }, { signal });
            return (
              root.id === input.rootSessionId &&
              root.parentID === undefined &&
              root.time.created === input.rootIncarnation &&
              sameLocation(root.location, input.location) &&
              !isTerminalChildParent(input.registry.get(parentId))
            );
          }
          current = parent;
        }
        return false;
      } catch {
        input.diagnostics?.record("child.ownership", "lookup-failed", {
          childCorrelation: input.diagnostics.correlateChild(sessionId),
        });
        return false;
      }
    },
    isTrackedDescendant: (sessionId) => input.registry.isTrackedDescendant(sessionId),
  };
}

/**
 * The existing orchestrator drives its lifecycle through the plain `HerdrClient`
 * and `AttachLauncher` interfaces. These adapters implement them solely on top of
 * the Root runtime's guarded client, so every Herdr mutation is owner-fenced,
 * target-checked, auth-gated and result-classified. Nothing else can mutate Herdr.
 */
export function createGuardedAdapters(input: {
  readonly runtime: RootRuntime;
  readonly herdr: TypedClient;
  readonly client: Context["client"];
  readonly workspaceID: string | null;
  readonly auth: AuthRequest;
  readonly completionTimeoutMs: number;
  readonly completionPollMs: number;
  readonly maxPanes: number;
  readonly registry: ChildSessionRegistry;
  readonly isStopped: () => boolean;
  readonly diagnostics?: RuntimeDiagnostics;
}) {
  const { runtime, herdr, auth } = input;
  const childCorrelation = (sessionId: string) => ({
    ...(input.diagnostics ? { childCorrelation: input.diagnostics.correlateChild(sessionId) } : {}),
  });
  const generation = runtime.owner.generation;
  const splits = new Map<string, MutationResult<TypedMutationEvidence>>();
  const attachedSplits = new Map<
    string,
    {
      readonly split: MutationResult<TypedMutationEvidence>;
      readonly sessionId: string;
    }
  >();

  const herdrClient: HerdrClient = {
    async getPane(paneId) {
      const result = await herdr.getPane(paneId);
      return result.status === "found" ? result.pane : null;
    },
    async getPaneLayout() {
      return null;
    },
    async splitPane(request) {
      // Credentials and commands never travel through Herdr at split time.
      if (request.env && Object.keys(request.env).length > 0) {
        input.diagnostics?.record("split.result", "guard-rejected");
        return null;
      }
      if (request.command !== undefined) {
        input.diagnostics?.record("split.result", "guard-rejected");
        return null;
      }
      if (request.direction !== "right" && request.direction !== "down") {
        input.diagnostics?.record("split.result", "guard-rejected");
        return null;
      }
      if (
        !input.registry.hasPaneCapacityReservation() ||
        input.registry.paneCapacityCount() > input.maxPanes
      ) {
        input.diagnostics?.record("split.result", "guard-rejected");
        return null;
      }
      const result = await runtime.guarded.executeAttachSplit(
        {
          kind: "split",
          paneId: request.paneId,
          direction: request.direction,
          ...(request.ratio === undefined ? {} : { ratio: request.ratio }),
          // The Root keeps focus.
          noFocus: true,
          generation,
        },
        auth,
      );
      recordGuardResult(input.diagnostics, result);
      input.diagnostics?.record(
        "split.result",
        result.status === "applied"
          ? result.value.kind === "split" && result.value.pane
            ? "applied"
            : "rejected"
          : result.status,
      );
      if (result.status === "applied" && result.value.kind === "split" && result.value.pane) {
        input.diagnostics?.record("split.result", "pane-confirmed");
      } else if (result.status === "applied") {
        input.diagnostics?.record("split.result", "pane-missing");
      }
      if (result.status === "unknown") input.registry.retainUnknownPaneCapacity();
      if (result.status !== "applied" || result.value.kind !== "split" || !result.value.pane)
        return null;
      splits.set(result.value.pane.pane_id, result);
      return result.value.pane.pane_id;
    },
    async resizePane(request) {
      // Only a freshly proven dedicated column and matching plan pass the guard.
      const result = await runtime.guarded.execute({
        kind: "resize",
        paneId: request.paneId,
        direction: request.direction,
        amount: request.amount,
        generation,
      });
      return result.status === "applied";
    },
    async runInPane() {
      // A command may only run through the one-use startup authority below.
      return false;
    },
    async closePane(paneId) {
      const result = await runtime.guarded.execute({ kind: "close", paneId, generation });
      if (result.status !== "applied") return false;
      runtime.retire(paneId);
      splits.delete(paneId);
      attachedSplits.delete(paneId);
      input.registry.releasePaneCapacity(paneId);
      return true;
    },
  };

  async function rollbackPane(paneId: string): Promise<boolean> {
    const split = splits.get(paneId);
    if (!split) return false;
    input.diagnostics?.record("rollback.result", "requested");
    // Startup authority is revoked before rollback; the exact split proof stays
    // local until the Guard verifies that this pane was closed.
    runtime.retire(paneId);
    const result = await runtime.guarded.executeRollbackClose(
      { kind: "close", paneId, generation },
      split,
    );
    recordGuardResult(input.diagnostics, result);
    input.diagnostics?.record(
      "rollback.result",
      result.status === "applied" ? "applied" : result.status,
    );
    if (result.status !== "applied") {
      input.diagnostics?.record("rollback.result", "recovery-retained");
      return false;
    }
    splits.delete(paneId);
    input.registry.releasePaneCapacity(paneId);
    return true;
  }

  async function closeDeletedPane(paneId: string, sessionId: string): Promise<boolean> {
    const attached = attachedSplits.get(paneId);
    if (!attached || attached.sessionId !== sessionId) return false;
    try {
      await input.client.session.get(
        { sessionID: sessionId },
        { signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS) },
      );
      return false;
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("_tag" in error) ||
        error._tag !== "SessionNotFoundError"
      )
        return false;
    }
    // A pre-deletion pulse may still name this session after the child TUI has
    // navigated elsewhere. Only a route heartbeat observed after the missing
    // session check can authorize deletion cleanup.
    const observedAfter = Date.now();
    const routeSessionId = await waitForChildRouteSessionId(paneId, observedAfter);
    if (routeSessionId !== sessionId) return false;
    const result = await runtime.guarded.executeRollbackClose(
      { kind: "close", paneId, generation },
      attached.split,
      async () => {
        if (!(await runtime.owner.validate(generation))) return false;
        const observedAfter = Date.now();
        const routeSessionId = await waitForChildRouteSessionId(paneId, observedAfter);
        if (routeSessionId !== sessionId) return false;
        return runtime.owner.validate(generation);
      },
    );
    if (result.status !== "applied") return false;
    runtime.retire(paneId);
    attachedSplits.delete(paneId);
    input.registry.releasePaneCapacity(paneId);
    return true;
  }

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  async function waitForChildRouteSessionId(
    paneId: string,
    observedAfter: number,
  ): Promise<string | undefined> {
    const deadline = performance.now() + OPEN_CODE_READ_TIMEOUT_MS;
    while (true) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) return undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let routeSessionId: string | undefined;
      try {
        routeSessionId = await Promise.race([
          runtime.childRouteSessionId(paneId, observedAfter),
          new Promise<undefined>((resolve) => {
            timeout = setTimeout(() => resolve(undefined), remaining);
          }),
        ]);
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
      }
      if (performance.now() >= deadline) return undefined;
      if (routeSessionId !== undefined) return routeSessionId;
      const remainingAfterRead = deadline - performance.now();
      if (remainingAfterRead <= 0) break;
      await sleep(Math.min(50, remainingAfterRead));
    }
    return undefined;
  }

  const attachLauncher: AttachLauncher = {
    async attach({ paneId, sessionId }) {
      const startedAt = performance.now();
      const correlation = childCorrelation(sessionId);
      const split = splits.get(paneId);
      if (!split) {
        input.diagnostics?.record("attach.result", "failed", correlation);
        return false;
      }
      const fail = (): false => {
        // Revoke the launch so a late child cannot complete; the pane is left as is.
        runtime.retire(paneId);
        input.diagnostics?.record("attach.result", "failed", {
          ...correlation,
          elapsedMs: performance.now() - startedAt,
        });
        return false;
      };
      try {
        const deadline = Date.now() + input.completionTimeoutMs;
        const signal = AbortSignal.timeout(input.completionTimeoutMs);
        const session = await input.client.session.get({ sessionID: sessionId }, { signal });
        if (Date.now() >= deadline || input.isStopped()) return fail();
        if (session.id !== sessionId || !session.parentID) return fail();
        const target = await runtime.issueLaunch(
          split,
          {
            sessionId,
            incarnation: session.time.created,
            location: {
              directory: session.location.directory,
              workspaceID: input.workspaceID,
            },
          },
          randomUUID(),
        );
        if (target) input.diagnostics?.record("attach.result", "launch-issued", correlation);
        if (!target || Date.now() >= deadline || input.isStopped()) return fail();
        // The authority record and the dispatched command must be built from the
        // same env snapshot and diagnostic correlation, or the guard's exact
        // command match rejects the startup.
        const commandCorrelation = input.diagnostics?.isEnabled()
          ? {
              rootCorrelation: input.diagnostics.rootCorrelation(),
              childCorrelation: correlation.childCorrelation ?? 0,
              runtimeInstanceId: input.diagnostics.instanceId?.(),
            }
          : undefined;
        const authority = await runtime.registry.startupAuthority(
          target.launchId,
          process.env,
          commandCorrelation,
        );
        const command = buildPassiveTargetCommand(target, process.env, commandCorrelation);
        if (authority && command)
          input.diagnostics?.record("attach.result", "authority-confirmed", correlation);
        else input.diagnostics?.record("attach.result", "command-rejected", correlation);
        if (!authority || !command || Date.now() >= deadline || input.isStopped()) return fail();
        const run = await runtime.guarded.executeStartup(
          { kind: "run", paneId: target.pane.paneId, command, generation },
          authority,
          auth,
        );
        recordGuardResult(input.diagnostics, run, correlation.childCorrelation);
        // An unknown result already quarantines the guard; it is never retried here.
        if (run.status !== "applied") {
          input.diagnostics?.record("attach.result", "startup-rejected", correlation);
          return fail();
        }
        if (Date.now() >= deadline || input.isStopped()) return fail();

        // Success is the Root's own confirmation of the child's completion, followed by
        // continuously revalidated child evidence, never merely a started process.
        let confirmed = false;
        while (Date.now() < deadline && !input.isStopped()) {
          if (!confirmed) {
            confirmed = await runtime.confirmLaunch(target.launchId);
            if (confirmed)
              input.diagnostics?.record("attach.result", "completion-confirmed", correlation);
          }
          if (Date.now() >= deadline || input.isStopped()) break;
          if (confirmed) {
            const evidence = await runtime.childEvidence(target.pane.paneId);
            if (evidence && Date.now() < deadline && !input.isStopped()) {
              input.diagnostics?.record("attach.result", "evidence-confirmed", correlation);
              splits.delete(paneId);
              attachedSplits.set(paneId, {
                split,
                sessionId: target.child.sessionId,
              });
              return true;
            }
          }
          if (!(await runtime.owner.validate())) break;
          await sleep(input.completionPollMs);
        }
        input.diagnostics?.record("attach.result", "timeout", {
          ...correlation,
          elapsedMs: performance.now() - startedAt,
        });
        return fail();
      } catch {
        return fail();
      }
    },
  };

  async function rebalance(): Promise<void> {
    const root = runtime.owner.getBinding().pane;
    const ids = [...attachedSplits.keys()];
    let previous: ResizePaneInput | undefined;
    // One top-down correction per split at most. Reread geometry after each
    // operation; no retry after rejection, unknown or a non-progressing plan.
    for (let i = 0; i < ids.length - 1 && !input.isStopped(); i++) {
      const column = planManagedColumn(await herdr.getLayoutSnapshot(root.paneId), root, ids);
      const request = column?.resize;
      if (!request || sameResize(previous, request) || input.isStopped()) return;
      if (!(await herdrClient.resizePane(request))) return;
      previous = request;
    }
  }

  return {
    herdrClient,
    rebalance,
    attachLauncher,
    rollbackPane,
    closeDeletedPane,
    forget: () => {
      splits.clear();
      attachedSplits.clear();
    },
  };
}

/**
 * Builds the `startManagement` hook for the Native Root TUI. The returned cleanup
 * stops the subscription and the orchestrator; it never closes panes by itself.
 */
export function createNativeManagement(
  options: NativeManagementOptions,
): (runtime: RootRuntime) => Promise<() => Promise<void>> {
  return async (runtime) => {
    const location = options.ctx.location;
    if (!location?.directory) return async () => {};
    const binding = runtime.owner.getBinding();
    let stopped = false;

    const auth: AuthRequest = {
      profile: options.profile,
      limitedUseOptIn: options.limitedUseOptIn,
      async observe() {
        const [info, rest] = await Promise.all([
          options.ctx.client.server.info({
            signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS),
          }),
          options.observation?.(),
        ]);
        if (!rest) return;
        return {
          server: {
            pid: info.pid,
            version: info.version,
            canonicalUrl: canonicalServerUrl(info.urls[0]) ?? "",
          },
          ...rest,
        };
      },
    };

    let successfulActivationDiagnosis:
      | "management-started"
      | "limited-management-started"
      | "isolated-idle-close-started"
      | undefined;
    if (options.diagnose) {
      try {
        const binding = runtime.owner.getBinding();
        const observed = await auth.observe();
        options.diagnostics?.record(
          "authentication.result",
          observed ? "service-available" : "service-unavailable",
        );
        if (observed) {
          if (observed.credential !== "unknown") {
            options.diagnostics?.record(
              "authentication.result",
              observed.credential === "present" ? "credential-present" : "credential-absent",
            );
          }
        }
        const decision = checkAuthProfile(
          options.profile,
          {
            pid: binding.server.pid,
            version: binding.server.version,
            canonicalUrl: canonicalServerUrl(binding.server.urls[0]) ?? "",
          },
          observed,
          { limitedUseOptIn: options.limitedUseOptIn },
        );
        if (decision.allowed) {
          options.diagnostics?.record("authentication.result", "version-match");
          options.diagnostics?.record("authentication.result", "authenticated");
          successfulActivationDiagnosis = options.limitedUseOptIn
            ? options.isolatedIdleClose === true
              ? "isolated-idle-close-started"
              : "limited-management-started"
            : "management-started";
        } else {
          if (decision.reason === "version-mismatch")
            options.diagnostics?.record("authentication.result", "version-mismatch");
          else if (decision.reason === "server-mismatch")
            options.diagnostics?.record("authentication.result", "guard-denied");
          else options.diagnostics?.record("authentication.result", "version-match");
          options.diagnostics?.record("authentication.result", "authentication-denied");
          options.diagnose(
            decision.reason === "version-mismatch" || decision.reason === "server-mismatch"
              ? "version-mismatch"
              : "authentication-not-established",
          );
        }
      } catch {
        options.diagnostics?.record("authentication.result", "service-unavailable");
        options.diagnose("authentication-not-established");
      }
    }

    const registry = createChildSessionRegistry();
    const ownershipResolver = createObservedOwnership({
      client: options.ctx.client,
      rootSessionId: binding.session.id,
      rootIncarnation: binding.session.created,
      location,
      registry,
      diagnostics: options.diagnostics,
    });
    const adapters = createGuardedAdapters({
      runtime,
      herdr: options.herdr,
      client: options.ctx.client,
      workspaceID: location.workspaceID ?? null,
      maxPanes: options.config.maxPanes,
      registry,
      auth,
      completionTimeoutMs: options.completionTimeoutMs ?? DEFAULT_COMPLETION_TIMEOUT_MS,
      completionPollMs: options.completionPollMs ?? DEFAULT_COMPLETION_POLL_MS,
      isStopped: () => stopped,
      diagnostics: options.diagnostics,
    });
    const orchestrator = createPaneOrchestrator({
      paneId: binding.pane.paneId,
      serverUrl: new URL(binding.server.urls[0]),
      directory: location.directory,
      config: options.config,
      herdrClient: adapters.herdrClient,
      ownershipResolver,
      registry,
      attachLauncher: adapters.attachLauncher,
      logger: silentLogger,
      rollbackPane: adapters.rollbackPane,
      closeDeletedPane: adapters.closeDeletedPane,
      rebalance: adapters.rebalance,
      automaticIdleClose: options.labIdleCloseEntry !== true || options.isolatedIdleClose === true,
      diagnostics: options.diagnostics,
    });

    const subscriptionStartedAt = performance.now();
    const onEvent = ({ details }: { details: unknown }) => {
      if (stopped) return;
      const type =
        typeof details === "object" &&
        details !== null &&
        "type" in details &&
        typeof details.type === "string"
          ? details.type
          : "";
      const received =
        type === "session.created"
          ? "session-created"
          : type === "session.status"
            ? "session-status"
            : type === "session.idle" ||
                type === "session.execution.succeeded" ||
                type === "session.execution.failed" ||
                type === "session.execution.interrupted"
              ? "session-idle"
              : type === "session.deleted"
                ? "session-deleted"
                : type.startsWith("message.") ||
                    type === "session.execution.started" ||
                    type === "session.step.started" ||
                    type === "session.text.started" ||
                    type === "session.reasoning.started" ||
                    type === "session.tool.called"
                  ? "activity"
                  : "other";
      options.diagnostics?.record("event.received", received);
      // Only documented, session-scoped 2.3.2 payloads in the Root's own directory pass.
      const event = normalizeV2Event(
        details as unknown as V2Event,
        location.directory,
        options.diagnostics,
      );
      if (!event) return;
      const sessionId = normalizedSessionId(event);
      const correlation =
        sessionId && options.diagnostics
          ? { childCorrelation: options.diagnostics.correlateChild(sessionId) }
          : undefined;
      // Concurrent on purpose: the orchestrator's own gates handle interleaving.
      void orchestrator.handleEvent(event).then(
        () => options.diagnostics?.record("event.processing", "completed", correlation),
        () => options.diagnostics?.record("event.processing", "failed", correlation),
      );
    };
    let unsubscribe: () => void;
    try {
      unsubscribe = options.ctx.data.listen(onEvent);
    } catch (error) {
      options.diagnostics?.record("event.subscription", "failed");
      options.diagnostics?.record("management.start", "denied");
      throw error;
    }
    options.diagnostics?.record("event.subscription", "started", {
      elapsedMs: performance.now() - subscriptionStartedAt,
    });
    options.diagnostics?.record("management.start", "started", {
      flag: options.limitedUseOptIn === true,
    });
    if (successfulActivationDiagnosis) options.diagnose?.(successfulActivationDiagnosis);

    return async () => {
      stopped = true;
      options.diagnostics?.record("management.stop", "started");
      unsubscribe();
      options.diagnostics?.record("event.subscription", "stopped");
      await orchestrator.dispose();
      adapters.forget();
      options.diagnostics?.record("management.stop", "completed");
    };
  };
}
