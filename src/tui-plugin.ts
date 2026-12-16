import type { Plugin } from "@opencode/plugin/tui";
import { resolveAuthActivation, resolveAuthProfile } from "./auth-catalog.js";
import type { AuthObservation } from "./auth-profile.js";
import { type ChildPanesOptions, parseConfig, resolveActivationPolicy } from "./config.js";
import { createTypedHerdrClient } from "./herdr-client.js";
import { herdrSessionIdentity } from "./herdr-session.js";
import { createNativeManagement } from "./native-management.js";
import { OPEN_CODE_READ_TIMEOUT_MS } from "./open-code-read.js";
import { createPassiveManagement } from "./passive-attach.js";
import { createPassiveStorageChannel } from "./passive-channel.js";
import {
  type ChildStatusPublishOutcome,
  type PassiveSessionInput,
  publishChildCompletion,
  publishChildStatusOutcome,
  showExistingPassiveSession,
} from "./passive-existing.js";
import { decodePassiveTarget } from "./passive-target.js";
import { loadedPluginBuildIdentity } from "./plugin-build-identity.js";
import { createDefaultRootAuthObservation } from "./root-auth-observation.js";
import { createRootEvidenceProvider, startRootEvidenceResponder } from "./root-evidence.js";
import { createRootObserver } from "./root-observer.js";
import { type RootRuntime, type RootRuntimeController, createRootRuntime } from "./root-runtime.js";
import {
  DIAGNOSTIC_CHILD_CORRELATION_ENV,
  DIAGNOSTIC_INSTANCE_ENV,
  DIAGNOSTIC_ROOT_CORRELATION_ENV,
  type RuntimeDiagnostics,
  createRuntimeDiagnostics,
} from "./runtime-diagnostics.js";
import { canonicalServerUrl } from "./server-url.js";

type Context = Plugin.Context;
type Passive = ReturnType<typeof createPassiveManagement>;
type TypedClient = ReturnType<typeof createTypedHerdrClient>;
type Management = void | (() => void | Promise<void>);

const DEFAULT_POLL_MS = 1_000;
const DEFAULT_HEARTBEAT_MS = 2_000;
const DEFAULT_RETRY_MS = 5_000;
const LOADED_PLUGIN_BUILD_IDENTITY = loadedPluginBuildIdentity(import.meta.url);

export interface TuiDependencies {
  readonly env?: NodeJS.ProcessEnv;
  readonly herdr?: TypedClient;
  readonly diagnostics?: RuntimeDiagnostics;
  readonly buildIdentity?: string;
  /**
   * Set only by the isolated Runtime Lab entry (`src/lab-tui.ts`, shipped outside the
   * package). The product entry never sets it, so Lab environment variables alone can
   * never enable automatic Idle Close.
   */
  readonly labIdleCloseEntry?: boolean;
  /** Root supervision interval: owner revalidation and (re)acquisition. */
  readonly pollMs?: number;
  /** Evidence/status pulse interval; the 5 s pulse TTL bounds staleness. */
  readonly heartbeatMs?: number;
  /** Back-off after management failed to start for an acquired owner. */
  readonly retryMs?: number;
  /**
   * Root-only seam for the orchestrator. Without it the Root holds its owner and
   * answers evidence queries but performs no pane management at all.
   */
  readonly startManagement?: (runtime: RootRuntime) => Management | Promise<Management>;
  /**
   * Non-secret authentication observations for the Guard. The default is the real
   * Root observation (public service discovery plus authenticated and anonymous
   * read-only probes); tests and isolated verification may substitute it.
   */
  readonly authObservation?: () => Promise<Omit<AuthObservation, "server"> | undefined>;
  readonly completionTimeoutMs?: number;
  readonly completionPollMs?: number;
}

/**
 * Pane management exists only for an explicit opt-in to an approved profile or the
 * fixed candidate activation policy. Anything else leaves the Root as a bare evidence
 * owner, and there is deliberately no fallback to any other attach path.
 */
