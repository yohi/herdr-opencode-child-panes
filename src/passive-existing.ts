import type { Plugin } from "@opencode/plugin/tui";
import type { createTypedHerdrClient } from "./herdr-client.js";
import type { createPassiveManagement } from "./passive-attach.js";
import { consumePassiveTarget } from "./passive-replay.js";
import {
  type PassiveTarget,
  correlatePassiveTarget,
  decodePassiveTarget,
  decodePassiveTargetShape,
} from "./passive-target.js";
import { canonicalServerUrl } from "./server-url.js";

type Context = Plugin.Context;
type Session = Awaited<ReturnType<Context["client"]["session"]["get"]>>;
type Server = Awaited<ReturnType<Context["client"]["server"]["info"]>>;
type Location = NonNullable<Context["location"]>;
type PaneClient = Pick<ReturnType<typeof createTypedHerdrClient>, "getPane">;
type Passive = ReturnType<typeof createPassiveManagement>;

export interface PassiveSessionInput {
  readonly passive: Passive;
  readonly encoded: string | undefined;
  /** Independent, currently valid Root-issued launch evidence; unavailable evidence must return undefined. */
  readonly launchEvidence: () => Promise<PassiveTarget | undefined>;
  readonly client: {
    readonly server: { info(): Promise<Pick<Server, "pid" | "version" | "urls">> };
    readonly session: {
      get(input: { sessionID: string }): Promise<
        Pick<Session, "id" | "parentID" | "time" | "location">
      >;
    };
  };
  readonly router: {
    navigate(destination: { type: "session"; sessionID: string }): void;
    current(): ReturnType<Context["ui"]["router"]["current"]>;
  };
  readonly location: () => Location | undefined;
  readonly paneContext: Pick<
    PassiveTarget["pane"],
    "paneId" | "herdrSession" | "socketPath" | "workspaceId" | "tabId"
  >;
  readonly paneClient: PaneClient;
}

export type PassiveSessionResult =
  | { readonly status: "attached"; readonly target: PassiveTarget }
  | { readonly status: "rejected"; readonly reason: string };

export interface ChildCompletion {
  readonly version: 1;
  readonly target: PassiveTarget;
  readonly completedAt: number;
}
export interface ChildStatus {
  readonly version: 1;
  readonly target: PassiveTarget;
  readonly routeSessionId: string;
  readonly observedAt: number;
  readonly expiresAt: number;
}
const confirmedResults = new WeakMap<object, string>();
const statusUpdates = new WeakMap<object, Promise<void>>();

export type ChildStatusPublishOutcome = "active" | "route-only" | "cleared" | "failed";

/** Only an unmodified local result from successful post-navigation checks can be published. */
export function createChildCompletion(result: PassiveSessionResult): ChildCompletion | undefined {
  try {
    if (result.status !== "attached" || confirmedResults.get(result) !== JSON.stringify(result))
      return;
    if (!decodePassiveTarget(JSON.stringify(result.target))) return;
    return { version: 1, target: structuredClone(result.target), completedAt: Date.now() };
  } catch {
    return;
  }
}

/** Writes non-secret completion through the supplied existing storage adapter. */
export async function publishChildCompletion(
  result: PassiveSessionResult,
  write: (completion: ChildCompletion) => Promise<void>,
): Promise<boolean> {
  const completion = createChildCompletion(result);
  if (!completion) return false;
  try {
    await write(completion);
    return true;
  } catch {
    return false;
  }
}

class Denied extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
function requireCondition(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Denied(reason);
}

export type TargetObservationInput = Pick<
  PassiveSessionInput,
  "encoded" | "launchEvidence" | "client" | "location" | "paneContext" | "paneClient"
>;

