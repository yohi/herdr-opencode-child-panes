import type { Plugin } from "@opencode/plugin/tui";
import type { createTypedHerdrClient } from "./herdr-client.js";
import type { createPassiveManagement } from "./passive-attach.js";
import { consumePassiveTarget } from "./passive-replay.js";
import {
  type PassiveTarget,
  correlatePassiveTarget,
  decodePassiveTarget,
} from "./passive-target.js";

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

class Denied extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
function requireCondition(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Denied(reason);
}

async function observe(input: PassiveSessionInput, target: PassiveTarget): Promise<string> {
  const evidence = await input.launchEvidence();
  requireCondition(evidence && correlatePassiveTarget(input.encoded, evidence), "launch-invalid");
  const info = await input.client.server.info();
  requireCondition(
    info.pid === target.server.pid &&
      info.version === target.server.version &&
      info.urls[0] === target.server.canonicalUrl,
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
      requireCondition(
        latestEvidence && correlatePassiveTarget(input.encoded, latestEvidence),
        "launch-invalid",
      );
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

/** Child-side confirmation only; this neither signals Root success nor provides enduring ownership. */
export async function showExistingPassiveSession(
  supplied: PassiveSessionInput,
): Promise<PassiveSessionResult> {
  try {
    const input = { ...supplied, paneContext: { ...supplied.paneContext } };
    requireCondition(input.passive.passive, "not-passive");
    const target = decodePassiveTarget(input.encoded);
    requireCondition(target, "invalid-target");
    const before = await observe(input, target);
    const evidence = await input.launchEvidence();
    requireCondition(evidence && correlatePassiveTarget(input.encoded, evidence), "launch-invalid");
    requireCondition(
      await consumePassiveTarget(input.encoded, evidence),
      "launch-consumed-or-unavailable",
    );
    requireCondition((await observe(input, target)) === before, "identity-changed");
    input.router.navigate({ type: "session", sessionID: target.child.sessionId });
    const current = input.router.current();
    requireCondition(
      current.type === "session" && current.sessionID === target.child.sessionId,
      "route-mismatch",
    );
    requireCondition((await observe(input, target)) === before, "identity-changed");
    const latest = input.router.current();
    requireCondition(
      latest.type === "session" && latest.sessionID === target.child.sessionId,
      "route-mismatch",
    );
    return { status: "attached", target };
  } catch (error) {
    return { status: "rejected", reason: error instanceof Denied ? error.reason : "unavailable" };
  }
}