function resolveManagement(
  ctx: Context,
  env: NodeJS.ProcessEnv,
  herdr: TypedClient,
  deps: TuiDependencies,
  profile: string | undefined,
  observation: () => Promise<Omit<AuthObservation, "server"> | undefined>,
  config = parseConfig(env),
  explicitlyOptedIn = explicitlyEnabled(env.HERDR_CHILD_PANES),
): TuiDependencies["startManagement"] {
  if (deps.startManagement) return deps.startManagement;
  const limitedUseSelected =
    env.HERDR_CHILD_PANES_LIMITED_USE === "1" && explicitlyEnabled(env.HERDR_CHILD_PANES);
  const activation = resolveAuthActivation(
    profile,
    activationEnabled(profile, config.enabled, explicitlyOptedIn),
    limitedUseSelected,
  );
  if (!profile || activation.kind === "denied") return;
  const limitedUseOptIn = activation.kind === "limited";
  return createNativeManagement({
    isolatedIdleClose: deps.labIdleCloseEntry === true && isolatedIdleCloseSelected(env),
    labIdleCloseEntry: deps.labIdleCloseEntry === true,
    ctx,
    herdr,
    config,
    profile,
    limitedUseOptIn,
    diagnose: (status) => showActivationDiagnostic(ctx, status),
    diagnostics: deps.diagnostics,
    observation,
    completionTimeoutMs: deps.completionTimeoutMs,
    completionPollMs: deps.completionPollMs,
  });
}

async function selectAuthProfile(
  ctx: Context,
  env: NodeJS.ProcessEnv,
  observation: () => Promise<Omit<AuthObservation, "server"> | undefined>,
  explicitlyOptedIn: boolean,
): Promise<string | undefined> {
  const configuredProfile = env.HERDR_CHILD_PANES_AUTH_PROFILE;
  if (configuredProfile !== undefined) return nonEmpty(configuredProfile);
  if (!explicitlyOptedIn) return;

  try {
    const [server, auth] = await Promise.all([
      ctx.client.server.info({ signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS) }),
      observation(),
    ]);
    if (!auth) return;
    return resolveAuthProfile({
      server: {
        pid: server.pid,
        version: server.version,
        canonicalUrl: canonicalServerUrl(server.urls[0]) ?? "",
      },
      ...auth,
    });
  } catch {
    return;
  }
}

function activationEnabled(
  profile: string | undefined,
  enabled: boolean,
  explicitlyOptedIn: boolean,
): boolean {
  if (!enabled) return false;
  return profile === "candidate-a-local-service-2.5.1" ? explicitlyOptedIn : enabled;
}

function childPanesOptions(options: Plugin.Context["options"]): ChildPanesOptions {
  const value = options.childPanes;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const childPanes = value as Record<string, unknown>;
  return {
    enabled: childPanes.enabled,
    maxPanes: childPanes.maxPanes,
  };
}

/**
 * The Lab entry needs its own valid Lab ID and exact opt-in for automatic Idle
 * Close. Product entry policy is independent. Every close still needs fresh
 * child evidence and the existing guards.
 */
function isolatedIdleCloseSelected(env: NodeJS.ProcessEnv): boolean {
  return (
    env.HERDR_CHILD_PANES_LAB_IDLE_CLOSE === "1" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/.test(env.HERDR_RUNTIME_LAB_ID ?? "")
  );
}

function explicitlyEnabled(value: string | undefined): boolean {
  if (value === undefined || value.trim() !== value) return false;
  return ["1", "true", "yes"].includes(value.toLowerCase());
}

function diagnosticCorrelation(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d{0,15}$/.test(value)) return;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

interface HerdrEnvironment {
  readonly paneId: string;
  readonly herdrSession: string;
  readonly socketPath: string;
}