/** Read-only observations; throws when the target cannot be independently confirmed. */
async function observe(
  input: TargetObservationInput,
  target: PassiveTarget,
  active: boolean,
): Promise<string> {
  function matches(evidence: PassiveTarget | undefined): boolean {
    if (!evidence) return false;
    if (!active) return Boolean(correlatePassiveTarget(input.encoded, evidence));
    try {
      const handoff = decodePassiveTargetShape(input.encoded);
      const independent = decodePassiveTargetShape(JSON.stringify(evidence));
      const bound = JSON.stringify(target);
      return JSON.stringify(handoff) === bound && JSON.stringify(independent) === bound;
    } catch {
      return false;
    }
  }
  const evidence = await input.launchEvidence();
  requireCondition(matches(evidence), "launch-invalid");
  const info = await input.client.server.info();
  requireCondition(
    info.pid === target.server.pid &&
      info.version === target.server.version &&
      canonicalServerUrl(info.urls[0]) === target.server.canonicalUrl,
    "server-mismatch",
  );
  const context = input.paneContext;
  requireCondition(
    context.paneId === target.pane.paneId &&
      context.herdrSession === target.pane.herdrSession &&
      context.socketPath === target.pane.socketPath &&
      context.workspaceId === target.pane.workspaceId &&
      context.tabId === target.pane.tabId,
    "pane-mismatch",
  );
  const pane = await input.paneClient.getPane(context.paneId);
  requireCondition(pane.status === "found", "pane-unavailable");
  requireCondition(
    pane.pane.pane_id === target.pane.paneId &&
      pane.pane.terminal_id === target.pane.terminalId &&
      pane.pane.workspace_id === target.pane.workspaceId &&
      pane.pane.tab_id === target.pane.tabId,
    "pane-mismatch",
  );
  const location = input.location();
  requireCondition(
    location &&
      location.directory === target.child.location.directory &&
      (location.workspaceID ?? null) === target.child.location.workspaceID,
    "location-mismatch",
  );
  return observeAncestry(input, target, matches);
}

async function observeAncestry(
  input: TargetObservationInput,
  target: PassiveTarget,
  matches: (evidence: PassiveTarget | undefined) => boolean,
): Promise<string> {
  const visited = new Set<string>();
  const chain: Array<[string, number, string | null]> = [];
  let id = target.child.sessionId;
  for (let depth = 0; depth < 64; depth++) {
    requireCondition(!visited.has(id), "ancestry-cycle");
    visited.add(id);
    let session: Pick<Session, "id" | "parentID" | "time" | "location">;
    try {
      session = await input.client.session.get({ sessionID: id });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "SessionNotFoundError"
      )
        throw new Denied("session-missing");
      throw new Denied("session-unavailable");
    }
    requireCondition(
      session && session.id === id && Number.isFinite(session.time?.created),
      "session-invalid",
    );
    requireCondition(
      session.location?.directory === target.child.location.directory,
      "location-mismatch",
    );
    chain.push([id, session.time.created, session.parentID ?? null]);
    if (id === target.child.sessionId)
      requireCondition(
        session.time.created === target.child.incarnation && id !== target.root.sessionId,
        "child-mismatch",
      );
    if (id === target.root.sessionId) {
      requireCondition(
        session.time.created === target.root.incarnation && session.parentID === undefined,
        "root-mismatch",
      );
      const latestEvidence = await input.launchEvidence();
      requireCondition(matches(latestEvidence), "launch-invalid");
      return JSON.stringify(chain);
    }
    requireCondition(
      typeof session.parentID === "string" && session.parentID.length > 0,
      "ancestry-mismatch",
    );
    id = session.parentID;
  }
  throw new Denied("ancestry-depth");
}

export function observePassiveTarget(
  input: TargetObservationInput,
  target: PassiveTarget,
): Promise<string> {
  return observe(input, target, false);
}

/** Only use after a Root-confirmed launch; this does not itself grant authority. */
export function observeActiveTarget(
  input: TargetObservationInput,
  target: PassiveTarget,
): Promise<string> {
  return observe(input, target, true);
}

/**
 * Caller schedules this heartbeat. An unsuccessful observation publishes only
 * a route hint (never child evidence), or clears it when no session is routed.
 */
export function publishChildStatus(
  result: PassiveSessionResult,
  supplied: PassiveSessionInput,
  write: (status: ChildStatus | undefined) => Promise<void>,
): Promise<boolean> {
  return publishChildStatusOutcome(result, supplied, write).then((outcome) => outcome === "active");
}