function nonEmpty(value: string | undefined): string | undefined {
  return typeof value === "string" && value.trim() === value && value !== "" ? value : undefined;
}

function herdrEnvironment(env: NodeJS.ProcessEnv): HerdrEnvironment | undefined {
  const paneId = nonEmpty(env.HERDR_PANE_ID);
  const herdrSession = herdrSessionIdentity(env);
  const socketPath = nonEmpty(env.HERDR_SOCKET_PATH);
  if (!nonEmpty(env.HERDR_ENV) || !paneId || !herdrSession || !socketPath) return;
  return { paneId, herdrSession, socketPath };
}

/**
 * Native TUI entry. A process started with any passive marker is a viewer for its
 * whole lifetime and never reaches the Root path, whatever its handoff contains.
 */
export async function setupTui(
  ctx: Context,
  deps: TuiDependencies = {},
): Promise<Plugin.Cleanup | undefined> {
  let diagnostics = deps.diagnostics;
  try {
    const env = deps.env ?? process.env;
    diagnostics ??= createRuntimeDiagnostics({
      enabled: explicitlyEnabled(env.HERDR_CHILD_PANES_DEBUG),
      runtimeInstanceId:
        env.HERDR_CHILD_PANES_PASSIVE === "1" ? env[DIAGNOSTIC_INSTANCE_ENV] : undefined,
      buildIdentity: deps.buildIdentity ?? LOADED_PLUGIN_BUILD_IDENTITY,
      rootCorrelation: diagnosticCorrelation(env[DIAGNOSTIC_ROOT_CORRELATION_ENV]),
      childCorrelation: diagnosticCorrelation(env[DIAGNOSTIC_CHILD_CORRELATION_ENV]),
    });
    diagnostics.record("activation.setup", "started");
    const passive = createPassiveManagement(env);
    const herdr = deps.herdr ?? createTypedHerdrClient();
    if (passive.passive) {
      diagnostics.record("activation.setup", "passive");
      return await setupPassiveChild(ctx, env, passive, herdr, { ...deps, diagnostics });
    }
    diagnostics.record("activation.setup", "root");
    return await setupRoot(ctx, env, passive, herdr, { ...deps, diagnostics });
  } catch {
    diagnostics?.record("activation.setup", "failed");
    // A failed setup must never disturb OpenCode; nothing is left half-started.
    return;
  }
}

interface ActiveRoot {
  readonly owner: { validate(): Promise<boolean> };
  readonly controller: RootRuntimeController;
  readonly responder: { stop(): Promise<void> };
  readonly management: Management;
}

async function setupRoot(
  ctx: Context,
  env: NodeJS.ProcessEnv,
  passive: Passive,
  herdr: TypedClient,
  deps: TuiDependencies,
): Promise<Plugin.Cleanup | undefined> {
  const prerequisites = herdrEnvironment(env);
  const diagnostics = deps.diagnostics;
  if (!prerequisites) {
    diagnostics?.record("activation.setup", "missing-herdr-environment");
    showActivationDiagnostic(ctx, "herdr-environment-missing");
    return;
  }
  const options = childPanesOptions(ctx.options);
  const activationPolicy = resolveActivationPolicy(env, options);
  const config = parseConfig(env, options);
  const explicitlyOptedIn = activationPolicy.explicitlyOptedIn;
  if (!activationPolicy.enabled) {
    diagnostics?.record("activation.decision", "disabled");
    showActivationDiagnostic(ctx, "activation-disabled");
    return;
  }
  const observation = deps.authObservation ?? createDefaultRootAuthObservation(ctx);
  const profile = await selectAuthProfile(ctx, env, observation, explicitlyOptedIn);
  const isEnabled = activationEnabled(profile, activationPolicy.enabled, explicitlyOptedIn);
  diagnostics?.record("activation.decision", isEnabled ? "enabled" : "disabled");
  if (!isEnabled) {
    showActivationDiagnostic(ctx, "activation-disabled");
    return;
  }
  const limitedUseSelected =
    env.HERDR_CHILD_PANES_LIMITED_USE === "1" && explicitlyEnabled(env.HERDR_CHILD_PANES);
  const activation = resolveAuthActivation(profile, isEnabled, limitedUseSelected);
  diagnostics?.record(
    "activation.decision",
    activation.kind === "denied" ? activation.reason : activation.kind,
    { flag: profile !== undefined },
  );
  if (activation.kind === "denied") {
    showActivationDiagnostic(ctx, activation.reason);
  }

  const observe = createRootObserver({
    route: () => ctx.ui.router.current(),
    serverInfo: () =>
      ctx.client.server.info({ signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS) }),
    sessionGet: (id) =>
      ctx.client.session.get(
        { sessionID: id },
        { signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS) },
      ),
    paneGet: async (id) => {
      const pane = await herdr.getPane(id);
      return pane.status === "found" ? pane.pane : null;
    },
    context: { ...prerequisites, passive: false },
    diagnostics,
  });
  const startManagement = resolveManagement(
    ctx,
    env,
    herdr,
    deps,
    profile,
    observation,
    config,
    explicitlyOptedIn,
  );
  const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const retryMs = deps.retryMs ?? DEFAULT_RETRY_MS;

  let active: ActiveRoot | undefined;
  let closing: ActiveRoot | undefined;
  let orphan: { release(): Promise<boolean> } | undefined;
  let ownershipDiagnosticSent = false;
  let nextAttempt = 0;
  let disposed = false;
  let running: Promise<void> | undefined;

  /** Returns true once the owner lock is really released. */
  async function stop(root: ActiveRoot): Promise<boolean> {
    try {
      if (typeof root.management === "function") await root.management();
    } catch {
      /* Cleanup failures must not keep the owner alive. */
    }
    root.controller.stop();
    await root.responder.stop().catch(() => undefined);
    // No shutdown evidence is supplied: an unresolved recovery marker is retained, never cleared.
    return (await root.controller.guarded.shutdown()) !== "pending";
  }

  async function attempt(): Promise<void> {
    let failed = false;
    const owner = await passive.start({ observe, diagnostics }, async (acquired) => {
      const controller = createRootRuntime({
        owner: acquired,
        host: ctx,
        herdr,
        heartbeatMs,
        diagnostics,
      });
      const responder = await startRootEvidenceResponder({
        owner: acquired,
        registry: controller.registry,
      });
      if (!responder) {
        failed = true;
        controller.stop();
        throw new Error("evidence responder unavailable");
      }
      try {
        const management = await startManagement?.(controller.runtime);
        diagnostics?.record("ownership.guard", "owner-acquired");
        active = { owner: acquired, controller, responder, management };
      } catch (error) {
        failed = true;
        controller.stop();
        await responder.stop().catch(() => undefined);
        throw error;
      }
    });
    if (failed) nextAttempt = Date.now() + retryMs;
    if (owner && !active) orphan = owner;
    if (!owner && !active && !ownershipDiagnosticSent) {
      ownershipDiagnosticSent = true;
      showActivationDiagnostic(ctx, "ownership-not-established");
    }
  }

  async function step(): Promise<void> {
    if (disposed) return;
    try {
      if (orphan) {
        if (await orphan.release()) orphan = undefined;
      } else if (closing) {
        if (await stop(closing)) closing = undefined;
      } else if (active) {
        if (!(await active.owner.validate())) {
          const ending = active;
          active = undefined;
          if (!(await stop(ending))) closing = ending;
        }
      } else if (Date.now() >= nextAttempt) {
        await attempt();
      }
    } catch {
      /* Fail closed: the next step re-observes from scratch. */
    }
  }

  const tick = () => {
    if (running) return running;
    const task = step();
    const current = task.finally(() => {
      if (running === current) running = undefined;
    });
    running = current;
    return current;
  };
  await tick();
  const timer = setInterval(() => void tick(), deps.pollMs ?? DEFAULT_POLL_MS);

  let disposal: Promise<void> | undefined;
  return () => {
    disposal ??= (async () => {
      disposed = true;
      clearInterval(timer);
      await running?.catch(() => undefined);
      const pending = [closing, active].filter((root): root is ActiveRoot => root !== undefined);
      closing = undefined;
      active = undefined;
      for (const root of pending) await stop(root).catch(() => undefined);
      if (orphan) await orphan.release().catch(() => undefined);
    })();
    return disposal;
  };
}