/** Distinguishes an observed route hint from an active child-evidence pulse. */
export function publishChildStatusOutcome(
  result: PassiveSessionResult,
  supplied: PassiveSessionInput,
  write: (status: ChildStatus | undefined) => Promise<void>,
): Promise<ChildStatusPublishOutcome> {
  const previous = statusUpdates.get(result) ?? Promise.resolve();
  const update = previous.then(() => publishChildStatusNow(result, supplied, write));
  statusUpdates.set(
    result,
    update.then(
      () => undefined,
      () => undefined,
    ),
  );
  return update;
}

async function publishChildStatusNow(
  result: PassiveSessionResult,
  supplied: PassiveSessionInput,
  write: (status: ChildStatus | undefined) => Promise<void>,
): Promise<ChildStatusPublishOutcome> {
  let routeTarget: PassiveTarget | undefined;
  let routeInput: PassiveSessionInput | undefined;
  let allowRouteHint = false;
  try {
    requireCondition(
      result.status === "attached" && confirmedResults.get(result) === JSON.stringify(result),
      "unconfirmed",
    );
    const target = structuredClone(result.target);
    routeTarget = target;
    const input = { ...supplied, paneContext: { ...supplied.paneContext } };
    routeInput = input;
    requireCondition(input.passive.passive, "not-passive");
    allowRouteHint = true;
    const current = input.router.current();
    requireCondition(
      current.type === "session" && current.sessionID === target.child.sessionId,
      "route-mismatch",
    );
    await observeActiveTarget(input, target);
    const latest = input.router.current();
    requireCondition(
      latest.type === "session" && latest.sessionID === target.child.sessionId,
      "route-mismatch",
    );
    const observedAt = Date.now();
    await write({
      version: 1,
      target,
      routeSessionId: target.child.sessionId,
      observedAt,
      expiresAt: observedAt + 5_000,
    });
    return "active";
  } catch {
    try {
      const current = allowRouteHint ? routeInput?.router.current() : undefined;
      if (
        routeTarget &&
        current?.type === "session" &&
        current.sessionID.length > 0 &&
        current.sessionID.length <= 1_024
      ) {
        const observedAt = Date.now();
        await write({
          version: 1,
          target: routeTarget,
          routeSessionId: current.sessionID,
          observedAt,
          expiresAt: observedAt + 5_000,
        });
        return "route-only";
      }
      await write(undefined);
      return "cleared";
    } catch {
      return "failed";
    }
  }
}

/** Child-side confirmation only; this neither signals Root success nor provides enduring ownership. */
export async function showExistingPassiveSession(
  supplied: PassiveSessionInput,
): Promise<PassiveSessionResult> {
  try {
    const input = { ...supplied, paneContext: { ...supplied.paneContext } };
    requireCondition(input.passive.passive, "not-passive");
    const target = decodePassiveTarget(input.encoded);
    requireCondition(target, "invalid-target");
    const before = await observePassiveTarget(input, target);
    const evidence = await input.launchEvidence();
    requireCondition(evidence && correlatePassiveTarget(input.encoded, evidence), "launch-invalid");
    requireCondition(
      await consumePassiveTarget(input.encoded, evidence),
      "launch-consumed-or-unavailable",
    );
    requireCondition((await observePassiveTarget(input, target)) === before, "identity-changed");
    input.router.navigate({ type: "session", sessionID: target.child.sessionId });
    const current = input.router.current();
    requireCondition(
      current.type === "session" && current.sessionID === target.child.sessionId,
      "route-mismatch",
    );
    requireCondition((await observePassiveTarget(input, target)) === before, "identity-changed");
    const latest = input.router.current();
    requireCondition(
      latest.type === "session" && latest.sessionID === target.child.sessionId,
      "route-mismatch",
    );
    const result = { status: "attached" as const, target };
    confirmedResults.set(result, JSON.stringify(result));
    return result;
  } catch (error) {
    return { status: "rejected", reason: error instanceof Denied ? error.reason : "unavailable" };
  }
}