function showActivationDiagnostic(
  ctx: Context,
  status:
    | "profile-unset"
    | "profile-invalid"
    | "activation-disabled"
    | "limited-use-not-selected"
    | "unapproved-profile"
    | "herdr-environment-missing"
    | "version-mismatch"
    | "authentication-not-established"
    | "ownership-not-established"
    | "management-started"
    | "limited-management-started"
    | "isolated-idle-close-started",
): void {
  const message: Record<typeof status, string> = {
    "profile-unset": "認証Profileが未設定です。",
    "profile-invalid": "認証ProfileがCatalogにありません。",
    "activation-disabled": "Child Pane機能が無効です。",
    "limited-use-not-selected": "2.5.1限定利用の明示opt-inがありません。",
    "unapproved-profile": "この認証Profileは承認されていません。",
    "herdr-environment-missing": "HerdrのRoot環境情報が不足しています。",
    "version-mismatch": "OpenCode / Herdr / ProtocolのVersionがPolicyと一致しません。",
    "authentication-not-established": "登録ServiceのCredentialまたは認証を確認できません。",
    "ownership-not-established": "Root Paneの所有権を確認できません。",
    "management-started": "Child Pane管理を開始しました。",
    "limited-management-started": "限定管理を開始しました。自動Idle Closeは無効です。",
    "isolated-idle-close-started": "隔離Lab限定で自動Idle Closeを有効にして管理を開始しました。",
  };
  try {
    ctx.ui.toast.show({
      title: "Herdr Child Panes",
      message: message[status],
      variant: "warning",
      duration: 8_000,
    });
  } catch {
    // Diagnostics must never interfere with OpenCode startup.
  }
}

function childPaneContext(env: NodeJS.ProcessEnv): PassiveSessionInput["paneContext"] | undefined {
  const paneId = nonEmpty(env.HERDR_PANE_ID);
  const herdrSession = herdrSessionIdentity(env);
  const socketPath = nonEmpty(env.HERDR_SOCKET_PATH);
  const workspaceId = nonEmpty(env.HERDR_WORKSPACE_ID);
  const tabId = nonEmpty(env.HERDR_TAB_ID);
  if (!nonEmpty(env.HERDR_ENV) || !paneId || !herdrSession || !socketPath || !workspaceId || !tabId)
    return;
  return { paneId, herdrSession, socketPath, workspaceId, tabId };
}

async function setupPassiveChild(
  ctx: Context,
  env: NodeJS.ProcessEnv,
  passive: Passive,
  herdr: TypedClient,
  deps: TuiDependencies,
): Promise<Plugin.Cleanup | undefined> {
  const diagnostics = deps.diagnostics;
  // Whatever happens below, this instance never acquires an owner or starts management.
  // Only the exact marker the launcher sets may attach; any other value is inert.
  if (env.HERDR_CHILD_PANES_PASSIVE !== "1") return;
  const encoded = env.HERDR_CHILD_PANES_TARGET;
  const target = decodePassiveTarget(encoded);
  const paneContext = childPaneContext(env);
  if (!target || !paneContext) return;

  const channel = createPassiveStorageChannel(ctx.storage, target.launchId);
  const live = createRootEvidenceProvider({ encodedTarget: encoded });
  const base = {
    passive,
    encoded,
    client: {
      server: {
        info: () =>
          ctx.client.server.info({ signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS) }),
      },
      session: {
        get: (request: { sessionID: string }) =>
          ctx.client.session.get(request, {
            signal: AbortSignal.timeout(OPEN_CODE_READ_TIMEOUT_MS),
          }),
      },
    },
    router: {
      navigate: (destination: { type: "session"; sessionID: string }) =>
        ctx.ui.router.navigate(destination),
      current: () => ctx.ui.router.current(),
    },
    location: () => ctx.location,
    paneContext,
    paneClient: herdr,
  };
  const correlation = diagnostics?.correlateChild(target.child.sessionId);
  const diagnosticMetadata = correlation === undefined ? {} : { childCorrelation: correlation };
  // The initial attach needs the live Root and the storage pulse to agree. Enduring
  // status afterwards relies on the pulse alone, as the live evidence expires with the launch TTL.
  const attachInput: PassiveSessionInput = {
    ...base,
    launchEvidence: async () => {
      const [stored, current] = await Promise.all([channel.readLaunch(), live()]);
      if (!stored || !current || JSON.stringify(stored) !== JSON.stringify(current)) return;
      return current;
    },
  };
  const statusInput: PassiveSessionInput = { ...base, launchEvidence: channel.readLaunch };

  let disposed = false;
  let attached = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> = Promise.resolve();
  let heartbeat: Promise<ChildStatusPublishOutcome> | undefined;
  let lastHeartbeatAt: number | undefined;

  const run = async () => {
    const result = await showExistingPassiveSession(attachInput);
    diagnostics?.record(
      "attach.result",
      result.status === "attached" ? "passive-attached" : "passive-rejected",
      diagnosticMetadata,
    );
    if (disposed || result.status !== "attached") return;
    // The authenticated client has now verified and navigated to the Root-issued
    // existing session. Scrub only this process's future subprocess environment.
    if (env === process.env) {
      Reflect.deleteProperty(process.env, "OPENCODE_PASSWORD");
      Reflect.deleteProperty(process.env, "OPENCODE_SERVER_PASSWORD");
    }
    attached = true;
    if (!(await publishChildCompletion(result, channel.writeCompletion))) return;
    const beat = (): Promise<ChildStatusPublishOutcome> => {
      if (disposed) return Promise.resolve("cleared");
      if (heartbeat) return heartbeat;
      const attempt = publishChildStatusOutcome(result, statusInput, channel.writeStatus).then(
        (outcome) => {
          const observedAt = Date.now();
          diagnostics?.record("child.heartbeat", outcome, {
            ...diagnosticMetadata,
            ...(lastHeartbeatAt === undefined ? {} : { elapsedMs: observedAt - lastHeartbeatAt }),
            ttlMs: 5_000,
          });
          if (outcome === "active" || outcome === "route-only") lastHeartbeatAt = observedAt;
          if ((outcome === "cleared" || outcome === "failed") && timer !== undefined) {
            clearInterval(timer);
            timer = undefined;
          }
          return outcome;
        },
      );
      heartbeat = attempt;
      void attempt.then(
        () => {
          if (heartbeat === attempt) heartbeat = undefined;
        },
        () => {
          if (heartbeat === attempt) heartbeat = undefined;
        },
      );
      return attempt;
    };
    const firstPulse = await beat();
    if ((firstPulse !== "active" && firstPulse !== "route-only") || disposed) return;
    timer = setInterval(() => void beat(), deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  };
  running = run().catch(() => {
    diagnostics?.record("event.processing", "failed", diagnosticMetadata);
  });

  let disposal: Promise<void> | undefined;
  return () => {
    disposal ??= (async () => {
      disposed = true;
      if (timer !== undefined) clearInterval(timer);
      await running;
      await heartbeat?.catch(() => false);
      if (attached) await channel.writeStatus(undefined).catch(() => undefined);
    })();
    return disposal;
  };
}
